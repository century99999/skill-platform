import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'api.dart';
import 'appearance.dart';
import 'messages.dart';
import 'demands.dart';
import 'orders.dart';
import 'social.dart';
import 'user_avatar.dart';
import 'widgets.dart';

List<Record> flattenCategories(Object? input, [String prefix = '']) => [
  for (final item in records(input)) ...[
    {...item, 'label': '$prefix${item['name']}'},
    ...flattenCategories(item['children'], '${item['name']} / '),
  ],
];

Future<List<Record>> getCategories(SkillApi api) async =>
    flattenCategories(await api.call('GET', '/categories'));

class DiscoveryPage extends ConsumerStatefulWidget {
  const DiscoveryPage({super.key});

  @override
  ConsumerState<DiscoveryPage> createState() => _DiscoveryPageState();
}

class _DiscoveryPageState extends ConsumerState<DiscoveryPage> {
  bool _showExperts = false;

  @override
  Widget build(BuildContext context) {
    final city = ref.watch(cityProvider);
    return LoadedPage(
      key: ValueKey(city),
      load: (api) => api.get(
        '/home/feed',
        query: {if (city.isNotEmpty) 'city_code': city},
      ),
      builder: (context, data, reload) {
        final skills = records(data['recommended_skills']);
        final experts = records(data['recommended_experts']);
        final showExperts = _showExperts && experts.isNotEmpty;
        return [
          const _SearchBar(),
          ConstrainedBox(
            constraints: BoxConstraints(
              minHeight: (MediaQuery.sizeOf(context).height * .19).clamp(
                132,
                195,
              ),
            ),
            child: Align(
              alignment: Alignment.centerLeft,
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text(
                    '找技能',
                    style: TextStyle(
                      fontSize: 32,
                      fontWeight: FontWeight.w800,
                      color: Colors.white,
                      shadows: [Shadow(color: Colors.black38, blurRadius: 12)],
                    ),
                  ),
                  const SizedBox(height: 12),
                  FilledButton.icon(
                    onPressed: () => openPage(context, const PublishDemand()),
                    icon: const Icon(Icons.add_rounded, size: 19),
                    style: FilledButton.styleFrom(
                      minimumSize: const Size(0, 38),
                      padding: const EdgeInsets.symmetric(horizontal: 14),
                      shape: const StadiumBorder(),
                      textStyle: const TextStyle(
                        fontSize: 14,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                    label: const Text('发布需求'),
                  ),
                ],
              ),
            ),
          ),
          if (records(data['categories']).isNotEmpty)
            _Categories(records(data['categories'])),
          for (final banner in records(data['banners']).take(2))
            if (str(banner, 'image_url').startsWith('https://'))
              ClipRRect(
                borderRadius: BorderRadius.circular(16),
                child: Image.network(
                  str(banner, 'image_url'),
                  height: 135,
                  width: double.infinity,
                  fit: BoxFit.cover,
                  errorBuilder: (_, _, _) => const SizedBox.shrink(),
                ),
              ),
          Card(
            child: Wrap(
              alignment: WrapAlignment.spaceBetween,
              crossAxisAlignment: WrapCrossAlignment.center,
              children: [
                _FeedTab(
                  '推荐技能',
                  !showExperts,
                  () => setState(() => _showExperts = false),
                ),
                if (experts.isNotEmpty)
                  _FeedTab(
                    '推荐达人',
                    showExperts,
                    () => setState(() => _showExperts = true),
                  ),
                TextButton(
                  onPressed: () => openPage(context, const SkillList()),
                  child: const Text('全部技能 ›'),
                ),
              ],
            ),
          ),
          if (showExperts)
            for (final row in experts)
              PersonTile({
                ...row,
                'is_expert': true,
                'specialty': skills
                    .where(
                      (skill) => object(skill['expert'])['id'] == row['id'],
                    )
                    .firstOrNull?['title'],
              })
          else if (skills.isEmpty)
            const Card(
              child: Padding(
                padding: EdgeInsets.all(24),
                child: Center(child: Text('当前城市暂无推荐技能')),
              ),
            )
          else
            for (final row in skills) SkillTile(row),
        ];
      },
    );
  }
}

