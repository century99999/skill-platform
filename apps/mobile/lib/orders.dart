import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'api.dart';
import 'payments.dart';
import 'appearance.dart';
import 'widgets.dart';

class CheckoutPage extends ConsumerStatefulWidget {
  const CheckoutPage({super.key, required this.skill});
  final Record skill;
  @override
  ConsumerState<CheckoutPage> createState() => _CheckoutPageState();
}

class _CheckoutPageState extends ConsumerState<CheckoutPage> {
  late String _mode;
  final _quantity = TextEditingController(text: '1');
  final _address = TextEditingController();
  DateTime _start = DateTime.now().add(const Duration(hours: 2));
  Record? _point;
  Record? _quote;
  Record? _quotedInput;
  String? _orderKey;
  bool _safetyAcknowledged = false;

  List<String> get _modes =>
      (widget.skill['service_modes'] as List? ?? ['online'])
          .whereType<String>()
          .toList();

  @override
  void initState() {
    super.initState();
    _mode = _modes.firstOrNull ?? 'online';
  }

  @override
  void dispose() {
    _quantity.dispose();
    _address.dispose();
    super.dispose();
  }

  void _change(VoidCallback update) => setState(() {
    update();
    _quote = null;
    _quotedInput = null;
    _orderKey = null;
  });

  Record _input() {
    final count = int.tryParse(_quantity.text.trim());
    if (count == null || count < 1 || count > 100) {
      throw const ApiException('数量须为 1 到 100');
    }
    if (!_start.isAfter(DateTime.now())) throw const ApiException('预约时间须晚于现在');
    if (_mode == 'onsite' && _point == null) {
      throw const ApiException('请设置上门位置');
    }
    return {
      if (_mode == 'onsite') ..._point!,
      'skill_id': str(widget.skill, 'id'),
      'quantity': count,
      'service_mode': _mode,
      'service_start_at': _start.toUtc().toIso8601String(),
      if (_address.text.trim().isNotEmpty)
        'service_address': _address.text.trim(),
    };
  }

