import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'api.dart';
import 'appearance.dart';
import 'discovery.dart';
import 'orders.dart';
import 'social.dart';
import 'widgets.dart';

class DemandsPage extends ConsumerStatefulWidget {
  const DemandsPage({super.key});
  @override
  ConsumerState<DemandsPage> createState() => _DemandsPageState();
}

class _DemandsPageState extends ConsumerState<DemandsPage> {
  String _scope = 'city';
  int _version = 0;
  Record? _point;
  @override
  Widget build(BuildContext context) {
    final city = ref.watch(cityProvider);
    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16),
          child: Row(
            children: [
              Expanded(
                child: SegmentedButton<String>(
                  segments: const [
                    ButtonSegment(value: 'city', label: Text('广场')),
                    ButtonSegment(value: 'nearby', label: Text('附近')),
                    ButtonSegment(value: 'mine', label: Text('我的')),
                  ],
                  selected: {_scope},
                  onSelectionChanged: (items) async {
                    final scope = items.first;
                    if (scope == 'nearby' && _point == null) {
                      try {
                        final point = await askPoint(context);
                        if (point == null || !mounted) return;
                        _point = point;
                      } catch (error) {
                        if (context.mounted) toast(context, error);
                        return;
                      }
                    }
                    if (mounted) setState(() => _scope = scope);
                  },
                ),
              ),
              IconButton.filled(
                tooltip: '发布需求',
                icon: const Icon(Icons.add_rounded),
                onPressed: () async {
                  await Navigator.of(context).push(
                    MaterialPageRoute<void>(
                      builder: (_) => const PublishDemand(),
                    ),
                  );
                  if (mounted) setState(() => _version++);
                },
              ),
            ],
          ),
        ),
        Expanded(
          child: PagedList(
            key: ValueKey('$_scope:$_version:$city'),
            path: '/demands',
            query: {
              'scope': _scope,
              if (_scope == 'city' && city.isNotEmpty) 'city_code': city,
              if (_scope == 'nearby' && _point != null) ..._point!,
            },
            row: (row) => DemandTile(
              row,
              onReturn: () {
                if (mounted) setState(() => _version++);
              },
            ),
            empty: '暂无需求',
          ),
        ),
      ],
    );
  }
}

class DemandTile extends StatelessWidget {
  const DemandTile(this.row, {super.key, this.onReturn});
  final Record row;
  final VoidCallback? onReturn;
  @override
  Widget build(BuildContext context) => Card(
    child: ListTile(
      title: Text(str(row, 'theme')),
      subtitle: Text(
        '${localized(row['status'])} · ${localTime(row['meeting_time'])}',
      ),
      trailing: Text(money(row['budget']), style: priceStyle),
      onTap: () async {
        await Navigator.of(context).push(
          MaterialPageRoute<void>(builder: (_) => DemandDetail(str(row, 'id'))),
        );
        onReturn?.call();
      },
    ),
  );
}

class PublishDemand extends ConsumerWidget {
  const PublishDemand({super.key});
  @override
  Widget build(BuildContext context, WidgetRef ref) => LoadedPage(
    title: '发布需求',
    load: (api) async => {
      'categories': await getCategories(api),
      'cities': await api.call('GET', '/cities'),
    },
    builder: (context, data, reload) => [
      DemandForm(
        categories: records(data['categories']),
        cities: records(data['cities']),
        city: ref.watch(cityProvider),
      ),
    ],
  );
}

class DemandForm extends ConsumerStatefulWidget {
  const DemandForm({
    super.key,
    required this.categories,
    required this.cities,
    required this.city,
  });
  final List<Record> categories;
  final List<Record> cities;
  final String city;
  @override
  ConsumerState<DemandForm> createState() => _DemandFormState();
}

class _DemandFormState extends ConsumerState<DemandForm> {
  final _theme = TextEditingController();
  final _description = TextEditingController();
  final _budget = TextEditingController();
  final _address = TextEditingController();
  DateTime _meeting = DateTime.now().add(const Duration(hours: 2));
  int? _category;
  String? _city;
  String _mode = 'online';
  String _channel = demoMode ? 'wechat' : 'balance';
  bool _anonymous = false;
  Record? _point;
  Record? _frozenInput;
  Record? _saved;
  String? _key;

  @override
  void initState() {
    super.initState();
    _city = widget.city.isEmpty ? null : widget.city;
  }

