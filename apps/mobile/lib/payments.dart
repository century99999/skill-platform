import 'dart:async';
import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';
import 'package:fluwx/fluwx.dart';
import 'package:tobias/tobias.dart';

import 'api.dart';
import 'oauth.dart';
import 'widgets.dart';

Payment wechatRequest(Record p) => Payment(
  appId: str(p, 'appid'),
  partnerId: str(p, 'partnerid'),
  prepayId: str(p, 'prepayid'),
  packageValue: str(p, 'package'),
  nonceStr: str(p, 'noncestr'),
  timestamp: int.parse(str(p, 'timestamp')),
  sign: str(p, 'sign'),
);

Future<bool> _launch(Record payment) async {
  final p = object(payment['pay_params']);
  if (payment['channel'] == 'alipay') {
    final result = await Tobias().pay(str(p, 'order_string'));
    return result['resultStatus'].toString() == '6001';
  }
  if (payment['channel'] != 'wechat' ||
      str(p, 'appid') != wxId ||
      !await registerWechat()) {
    throw const ApiException('无法使用微信支付');
  }
  final callback = Completer<bool>();
  final sub = wechat.addSubscriber((result) {
    if (result is WeChatPaymentResponse && !callback.isCompleted) {
      callback.complete(result.errCode == -2);
    }
  });
  try {
    if (!await wechat.pay(which: wechatRequest(p))) {
      throw const ApiException('无法打开微信支付');
    }
    return await callback.future.timeout(
      const Duration(minutes: 2),
      onTimeout: () => false,
    );
  } finally {
    sub.cancel();
  }
}

// A callback or a foreground event only triggers a server read.
Future<void> checkout(
  SkillApi api,
  Record payment, {
  Future<bool> Function(Record)? launch,
  Duration delay = const Duration(seconds: 1),
}) async {
  if (payment['channel'] == 'balance') return;
  final id = str(payment, 'payment_id');
  if (id.isEmpty) throw const ApiException('缺少支付编号');
  final owner = api.credentials()?.id;
  final resumed = Completer<bool>();
  final listener = AppLifecycleListener(
    onResume: () {
      if (!resumed.isCompleted) resumed.complete(false);
    },
  );
  var cancelled = false;
  Object? failure;
  try {
    if (demoMode && launch == null) {
      await api.call('POST', '/dev/payments/$id/succeed', development: true);
    } else {
      cancelled = await Future.any([
        (launch ?? _launch)(payment),
        resumed.future,
      ]).timeout(const Duration(minutes: 3), onTimeout: () => false);
    }
  } catch (e) {
    failure = e;
  } finally {
    listener.dispose();
  }
  for (var attempt = 0; attempt < 6; attempt++) {
    if (owner != api.credentials()?.id) throw const ApiException('账号已变更');
    final server = await api.get('/payments/$id/status');
    if (server['status'] == 'succeeded') return;
    if (server['status'] != 'created') throw const ApiException('支付已关闭');
    if (cancelled) throw const ApiException('已取消支付');
    if (failure != null) throw const ApiException('收银台未完成，请核对支付状态');
    if (attempt < 5) await Future<void>.delayed(delay);
  }
  throw const ApiException('支付结果待确认，请稍后刷新，避免重复付款');
}

const _store = MethodChannel('skill/store');
final purchasesProvider = Provider.autoDispose((ref) {
  ref.watch(sessionProvider.select((s) => s?.id));
  final store = Purchases(ref.read(apiProvider));
  if (ios && !demoMode) {
    _store.setMethodCallHandler((call) async {
      if (call.method == 'update') await store.recover([call.arguments]);
    });
    ref.onDispose(() => _store.setMethodCallHandler(null));
    unawaited(store.recover());
  }
  return store;
});

class Purchases {
  Purchases(this.api) : owner = api.credentials()?.id;
  final SkillApi api;
  final String? owner;
  final _pending = <String, Future<void>>{};
  Future<String> token() async {
    final value = str(
      await api.get('/iap/apple/account-token'),
      'app_account_token',
    ).toLowerCase();
    if (value.isEmpty || owner != api.credentials()?.id) {
      throw const ApiException('购买账号不匹配');
    }
    return value;
  }