class _SearchBar extends ConsumerWidget {
  const _SearchBar();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final cityName = ref.watch(citySelectionProvider).name;
    return Material(
      color: const Color(0xf5ffffff),
      borderRadius: BorderRadius.circular(24),
      child: Row(
        children: [
          TextButton(
            onPressed: () => openPage(context, const CitiesPage()),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                ConstrainedBox(
                  constraints: BoxConstraints(
                    maxWidth: MediaQuery.sizeOf(context).width * .2,
                  ),
                  child: Text(
                    cityName,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(
                      fontWeight: FontWeight.w700,
                      color: ink,
                    ),
                  ),
                ),
                const Icon(Icons.keyboard_arrow_down_rounded, size: 18),
              ],
            ),
          ),
          const SizedBox(height: 18, child: VerticalDivider(width: 1)),
          Expanded(
            child: InkWell(
              onTap: () => openPage(context, const SearchPage()),
              child: const SizedBox(
                height: 48,
                child: Row(
                  children: [
                    SizedBox(width: 10),
                    Icon(
                      Icons.search_rounded,
                      size: 20,
                      color: Color(0xff657672),
                    ),
                    SizedBox(width: 6),
                    Expanded(
                      child: Text(
                        '搜索技能或达人',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(color: Color(0xff566561)),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
          IconButton(
            tooltip: '附近',
            onPressed: () => openPage(context, const NearbyPage()),
            icon: const Icon(Icons.near_me_rounded, color: brand, size: 22),
          ),
        ],
      ),
    );
  }
}

class _FeedTab extends StatelessWidget {
  const _FeedTab(this.label, this.selected, this.onTap);
  final String label;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) => Semantics(
    selected: selected,
    child: TextButton(
      onPressed: onTap,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(
            label,
            style: TextStyle(
              fontSize: selected ? 17 : 15,
              color: selected ? ink : const Color(0xff536460),
              fontWeight: selected ? FontWeight.w800 : FontWeight.w500,
            ),
          ),
          const SizedBox(height: 4),
          Container(
            width: 25,
            height: 3,
            decoration: BoxDecoration(
              color: selected ? brand : Colors.transparent,
              borderRadius: BorderRadius.circular(3),
            ),
          ),
        ],
      ),
    ),
  );
}

const _categoryIcons = {
  '面试辅导': Icons.work_rounded,
  '舞蹈教学': Icons.self_improvement_rounded,
  '游戏陪玩': Icons.sports_esports_rounded,
  '摄影服务': Icons.camera_alt_rounded,
  '语言陪练': Icons.translate_rounded,
  '乐器教学': Icons.music_note_rounded,
  '健身指导': Icons.fitness_center_rounded,
  '美术教学': Icons.palette_rounded,
  '家居收纳': Icons.inventory_2_rounded,
  '电脑教学': Icons.laptop_mac_rounded,
};

class _Categories extends StatelessWidget {
  const _Categories(this.items);
  final List<Record> items;
  static const _colors = [
    Color(0xff00846e),
    Color(0xffad5083),
    Color(0xff695cc3),
    Color(0xffcc6335),
    Color(0xff337ab4),
  ];

  @override
  Widget build(BuildContext context) => Card(
    child: Padding(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 12),
      child: LayoutBuilder(
        builder: (context, constraints) {
          final textScale = MediaQuery.textScalerOf(context).scale(12);
          final columns = (constraints.maxWidth / (textScale * 4.8))
              .floor()
              .clamp(2, 5);
          return Wrap(
            runSpacing: 8,
            children: [
              for (final (index, category) in items.indexed)
                SizedBox(
                  width: constraints.maxWidth / columns,
                  child: _entry(
                    context,
                    category,
                    _colors[(index + index ~/ columns * 2) % _colors.length],
                  ),
                ),
            ],
          );
        },
      ),
    ),
  );

  Widget _entry(BuildContext context, Record category, Color color) {
    final name = str(category, 'name');
    return InkWell(
      borderRadius: BorderRadius.circular(14),
      onTap: () => openPage(context, SkillList(category: category)),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 4),
        child: Column(
          children: [
            Container(
              width: 40,
              height: 40,
              decoration: BoxDecoration(
                color: color.withValues(alpha: .11),
                borderRadius: BorderRadius.circular(14),
              ),
              child: Icon(
                _categoryIcons[name] ?? Icons.category_rounded,
                size: 23,
                color: color,
              ),
            ),
            const SizedBox(height: 6),
            Text(
              name,
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              textAlign: TextAlign.center,
              style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600),
            ),
          ],
        ),
      ),
    );
  }
}

