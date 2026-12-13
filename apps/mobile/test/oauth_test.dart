import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';
import 'package:skill_platform/api.dart';
import 'package:skill_platform/oauth.dart';

import 'support/fake_session_api.dart';
import 'support/memory_refresh_token_store.dart';

void main() {
  for (final provider in ['apple', 'wechat']) {
    for (final flow in ['cancel', 'first', 'return']) {
      testWidgets('$provider $flow', (t) async {
        final store = MemoryRefreshTokenStore();
        final requests = <String>[];
        final data = <Map>[];
        final api = SkillApi(
          credentials: () => null,
          change: (_) {},
          tokens: store,
          ticket: () async => 'mock-safe',
          dio: fakeDio((r) async {
            requests.add(r.path);
            if (r.path.endsWith('/nonce')) {
              return success(r, {'nonce': 'server-nonce'});
            }
            if (r.path.endsWith('/sms-code')) return success(r, {});
            data.add(r.data as Map);
            if (flow == 'first' && data.length == 1) {
              return success(r, {
                'need_bind_phone': true,
                'bind_token': 'challenge',
              });
            }
            return success(r, sessionData('ok'));
          }),
        );
        addTearDown(api.close);
        await t.pumpWidget(
          ProviderScope(
            overrides: [apiProvider.overrideWithValue(api)],
            child: const MaterialApp(
              home: Scaffold(body: SocialLogin(simulated: true)),
            ),
          ),
        );
        Future<void> tap(String title) async {
          await t.tap(find.text(title));
          await t.pump();
          await t.pump(const Duration(milliseconds: 500));
          await t.pump();
        }

        await tap(provider == 'apple' ? '通过 Apple 登录' : '微信登录');
        await tap(flow == 'cancel' ? '取消' : '同意授权');
        if (flow == 'cancel') {
          expect(store.token, isNull);
          expect(data, isEmpty);
          return;
        }
        expect(requests.last, '/api/v1/auth/login/$provider');
        if (provider == 'apple') {
          expect(data.first['nonce'], 'server-nonce');
          expect(data.first['identity_token'], isNotEmpty);
        } else {
          expect(data.first['code'], isNotEmpty);
        }
        if (flow == 'first') {
          expect(store.token, isNull);
          await t.enterText(find.byType(TextField).first, '19900000001');
          await tap('获取绑定验证码');
          await t.enterText(find.byType(TextField).last, '123456');
          await tap('确认绑定');
          expect(data.last, {
            'bind_token': 'challenge',
            'phone': '19900000001',
            'sms_code': '123456',
          });
        }
        expect(store.token, 'refresh-ok');
      });
    }
  }
}
