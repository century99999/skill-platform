import 'package:flutter_test/flutter_test.dart';
import 'package:flutter/services.dart';
import 'package:skill_platform/api.dart';
import 'package:skill_platform/payments.dart';

import 'support/fake_session_api.dart';
import 'support/memory_refresh_token_store.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  const store = MethodChannel('skill/store');
  const payment = {'payment_id': '9', 'channel': 'wechat'};
  SkillApi api(FakeResponse respond) {
    final client = SkillApi(
      credentials: () => const Session('1', 'access', 'refresh'),
      change: (_) {},
      tokens: MemoryRefreshTokenStore(),
      dio: fakeDio(respond),
    );
    addTearDown(client.close);
    return client;
  }

  test('PayReq preserves the signed fields', () {
    final req = wechatRequest({
      'appid': 'wx8888888888888888',
      'partnerid': '1900000109',
      'prepayid': 'WX1217752501201407033233368018',
      'package': 'Sign=WXPay',
      'noncestr': '5K8264ILTKCH16CQ2502SI8ZNMTM67VS',
      'timestamp': '1412000000',
      'sign': 'fixture',
    });
    expect(req.packageValue, 'Sign=WXPay');
    expect(req.timestamp, 1412000000);
  });
  test('cancelled SDK and unpaid server never show success', () async {
    final client = api((r) async => success(r, {'status': 'created'}));
    await expectLater(
      checkout(client, payment, launch: (_) async => true),
      throwsA(predicate((e) => e.toString() == '已取消支付')),
    );
  });
  test('SDK success waits for delayed notice', () async {
    var calls = 0;
    final client = api(
      (r) async =>
          success(r, {'status': ++calls == 3 ? 'succeeded' : 'created'}),
    );
    await checkout(
      client,
      payment,
      launch: (_) async => false,
      delay: Duration.zero,
    );
    expect(calls, 3);
  });
  test(
    'unfinished delivery survives interruption and coalesces duplicates',
    () async {
      var sent = 0, finished = 0;
      final messenger =
          TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
      const entry = {
        'id': '2000000000000001',
        'token': 'account',
        'product': 'com.skillplatform.coin.60',
        'jws': 'header.payload.signature',
      };
      messenger.setMockMethodCallHandler(store, (call) async {
        if (call.method == 'unfinished') return [entry];
        if (call.method == 'finish') finished++;
        return null;
      });
      addTearDown(() => messenger.setMockMethodCallHandler(store, null));
      final client = api((r) async {
        if (r.path.endsWith('/account-token')) {
          return success(r, {'app_account_token': 'account'});
        }
        if (++sent == 1) throw rejected(r, 503);
        return success(r, {
          'transaction_id': entry['id'],
          'product_id': entry['product'],
          'status': 'verified',
        });
      });
      await Purchases(client).recover();
      expect(finished, 0);
      final second = Purchases(client);
      await Future.wait([second.recover(), second.recover()]);
      expect(sent, 2);
      expect(finished, demoMode ? 0 : 1);
      await second.recover([
        {...entry, 'token': 'other'},
      ]);
      expect(sent, 2);
    },
  );
}