class SkillTile extends StatelessWidget {
  const SkillTile(this.row, {super.key});
  final Record row;
  @override
  Widget build(BuildContext context) {
    final expert = object(row['expert']);
    return Card(
      child: ListTile(
        leading: expert.isEmpty ? null : UserAvatar(expert),
        horizontalTitleGap: 12,
        title: Text(
          str(row, 'title'),
          maxLines: 2,
          overflow: TextOverflow.ellipsis,
          style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w700),
        ),
        contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
        subtitle: Text(
          [
            str(expert, 'nickname'),
            if (row['service_modes'] is List)
              (row['service_modes'] as List).map(localized).join(' / '),
            if (row['distance_m'] is num)
              '${(row['distance_m'] as num).round()} 米',
            if (row['rating_avg'] is num && (row['rating_avg'] as num) > 0)
              '${row['rating_avg']} 分',
          ].where((item) => item.isNotEmpty).join(' · '),
          style: const TextStyle(fontSize: 13),
        ),
        trailing: ConstrainedBox(
          constraints: BoxConstraints(
            maxWidth: MediaQuery.sizeOf(context).width * .33,
          ),
          child: FittedBox(
            fit: BoxFit.scaleDown,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.end,
              children: [
                Text(money(row['price']), style: priceStyle),
                Text(
                  '每${localized(row['price_unit'])}',
                  style: Theme.of(context).textTheme.bodySmall,
                ),
              ],
            ),
          ),
        ),
        onTap: () => openPage(context, SkillDetail(str(row, 'id'))),
      ),
    );
  }
}

class SkillList extends ConsumerStatefulWidget {
  const SkillList({super.key, this.category});
  final Record? category;
  @override
  ConsumerState<SkillList> createState() => _SkillListState();
}

class _SkillListState extends ConsumerState<SkillList> {
  String _sort = 'recommend';
  Record? _selected;
  @override
  void initState() {
    super.initState();
    _selected = widget.category;
  }

  @override
  Widget build(BuildContext context) {
    final city = ref.watch(cityProvider);
    return Scaffold(
      appBar: AppBar(
        title: Text(_selected == null ? '全部技能' : str(_selected!, 'name')),
      ),
      body: Column(
        children: [
          if (records(widget.category?['children']).isNotEmpty)
            Wrap(
              spacing: 8,
              children: [
                ActionChip(
                  label: const Text('全部'),
                  onPressed: () => setState(() => _selected = widget.category),
                ),
                for (final child in records(widget.category?['children']))
                  ActionChip(
                    label: Text(str(child, 'name')),
                    onPressed: () => setState(() => _selected = child),
                  ),
              ],
            ),
          SegmentedButton<String>(
            segments: const [
              ButtonSegment(value: 'recommend', label: Text('推荐')),
              ButtonSegment(value: 'price', label: Text('价格')),
              ButtonSegment(value: 'rating', label: Text('评分')),
            ],
            selected: {_sort},
            onSelectionChanged: (items) => setState(() => _sort = items.first),
          ),
          Expanded(
            child: PagedList(
              key: ValueKey('$_sort:${_selected?['id']}:$city'),
              path: '/skills',
              query: {
                'sort': _sort,
                if (_selected != null) 'category_id': _selected!['id'],
                if (city.isNotEmpty) 'city_code': city,
              },
              row: SkillTile.new,
              empty: '暂无符合条件的技能',
            ),
          ),
        ],
      ),
    );
  }
}

class SkillDetail extends StatelessWidget {
  const SkillDetail(this.id, {super.key});
  final String id;
  @override
  Widget build(BuildContext context) => LoadedPage(
    title: '技能详情',
    load: (api) => api.get('/skills/$id'),
    builder: (context, row, reload) {
      final expert = object(row['expert']);
      return [
        Text(
          str(row, 'title'),
          style: Theme.of(context).textTheme.headlineSmall,
        ),
        const SizedBox(height: 8),
        Text(
          '${money(row['price'])} / ${localized(row['price_unit'])}',
          style: Theme.of(context).textTheme.titleLarge,
        ),
        const SectionHeading('服务方式'),
        Wrap(
          spacing: 8,
          children: [
            for (final mode in row['service_modes'] as List? ?? [])
              Chip(label: Text(localized(mode))),
          ],
        ),
        const SectionHeading('技能介绍'),
        Text(str(row, 'description')),
        if (expert.isNotEmpty) ...[
          const SectionHeading('达人'),
          PersonTile(expert),
          if (str(expert, 'id').isNotEmpty)
            OutlinedButton(
              onPressed: () => openPage(
                context,
                Scaffold(
                  appBar: AppBar(title: Text(str(expert, 'nickname'))),
                  body: SafeArea(child: MessagesPage(peer: str(expert, 'id'))),
                ),
              ),
              child: const Text('联系达人'),
            ),
        ],
        const SectionHeading('评价'),
        ListTile(
          title: Text('${row['rating_avg'] ?? 0} 分'),
          subtitle: Text('${row['rating_count'] ?? 0} 条评价'),
        ),
        if (row['estimated_trip_fee'] != null)
          ListTile(
            title: const Text('预估车费'),
            trailing: Text(money(row['estimated_trip_fee'])),
          ),
        FilledButton(
          onPressed: () => openPage(context, CheckoutPage(skill: row)),
          child: const Text('预约下单'),
        ),
      ];
    },
  );
}