  @override
  Widget build(BuildContext context) {
    final api = ref.read(apiProvider);
    return Scaffold(
      appBar: AppBar(title: const Text('确认预约')),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Text(
            str(widget.skill, 'title'),
            style: Theme.of(context).textTheme.titleLarge,
          ),
          const SizedBox(height: 16),
          DropdownButtonFormField<String>(
            initialValue: _mode,
            decoration: const InputDecoration(labelText: '服务方式'),
            items: _modes
                .map(
                  (mode) => DropdownMenuItem(
                    value: mode,
                    child: Text(localized(mode)),
                  ),
                )
                .toList(),
            onChanged: (value) {
              if (value != null) _change(() => _mode = value);
            },
          ),
          const SizedBox(height: 12),
          TextField(
            controller: _quantity,
            keyboardType: TextInputType.number,
            decoration: const InputDecoration(labelText: '数量'),
            onChanged: (_) => _change(() {}),
          ),
          ListTile(
            contentPadding: EdgeInsets.zero,
            title: const Text('预约时间'),
            trailing: Text(localTime(_start.toIso8601String())),
            onTap: () async {
              final value = await chooseDateTime(context, _start);
              if (value != null && mounted) _change(() => _start = value);
            },
          ),
          if (_mode != 'online')
            TextField(
              controller: _address,
              maxLength: 500,
              decoration: const InputDecoration(labelText: '预约地址'),
              onChanged: (_) => _change(() {}),
            ),
          if (_mode == 'onsite')
            SubmitButton(_point == null ? '设置上门位置' : '修改上门位置', () async {
              final point = await askPoint(context);
              if (point != null && mounted) _change(() => _point = point);
            }, outlined: true),
          if (_mode != 'online') ...[
            const SizedBox(height: 12),
            Card(
              color: Theme.of(context).colorScheme.errorContainer,
              child: Padding(
                padding: const EdgeInsets.all(12),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      '线下服务安全提示',
                      style: Theme.of(context).textTheme.titleSmall?.copyWith(
                        color: Theme.of(context).colorScheme.onErrorContainer,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    const SizedBox(height: 4),
                    Text(
                      '线下见面存在人身与财产安全风险：请优先选择明亮公共场所、提前告知亲友行程、切勿脱离平台私下转账。服务过程中如遇异常，请立即使用订单页「一键求助（SOS）」或拨打 110。',
                      style: Theme.of(context).textTheme.bodySmall?.copyWith(
                        color: Theme.of(context).colorScheme.onErrorContainer,
                      ),
                    ),
                  ],
                ),
              ),
            ),
            CheckboxListTile(
              contentPadding: EdgeInsets.zero,
              value: _safetyAcknowledged,
              onChanged: (value) =>
                  setState(() => _safetyAcknowledged = value == true),
              title: const Text('我已阅读并知晓线下服务安全提示'),
            ),
          ],
          const SizedBox(height: 12),
          SubmitButton('获取报价', () async {
            final input = _input();
            final quote = await api.post('/orders/quote', input);
            if (!mounted || !sameInput(input, _input())) return;
            setState(() {
              _quote = quote;
              _quotedInput = input;
            });
          }, outlined: true),
          if (_quote != null) ...[
            ListTile(
              title: const Text('预估车费'),
              trailing: Text(money(_quote!['trip_fee'])),
            ),
            ListTile(
              title: const Text('订单实付'),
              trailing: Text(money(_quote!['total_amount'])),
            ),
            SubmitButton('创建订单', () async {
              if (_mode != 'online' && !_safetyAcknowledged) {
                throw const ApiException('请先阅读并勾选线下服务安全提示');
              }
              final input = _quotedInput;
              if (input == null || !sameInput(input, _input())) {
                throw const ApiException('请重新获取报价');
              }
              final result = await api.post(
                '/orders',
                input,
                _orderKey ??= api.key(),
              );
              if (!context.mounted) return;
              Navigator.of(context).pushReplacement(
                MaterialPageRoute<void>(
                  builder: (_) => OrderDetail(str(result, 'id')),
                ),
              );
            }),
          ],
        ],
      ),
    );
  }
}

bool sameInput(Record a, Record b) =>
    a.length == b.length &&
    a.entries.every((item) => item.value == b[item.key]);

class OrdersPage extends StatefulWidget {
  const OrdersPage({super.key});
  @override
  State<OrdersPage> createState() => _OrdersPageState();
}

class _OrdersPageState extends State<OrdersPage> {
  String _role = 'buyer';
  int _version = 0;
  @override
  Widget build(BuildContext context) => Column(
    children: [
      SegmentedButton<String>(
        segments: const [
          ButtonSegment(value: 'buyer', label: Text('我下的单')),
          ButtonSegment(value: 'expert', label: Text('我接的单')),
        ],
        selected: {_role},
        onSelectionChanged: (items) => setState(() => _role = items.first),
      ),
      Expanded(
        child: PagedList(
          key: ValueKey('$_role:$_version'),
          path: '/orders',
          empty: _role == 'buyer' ? '暂时没有下单记录' : '暂时没有接单记录',
          query: {'role': _role},
          row: (row) => Card(
            child: ListTile(
              title: Text(str(row, 'order_no')),
              subtitle: Text(
                '${localized(row['status'])} · ${localTime(row['service_start_at'])}',
              ),
              trailing: Text(money(row['total_amount']), style: priceStyle),
              onTap: () async {
                await Navigator.of(context).push(
                  MaterialPageRoute<void>(
                    builder: (_) => OrderDetail(str(row, 'id')),
                  ),
                );
                if (mounted) setState(() => _version++);
              },
            ),
          ),
        ),
      ),
    ],
  );
}