  @override
  void dispose() {
    _theme.dispose();
    _description.dispose();
    _budget.dispose();
    _address.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final api = ref.read(apiProvider);
    if (_saved != null) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            str(_saved!, 'theme'),
            style: Theme.of(context).textTheme.titleLarge,
          ),
          ListTile(
            title: const Text('预付金额'),
            trailing: Text(money(_saved!['budget'])),
          ),
          SubmitButton('完成模拟预付', () async {
            final id = str(object(_saved!['payment']), 'payment_id');
            await api.call(
              'POST',
              '/dev/payments/$id/succeed',
              development: true,
            );
            if (context.mounted) _done(context, _saved!);
          }),
        ],
      );
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        DropdownButtonFormField<int>(
          decoration: const InputDecoration(labelText: '技能分类'),
          isExpanded: true,
          items: [
            for (final row in widget.categories)
              DropdownMenuItem(
                value: row['id'] as int,
                child: Text(str(row, 'label'), overflow: TextOverflow.ellipsis),
              ),
          ],
          onChanged: (value) => setState(() => _category = value),
        ),
        const SizedBox(height: 12),
        TextField(
          controller: _theme,
          maxLength: 100,
          decoration: const InputDecoration(labelText: '需求主题'),
        ),
        TextField(
          controller: _description,
          maxLength: 2000,
          maxLines: 3,
          decoration: const InputDecoration(labelText: '需求说明'),
        ),
        TextField(
          controller: _budget,
          keyboardType: TextInputType.number,
          decoration: const InputDecoration(labelText: '预付预算（分）'),
        ),
        const SizedBox(height: 12),
        DropdownButtonFormField<String>(
          initialValue: widget.cities.any((row) => row['code'] == _city)
              ? _city
              : null,
          decoration: const InputDecoration(labelText: '城市'),
          items: [
            for (final row in widget.cities)
              DropdownMenuItem(
                value: str(row, 'code'),
                child: Text(str(row, 'name')),
              ),
          ],
          onChanged: (value) => setState(() => _city = value),
        ),
        const SizedBox(height: 12),
        DropdownButtonFormField<String>(
          initialValue: _mode,
          decoration: const InputDecoration(labelText: '服务方式'),
          items: [
            for (final mode in ['online', 'onsite', 'at_store'])
              DropdownMenuItem(value: mode, child: Text(localized(mode))),
          ],
          onChanged: (value) {
            if (value != null) setState(() => _mode = value);
          },
        ),
        ListTile(
          title: const Text('预约时间'),
          trailing: Text(localTime(_meeting.toIso8601String())),
          onTap: () async {
            final time = await chooseDateTime(context, _meeting);
            if (time != null && mounted) setState(() => _meeting = time);
          },
        ),
        if (_mode != 'online')
          TextField(
            controller: _address,
            maxLength: 500,
            decoration: const InputDecoration(labelText: '见面地址'),
          ),
        if (_mode == 'onsite')
          SubmitButton(_point == null ? '设置上门位置' : '修改上门位置', () async {
            final point = await askPoint(context);
            if (point != null && mounted) setState(() => _point = point);
          }, outlined: true),
        SwitchListTile(
          title: const Text('匿名发布'),
          value: _anonymous,
          onChanged: (value) => setState(() => _anonymous = value),
        ),
        DropdownButtonFormField<String>(
          initialValue: _channel,
          decoration: const InputDecoration(labelText: '预付方式'),
          items: paymentChannels,
          onChanged: (value) {
            if (value != null) setState(() => _channel = value);
          },
        ),
        const SizedBox(height: 12),
        SubmitButton('发布并预付', () async {
          final budget = int.tryParse(_budget.text.trim());
          if (_category == null ||
              _theme.text.trim().isEmpty ||
              budget == null ||
              budget <= 0 ||
              budget > 9007199254740991) {
            throw const ApiException('请填写分类、主题和有效预算');
          }
          if (!_meeting.isAfter(DateTime.now())) {
            throw const ApiException('预约时间须晚于现在');
          }
          if (_mode == 'onsite' && _point == null) {
            throw const ApiException('请设置上门位置');
          }
          final input = {
            'category_id': _category,
            'theme': _theme.text.trim(),
            'description': _description.text.trim(),
            'budget': budget,
            'service_mode': _mode,
            'meeting_time': _meeting.toUtc().toIso8601String(),
            'is_anonymous': _anonymous,
            'channel': _channel,
            if (_city != null) 'city_code': _city,
            if (_mode != 'online' && _address.text.trim().isNotEmpty)
              'address': _address.text.trim(),
            if (_mode == 'onsite') ..._point!,
          };
          if (_frozenInput == null || !sameInput(_frozenInput!, input)) {
            _key = api.key();
            _frozenInput = input;
          }
          final created = await api.post('/demands', input, _key);
          if (!context.mounted) return;
          if (created['status'] == 'open') {
            _done(context, created);
          } else {
            setState(() => _saved = created);
          }
        }),
      ],
    );
  }

  void _done(BuildContext context, Record row) {
    Navigator.of(context).pushReplacement(
      MaterialPageRoute<void>(builder: (_) => DemandDetail(str(row, 'id'))),
    );
  }
}