class SearchPage extends StatefulWidget {
  const SearchPage({super.key});
  @override
  State<SearchPage> createState() => _SearchPageState();
}

class _SearchPageState extends State<SearchPage> {
  String _query = '';
  String _type = 'skill';
  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('搜索')),
    body: Column(
      children: [
        Padding(
          padding: const EdgeInsets.all(16),
          child: TextField(
            textInputAction: TextInputAction.search,
            onSubmitted: (text) => setState(() => _query = text.trim()),
            decoration: const InputDecoration(
              labelText: '关键词',
              prefixIcon: Icon(Icons.search),
            ),
          ),
        ),
        SegmentedButton<String>(
          segments: const [
            ButtonSegment(value: 'skill', label: Text('技能')),
            ButtonSegment(value: 'user', label: Text('达人')),
            ButtonSegment(value: 'demand', label: Text('需求')),
          ],
          selected: {_type},
          onSelectionChanged: (items) => setState(() => _type = items.first),
        ),
        if (_query.isNotEmpty)
          Expanded(
            child: PagedList(
              key: ValueKey('$_type:$_query'),
              path: '/search',
              query: {'type': _type, 'q': _query},
              empty: '未找到匹配内容',
              row: (row) => switch (_type) {
                'user' => PersonTile(row),
                'demand' => DemandTile(row),
                _ => SkillTile(row),
              },
            ),
          ),
      ],
    ),
  );
}

class CitiesPage extends ConsumerWidget {
  const CitiesPage({super.key});
  @override
  Widget build(BuildContext context, WidgetRef ref) => LoadedPage(
    title: '选择城市',
    load: (api) async => {'items': await api.call('GET', '/cities/hot')},
    builder: (context, data, reload) => [
      ListTile(
        title: const Text('不限城市'),
        onTap: () {
          ref.read(citySelectionProvider.notifier).choose('');
          Navigator.pop(context);
        },
      ),
      for (final city in records(data['items']))
        ListTile(
          title: Text(str(city, 'name')),
          onTap: () {
            ref
                .read(citySelectionProvider.notifier)
                .choose(str(city, 'code'), str(city, 'name'));
            Navigator.pop(context);
          },
        ),
    ],
  );
}

class NearbyPage extends StatefulWidget {
  const NearbyPage({super.key});
  @override
  State<NearbyPage> createState() => _NearbyPageState();
}

class _NearbyPageState extends State<NearbyPage> {
  final _latitude = TextEditingController();
  final _longitude = TextEditingController();
  Record? _point;
  bool _people = false;

  @override
  void dispose() {
    _latitude.dispose();
    _longitude.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('附近')),
    body: Column(
      children: [
        Padding(
          padding: const EdgeInsets.all(16),
          child: Row(
            children: [
              Expanded(
                child: TextField(
                  controller: _latitude,
                  keyboardType: const TextInputType.numberWithOptions(
                    decimal: true,
                    signed: true,
                  ),
                  decoration: const InputDecoration(labelText: '纬度'),
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: TextField(
                  controller: _longitude,
                  keyboardType: const TextInputType.numberWithOptions(
                    decimal: true,
                    signed: true,
                  ),
                  decoration: const InputDecoration(labelText: '经度'),
                ),
              ),
              IconButton(
                tooltip: '查找附近',
                icon: const Icon(Icons.search),
                onPressed: () {
                  final latitude = double.tryParse(_latitude.text);
                  final longitude = double.tryParse(_longitude.text);
                  if (latitude == null ||
                      longitude == null ||
                      !latitude.isFinite ||
                      !longitude.isFinite ||
                      latitude.abs() > 90 ||
                      longitude.abs() > 180) {
                    toast(context, '请输入有效经纬度');
                    return;
                  }
                  setState(() => _point = {'lat': latitude, 'lng': longitude});
                },
              ),
            ],
          ),
        ),
        SegmentedButton<bool>(
          segments: const [
            ButtonSegment(value: false, label: Text('技能')),
            ButtonSegment(value: true, label: Text('达人')),
          ],
          selected: {_people},
          onSelectionChanged: (items) => setState(() => _people = items.first),
        ),
        if (_point != null)
          Expanded(
            child: PagedList(
              key: ValueKey('$_people:$_point'),
              path: _people ? '/nearby/users' : '/nearby/skills',
              query: _point!,
              row: (row) => _people ? PersonTile(row) : SkillTile(row),
            ),
          ),
      ],
    ),
  );
}