class OrderDetail extends ConsumerWidget {
  const OrderDetail(this.id, {super.key});
  final String id;

  @override
  Widget build(BuildContext context, WidgetRef ref) => LoadedPage(
    title: '订单详情',
    load: (api) => api.get('/orders/$id'),
    builder: (context, row, reload) {
      final api = ref.read(apiProvider);
      final expert = str(row, 'expert_id') == ref.read(sessionProvider)?.id;
      final status = str(row, 'status');
      final review = object(row['review']);
      final dispute = object(row['dispute']);
      Future<void> action(String path, [Record body = const {}]) async {
        await api.post('/orders/$id/$path', body);
        if (context.mounted) reload();
      }

      return [
        Text(
          localized(status),
          style: Theme.of(context).textTheme.headlineSmall,
        ),
        const SizedBox(height: 4),
        Text(str(row, 'order_no')),
        if (row['service_mode'] != 'online' &&
            ['paid', 'accepted', 'in_service'].contains(status)) ...[
          const SizedBox(height: 8),
          Card(
            color: Theme.of(context).colorScheme.errorContainer,
            child: Padding(
              padding: const EdgeInsets.all(12),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    '线下见面安全提示',
                    style: Theme.of(context).textTheme.titleSmall?.copyWith(
                      color: Theme.of(context).colorScheme.onErrorContainer,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    '见面前请核实对方身份信息并向亲友报备行程，拒绝任何私下加价或转账要求。遇紧急情况请直接点击下方一键求助并拨打 110。',
                    style: Theme.of(context).textTheme.bodySmall?.copyWith(
                      color: Theme.of(context).colorScheme.onErrorContainer,
                    ),
                  ),
                ],
              ),
            ),
          ),
        ],
        if ([
          'paid',
          'accepted',
          'in_service',
          'pending_confirm',
        ].contains(status)) ...[
          const SizedBox(height: 8),
          FilledButton.icon(
            style: FilledButton.styleFrom(
              backgroundColor: Theme.of(context).colorScheme.error,
              foregroundColor: Theme.of(context).colorScheme.onError,
            ),
            icon: const Icon(Icons.sos_outlined),
            label: const Text('一键求助（SOS）'),
            onPressed: () async {
              final confirmed = await showDialog<bool>(
                context: context,
                builder: (dialogContext) => AlertDialog(
                  title: const Text('发起紧急求助（SOS）'),
                  content: const Text(
                    '点击确认将立即向平台值班安全客服发送当前订单与位置告警。如正处于紧急人身危险，请同步直接拨打 110 报警。',
                  ),
                  actions: [
                    TextButton(
                      onPressed: () => Navigator.pop(dialogContext, false),
                      child: const Text('取消'),
                    ),
                    FilledButton(
                      style: FilledButton.styleFrom(
                        backgroundColor: Theme.of(dialogContext)
                            .colorScheme
                            .error,
                      ),
                      onPressed: () => Navigator.pop(dialogContext, true),
                      child: const Text('确认一键求助'),
                    ),
                  ],
                ),
              );
              if (confirmed != true || !context.mounted) return;
              try {
                final point =
                    await askPoint(context) ??
                    {'lat': 31.2304, 'lng': 121.4737};
                await api.post('/orders/sos', {
                  'order_no': str(row, 'order_no'),
                  ...point,
                });
                if (context.mounted) {
                  toast(context, '已上报紧急求助，平台安全专员将立即联系您');
                }
              } catch (error) {
                if (context.mounted) toast(context, error);
              }
            },
          ),
        ],
        const SectionHeading('预约与费用'),
        Card(
          child: Column(
            children: [
              ListTile(
                title: const Text('预约时间'),
                trailing: Text(localTime(row['service_start_at'])),
              ),
              ListTile(
                title: const Text('服务方式'),
                trailing: Text(localized(row['service_mode'])),
              ),
              if (str(row, 'service_address').isNotEmpty)
                ListTile(
                  title: const Text('服务地址'),
                  subtitle: Text(str(row, 'service_address')),
                ),
              ListTile(
                title: const Text('订单金额'),
                trailing: Text(money(row['total_amount'])),
              ),
              if (status == 'completed')
                ListTile(
                  title: const Text('达人所得'),
                  trailing: Text(money(row['expert_income'])),
                ),
            ],
          ),
        ),
        if (expert && status == 'paid') ...[
          SubmitButton('接受订单', () => action('accept')),
          SubmitButton('拒绝订单', () => action('reject'), outlined: true),
        ],
        if (!expert && status == 'pending_payment')
          FilledButton(
            onPressed: () async {
              await Navigator.of(context).push(
                MaterialPageRoute<void>(
                  builder: (_) => PaymentPage(order: row),
                ),
              );
              if (context.mounted) reload();
            },
            child: const Text('去支付'),
          ),
        if (expert && status == 'accepted')
          SubmitButton('开始服务 / 签到', () async {
            if (row['service_mode'] == 'online') return action('checkin');
            final point = await askPoint(context);
            if (point != null) await action('checkin', point);
          }),
        if (expert && status == 'in_service')
          SubmitButton('标记服务完成', () => action('finish')),
        if (!expert && status == 'pending_confirm')
          SubmitButton('确认完成', () => action('confirm')),
        if ((!expert && ['pending_payment', 'paid'].contains(status)) ||
            status == 'accepted')
          SubmitButton('取消订单', () async {
            final reason = await askText(context, '取消订单原因');
            if (reason != null) await action('cancel', {'reason': reason});
          }, outlined: true),
        if ([
          'paid',
          'accepted',
          'in_service',
          'pending_confirm',
        ].contains(status))
          SubmitButton('发起纠纷', () async {
            final reason = await askText(context, '请说明纠纷原因', limit: 1000);
            if (reason != null && reason.isNotEmpty) {
              await action('dispute', {'reason': reason});
            }
          }, outlined: true),
        if (dispute.isNotEmpty)
          Card(
            child: ListTile(
              title: Text(localized(dispute['status'])),
              subtitle: Text(
                str(
                  dispute,
                  dispute['resolution'] == null ? 'reason' : 'resolution',
                ),
              ),
            ),
          ),
        if (!expert && status == 'completed' && review.isEmpty)
          FilledButton(
            onPressed: () async {
              await Navigator.of(
                context,
              ).push(MaterialPageRoute<void>(builder: (_) => ReviewPage(id)));
              if (context.mounted) reload();
            },
            child: const Text('评价服务'),
          ),
        if (review.isNotEmpty) ...[
          const SectionHeading('服务评价'),
          Card(
            child: ListTile(
              title: Text('${review['rating']} / 5'),
              subtitle: Text(str(review, 'content')),
            ),
          ),
        ],
        const SectionHeading('订单动态'),
        for (final event in records(row['events']))
          ListTile(
            dense: true,
            leading: const Icon(Icons.circle, size: 9),
            title: Text(localized(event['to_status'])),
            subtitle: Text(
              [
                localTime(event['created_at']),
                if (event['note'] != null) str(event, 'note'),
                if ((int.tryParse(str(event, 'refund_amount')) ?? 0) > 0)
                  '退款 ${money(event['refund_amount'])}',
              ].join(' · '),
            ),
          ),
      ];
    },
  );
}

