import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:skill_platform/api.dart';
import 'package:skill_platform/risk.dart';

import 'support/fake_session_api.dart';
import 'support/memory_refresh_token_store.dart';

void main() {
  test('Tencent callback handles cancellation and fallback tickets', () {
    expect(
      captchaToken({
        'ret': 0,
        'ticket': 'tr03XaCUZPAlPdIMqv17',
        'randstr': 'abc1',
      }),
      'tr03XaCUZPAlPdIMqv17.abc1',
    );
    expect(captchaToken({'ret': 2}), isNull);
    expect(
      captchaToken({'ret': 0, 'ticket': 'trerror_bad', 'randstr': 'abc1'}),
      isNull,
    );
    for (final path in [
      '/auth/sms-code',
      '/auth/login/sms',
      '/auth/login/apple',
      '/auth/login/wechat',
      '/orders',
      '/demands',
      '/me/withdrawals',
      '/users/42/contact/unlock',
    ]) {
      expect(protectedRequest('POST', path), isTrue);
      expect(protectedRequest('GET', path), isFalse);
    }
  });
  for (final code in [40303, 40302]) {
    test(
      'only expired tickets retry, preserving order and key ($code)',
      () async {
        var count = 0;
        final sent = <RequestOptions>[];
        final orders = <String>{};
        final api = SkillApi(
          credentials: () => const Session('1', 'a', 'r'),
          change: (_) {},
          tokens: MemoryRefreshTokenStore(),
          ticket: () async => 'ticket-${++count}',
          dio: fakeDio((req) async {
            sent.add(req);
            if (sent.length == 1) {
              final error = rejected(req, 403);
              error.response!.data = {'code': code, 'message': 'denied'};
              throw error;
            }
            orders.add(req.headers['Idempotency-Key']);
            return success(req, {'id': '1'});
          }),
        );
        addTearDown(api.close);
        final pending = api.post('/orders', {'skill_id': '2'}, 'original-key');
        if (code == 40302) {
          await expectLater(pending, throwsA(isA<ApiException>()));
          expect(sent, hasLength(1));
          return;
        }
        expect((await pending)['id'], '1');
        expect(sent.map((r) => r.headers['X-Device-Risk-Token']), [
          'ticket-1',
          'ticket-2',
        ]);
        expect(sent.map((r) => r.headers['Idempotency-Key']), [
          'original-key',
          'original-key',
        ]);
        expect(sent.first.data, sent.last.data);
        expect(orders, hasLength(1));
      },
    );
  }
}