  Future<void> recover([List<dynamic>? entries]) async {
    try {
      final pending =
          entries ?? await _store.invokeListMethod<dynamic>('unfinished') ?? [];
      if (pending.isEmpty) return;
      final account = await token();
      for (final entry in pending) {
        try {
          await report(Map<String, dynamic>.from(entry as Map), account);
        } catch (_) {
          /* StoreKit retains it for another launch. */
        }
      }
    } catch (_) {
      /* Retry on next authenticated launch. */
    }
  }

  Future<void> report(Record data, String account) {
    final id = str(data, 'id');
    if (id.isEmpty ||
        str(data, 'token') != account ||
        owner != api.credentials()?.id) {
      throw const ApiException('购买账号不匹配');
    }
    return _pending.putIfAbsent(id, () async {
      try {
        final result = await api.post('/iap/apple/verify', {
          'signed_transaction': data['jws'],
        });
        if (result['transaction_id'] != id ||
            result['product_id'] != data['product'] ||
            !['verified', 'refunded', 'revoked'].contains(result['status'])) {
          throw const ApiException('交易尚未核实');
        }
        if (!demoMode) {
          await _store.invokeMethod<void>('finish', {
            'id': id,
            'token': account,
          });
        }
        if (result['status'] != 'verified') throw const ApiException('交易已撤销');
      } finally {
        _pending.remove(id);
      }
    });
  }

  Future<void> buy(String product) async {
    final account = await token();
    final id = api.key();
    final data = demoMode
        ? <String, dynamic>{
            'id': id,
            'token': account,
            'product': product,
            'jws': jsonEncode({'transaction_id': id, 'product_id': product}),
          }
        : await _store.invokeMapMethod<String, dynamic>('buy', {
                'token': account,
                'product': product,
              }) ??
              {};
    if (data['state'] == 'cancelled') throw const ApiException('已取消购买');
    if (data['state'] == 'pending') throw const ApiException('等待批准，完成后自动处理');
    await report(data, account);
  }
}

class DigitalShop extends ConsumerStatefulWidget {
  const DigitalShop({super.key});
  @override
  ConsumerState<DigitalShop> createState() => _DigitalShopState();
}

class _DigitalShopState extends ConsumerState<DigitalShop> {
  String channel = 'wechat';
  final keys = <String, String>{};
  bool busy = false;
  @override
  Widget build(BuildContext context) => LoadedPage(
    title: '虚拟币与 VIP',
    load: (api) async => {
      'coin': await api.call(
        'GET',
        '/coins/products',
        query: {'platform': ios ? 'ios' : 'android'},
      ),
      'vip': await api.call('GET', '/vip/plans'),
    },
    builder: (context, data, reload) => [
      if (!ios)
        DropdownButtonFormField<String>(
          initialValue: channel,
          items: const [
            DropdownMenuItem(value: 'wechat', child: Text('微信支付')),
            DropdownMenuItem(value: 'alipay', child: Text('支付宝')),
          ],
          onChanged: (v) {
            if (v != null && !busy) setState(() => channel = v);
          },
        ),
      for (final kind in ['coin', 'vip'])
        for (final item in records(data[kind]))
          SubmitButton(
            '${str(item, "name")} · ${money(item["price_cny"])}',
            () async {
              if (busy) return;
              busy = true;
              try {
                if (ios) {
                  await ref
                      .read(purchasesProvider)
                      .buy(
                        str(
                          item,
                          kind == 'coin' ? 'iap_product_id' : 'product_id',
                        ),
                      );
                } else {
                  final api = ref.read(apiProvider);
                  final sku = '$kind:${item["id"]}:$channel';
                  final paid = await api.post('/digital/pay', {
                    'kind': kind,
                    'product_id': item['id'],
                    'channel': channel,
                  }, keys.putIfAbsent(sku, api.key));
                  await checkout(api, paid);
                  keys.remove(sku);
                }
                if (context.mounted) toast(context, '购买成功');
              } finally {
                busy = false;
              }
            },
          ),
    ],
  );
}