class DemandDetail extends ConsumerWidget {
  const DemandDetail(this.id, {super.key});
  final String id;
  @override
  Widget build(BuildContext context, WidgetRef ref) => LoadedPage(
    title: '需求详情',
    load: (api) => api.get('/demands/$id'),
    builder: (context, row, reload) {
      final api = ref.read(apiProvider);
      final mine = row['is_mine'] == true;
      final open = row['status'] == 'open';
      final applications = records(row['applications']);
      final applied =
          !mine && applications.any((entry) => entry['status'] == 'applied');
      return [
        Text(
          str(row, 'theme'),
          style: Theme.of(context).textTheme.headlineSmall,
        ),
        Text('${localized(row['status'])} · ${money(row['budget'])}'),
        const SectionHeading('需求说明'),
        Text(str(row, 'description')),
        ListTile(
          title: const Text('预约'),
          subtitle: Text(
            '${localTime(row['meeting_time'])} · ${localized(row['service_mode'])}',
          ),
        ),
        if (str(row, 'address').isNotEmpty)
          ListTile(
            title: const Text('地址'),
            subtitle: Text(str(row, 'address')),
          ),
        if (row['is_anonymous'] == true) const ListTile(title: Text('匿名发布')),
        if (!mine && row['publisher_id'] != null)
          ListTile(
            title: const Text('查看发布者'),
            onTap: () => openPage(context, UserPage(str(row, 'publisher_id'))),
          ),
        if (row['order_id'] != null)
          FilledButton(
            onPressed: () =>
                openPage(context, OrderDetail(str(row, 'order_id'))),
            child: const Text('查看关联订单'),
          ),
        if (mine && row['status'] == 'pending_payment' && demoMode)
          SubmitButton('继续模拟预付', () async {
            final payment = await api.get('/demands/$id/payment');
            await api.call(
              'POST',
              "/dev/payments/${str(payment, 'payment_id')}/succeed",
              development: true,
            );
            if (context.mounted) reload();
          }),
        if (mine && (open || row['status'] == 'pending_payment'))
          SubmitButton('关闭需求', () async {
            final preview = await api.get('/demands/$id/close-preview');
            if (!context.mounted) return;
            final confirmed = await showDialog<bool>(
              context: context,
              builder: (dialog) => AlertDialog(
                title: const Text('关闭需求'),
                content: Text(
                  '${preview['reason']} · ${money(preview['refund_amount'])}',
                ),
                actions: [
                  TextButton(
                    onPressed: () => Navigator.pop(dialog, false),
                    child: const Text('取消'),
                  ),
                  TextButton(
                    onPressed: () => Navigator.pop(dialog, true),
                    child: const Text('确认关闭'),
                  ),
                ],
              ),
            );
            if (confirmed == true) {
              await api.post('/demands/$id/close');
              if (context.mounted) reload();
            }
          }, outlined: true),
        if (!mine && open && !applied)
          SubmitButton('报名接单', () async {
            final message = await askText(context, '给发布者的报名说明');
            if (message == null) return;
            await api.post('/demands/$id/applications', {'message': message});
            if (context.mounted) reload();
          }),
        if (applied && open)
          SubmitButton('撤回报名', () async {
            await api.delete('/demands/$id/applications/me');
            if (context.mounted) reload();
          }, outlined: true),
        if (!mine)
          OutlinedButton(
            onPressed: () => openPage(context, ReportPage('demand', id)),
            child: const Text('举报需求'),
          ),
        if (mine) ...[
          const SectionHeading('达人报名'),
          if (applications.isEmpty) const Text('暂无报名'),
          for (final entry in applications)
            Card(
              child: Column(
                children: [
                  ListTile(
                    title: Text('达人 ${str(entry, 'expert_id')}'),
                    subtitle: Text(
                      '${localized(entry['status'])} · ${str(entry, 'message')}',
                    ),
                    onTap: () =>
                        openPage(context, UserPage(str(entry, 'expert_id'))),
                  ),
                  if (open && entry['status'] == 'applied')
                    SubmitButton('选中该达人', () async {
                      final result = await api.post('/demands/$id/choose', {
                        'application_id': str(entry, 'id'),
                      });
                      if (!context.mounted) return;
                      reload();
                      openPage(context, OrderDetail(str(result, 'order_id')));
                    }),
                ],
              ),
            ),
        ],
      ];
    },
  );
}