class PaymentPage extends ConsumerStatefulWidget {
  const PaymentPage({super.key, required this.order});
  final Record order;
  @override
  ConsumerState<PaymentPage> createState() => _PaymentPageState();
}

class _PaymentPageState extends ConsumerState<PaymentPage> {
  String _channel = demoMode ? 'wechat' : 'balance';
  String? _key;
  Record? _payment;

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('订单支付')),
    body: ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Text(
          money(widget.order['total_amount']),
          style: Theme.of(context).textTheme.headlineLarge,
        ),
        const SizedBox(height: 16),
        DropdownButtonFormField<String>(
          initialValue: _channel,
          decoration: const InputDecoration(labelText: '支付方式'),
          items: paymentChannels,
          onChanged: _payment != null
              ? null
              : (value) {
                  if (value != null) {
                    setState(() {
                      _channel = value;
                      _key = null;
                    });
                  }
                },
        ),
        const SizedBox(height: 16),
        SubmitButton(
          _channel == 'balance'
              ? '余额支付'
              : demoMode
              ? '完成模拟支付'
              : '确认支付',
          () async {
            final api = ref.read(apiProvider);
            if (_payment == null) {
              final id = str(widget.order, 'id');
              final result = await api.post('/orders/$id/pay', {
                'channel': _channel,
              }, _key ??= api.key());
              if (_channel != 'balance' && mounted) {
                setState(() => _payment = result);
              }
            }
            if (_channel != 'balance' && _payment != null) {
              await checkout(api, _payment!);
            }
            if (context.mounted) Navigator.pop(context);
          },
        ),
      ],
    ),
  );
}

