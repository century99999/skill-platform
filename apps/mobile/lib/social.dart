import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'api.dart';
import 'discovery.dart';
import 'user_avatar.dart';
import 'widgets.dart';

class PersonTile extends StatelessWidget {
  const PersonTile(this.row, {super.key});
  final Record row;
  @override
  Widget build(BuildContext context) => Card(
    child: ListTile(
      leading: UserAvatar(row),
      title: Text(
        str(row, 'nickname'),
        style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w700),
      ),
      subtitle: Text(
        [
          if (str(row, 'specialty').isNotEmpty)
            str(row, 'specialty')
          else if (row['is_expert'] == true)
            '达人',
          if (row['distance_m'] is num)
            '${(row['distance_m'] as num).round()} 米',
        ].join(' · '),
      ),
      trailing: const Icon(Icons.chevron_right),
      onTap: () => openPage(context, UserPage(str(row, 'id'))),
    ),
  );
}

class UserPage extends ConsumerStatefulWidget {
  const UserPage(this.id, {super.key});
  final String id;
  @override
  ConsumerState<UserPage> createState() => _UserPageState();
}

class _UserPageState extends ConsumerState<UserPage> {
  bool _visited = false;

  Future<Record> _load(SkillApi api) async {
    final profile = await api.get('/users/${widget.id}');
    if (!_visited && widget.id != api.credentials()?.id) {
      _visited = true;
      try {
        await api.post('/users/${widget.id}/visit');
      } on ApiException {
        /* A visit is optional for viewing the profile. */
      }
    }
    return profile;
  }

  @override
  Widget build(BuildContext context) => LoadedPage(
    title: '用户主页',
    load: _load,
    builder: (context, row, reload) {
      final api = ref.read(apiProvider);
      final own = widget.id == ref.read(sessionProvider)?.id;
      final followed = row['followed'] == true;
      return [
        Row(
          children: [
            UserAvatar(row, radius: 34),
            const SizedBox(width: 12),
            Expanded(
              child: Text(
                str(row, 'nickname'),
                style: Theme.of(context).textTheme.headlineSmall,
              ),
            ),
            if (row['is_verified'] == true) const Chip(label: Text('已实名')),
          ],
        ),
        if (str(row, 'bio').isNotEmpty)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 12),
            child: Text(str(row, 'bio')),
          ),
        if (row['is_expert'] == true)
          ListTile(
            title: const Text('达人评分'),
            trailing: Text(
              '${row['rating_avg'] ?? 0} 分 · ${row['rating_count'] ?? 0} 条评价',
            ),
          ),
        for (final item in records(row['certifications']))
          if (str(item, 'title').isNotEmpty)
            ListTile(
              leading: const Icon(Icons.verified_outlined),
              title: Text(str(item, 'title')),
            ),
        if (!own)
          Wrap(
            spacing: 8,
            runSpacing: 6,
            children: [
              SubmitButton(followed ? '取消关注' : '关注', () async {
                final path = '/users/${widget.id}/follow';
                if (followed) {
                  await api.delete(path);
                } else {
                  await api.post(path);
                }
                if (context.mounted) reload();
              }, outlined: followed),
              SubmitButton('拉黑', () async {
                final allowed = await showDialog<bool>(
                  context: context,
                  builder: (dialog) => AlertDialog(
                    title: const Text('拉黑此用户'),
                    content: const Text('双方关注会被移除。拉黑后可以在设置中解除。'),
                    actions: [
                      TextButton(
                        onPressed: () => Navigator.pop(dialog, false),
                        child: const Text('取消'),
                      ),
                      TextButton(
                        onPressed: () => Navigator.pop(dialog, true),
                        child: const Text('确认'),
                      ),
                    ],
                  ),
                );
                if (allowed != true) return;
                await api.post('/users/${widget.id}/block');
                if (context.mounted) Navigator.pop(context);
              }, outlined: true),
              OutlinedButton(
                onPressed: () =>
                    openPage(context, ReportPage('user', widget.id)),
                child: const Text('举报'),
              ),
            ],
          ),
        const SectionHeading('发布的技能'),
        if (records(row['skills']).isEmpty) const Text('暂无技能'),
        for (final skill in records(row['skills']))
          SkillTile({...skill, 'expert': row}),
      ];
    },
  );
}

class SocialList extends ConsumerStatefulWidget {
  const SocialList({
    super.key,
    required this.title,
    required this.path,
    this.blocked = false,
  });
  final String title;
  final String path;
  final bool blocked;
  @override
  ConsumerState<SocialList> createState() => _SocialListState();
}

class _SocialListState extends ConsumerState<SocialList> {
  int _version = 0;
  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: Text(widget.title)),
    body: PagedList(
      key: ValueKey(_version),
      path: widget.path,
      row: (row) => widget.blocked
          ? Card(
              child: ListTile(
                leading: UserAvatar(row),
                title: Text(str(row, 'nickname')),
                trailing: SubmitButton('解除拉黑', () async {
                  await ref
                      .read(apiProvider)
                      .delete('/users/${row['id']}/block');
                  if (mounted) setState(() => _version++);
                }, outlined: true),
              ),
            )
          : PersonTile(row),
    ),
  );
}

class ReportPage extends StatelessWidget {
  const ReportPage(this.type, this.id, {super.key});
  final String type;
  final String id;
  @override
  Widget build(BuildContext context) => LoadedPage(
    title: '提交举报',
    load: (api) async => {'items': await api.call('GET', '/report-reasons')},
    builder: (context, data, reload) => [
      ReportForm(type: type, id: id, reasons: records(data['items'])),
    ],
  );
}

class ReportForm extends ConsumerStatefulWidget {
  const ReportForm({
    super.key,
    required this.type,
    required this.id,
    required this.reasons,
  });
  final String type;
  final String id;
  final List<Record> reasons;
  @override
  ConsumerState<ReportForm> createState() => _ReportFormState();
}

class _ReportFormState extends ConsumerState<ReportForm> {
  int? _reason;
  final _text = TextEditingController();
  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      DropdownButtonFormField<int>(
        decoration: const InputDecoration(labelText: '举报原因'),
        items: [
          for (final row in widget.reasons)
            DropdownMenuItem(
              value: row['id'] as int,
              child: Text(str(row, 'name')),
            ),
        ],
        onChanged: (value) => setState(() => _reason = value),
      ),
      const SizedBox(height: 12),
      TextField(
        controller: _text,
        maxLength: 1000,
        maxLines: 4,
        decoration: const InputDecoration(labelText: '补充说明'),
      ),
      const SizedBox(height: 12),
      SubmitButton('提交举报', () async {
        if (_reason == null) throw const ApiException('请选择举报原因');
        await ref.read(apiProvider).post('/reports', {
          'target_type': widget.type,
          'target_id': widget.id,
          'reason_id': _reason,
          if (_text.text.trim().isNotEmpty) 'content': _text.text.trim(),
        });
        if (context.mounted) {
          toast(context, '举报已提交');
          Navigator.pop(context);
        }
      }),
    ],
  );
}