List<DropdownMenuItem<String>> get paymentChannels => [
  const DropdownMenuItem(value: 'balance', child: Text('余额')),
  if (!demoMode) const DropdownMenuItem(value: 'wechat', child: Text('微信支付')),
  if (!demoMode) const DropdownMenuItem(value: 'alipay', child: Text('支付宝')),
  if (demoMode) const DropdownMenuItem(value: 'wechat', child: Text('模拟微信')),
  if (demoMode) const DropdownMenuItem(value: 'alipay', child: Text('模拟支付宝')),
];

class ReviewPage extends ConsumerStatefulWidget {
  const ReviewPage(this.id, {super.key});
  final String id;
  @override
  ConsumerState<ReviewPage> createState() => _ReviewPageState();
}

class _ReviewPageState extends ConsumerState<ReviewPage> {
  int _rating = 5;
  bool _anonymous = false;
  final _content = TextEditingController();
  @override
  void dispose() {
    _content.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('评价服务')),
    body: ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Wrap(
          children: List.generate(
            5,
            (index) => IconButton(
              tooltip: '${index + 1} 星',
              icon: Icon(
                index < _rating ? Icons.star : Icons.star_outline,
                color: Theme.of(context).colorScheme.primary,
              ),
              onPressed: () => setState(() => _rating = index + 1),
            ),
          ),
        ),
        TextField(
          controller: _content,
          maxLength: 1000,
          maxLines: 4,
          decoration: const InputDecoration(labelText: '服务体验'),
        ),
        SwitchListTile(
          title: const Text('匿名评价'),
          value: _anonymous,
          onChanged: (value) => setState(() => _anonymous = value),
        ),
        SubmitButton('提交评价', () async {
          await ref.read(apiProvider).post('/orders/${widget.id}/review', {
            'rating': _rating,
            if (_content.text.trim().isNotEmpty)
              'content': _content.text.trim(),
            'is_anonymous': _anonymous,
          });
          if (context.mounted) Navigator.pop(context);
        }),
      ],
    ),
  );
}

Future<Record?> askPoint(BuildContext context) async {
  final lat = await askText(context, '位置纬度', limit: 24);
  if (lat == null || !context.mounted) return null;
  final lng = await askText(context, '位置经度', limit: 24);
  if (lng == null) return null;
  final latitude = double.tryParse(lat);
  final longitude = double.tryParse(lng);
  if (latitude == null ||
      longitude == null ||
      !latitude.isFinite ||
      !longitude.isFinite ||
      latitude.abs() > 90 ||
      longitude.abs() > 180) {
    throw const ApiException('请输入有效经纬度');
  }
  return {'lat': latitude, 'lng': longitude};
}
