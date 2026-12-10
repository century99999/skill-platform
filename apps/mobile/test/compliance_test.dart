import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:skill_platform/api.dart';
import 'package:skill_platform/compliance.dart';
import 'package:skill_platform/crash_reporter.dart';
import 'package:skill_platform/main.dart';
import 'package:skill_platform/orders.dart';
import 'package:skill_platform/version_check.dart';

import 'support/fake_session_api.dart';
import 'support/memory_refresh_token_store.dart';

void main() {
  testWidgets(
    'before privacy consent the app makes zero requests and displays 18+ notice and disclosures',
    (tester) async {
      final requests = <RequestOptions>[];
      final consentStore = MemoryRefreshTokenStore();
      final tokenStore = MemoryRefreshTokenStore('refresh-old');
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            privacyConsentStoreProvider.overrideWithValue(consentStore),
            refreshTokenStoreProvider.overrideWithValue(tokenStore),
            appVersionCheckProvider.overrideWith((ref) async => null),
            apiProvider.overrideWith((ref) {
              final api = SkillApi(
                credentials: () => ref.read(sessionProvider),
                change: ref.read(sessionProvider.notifier).set,
                tokens: ref.read(refreshTokenStoreProvider),
                dio: fakeDio((request) async {
                  requests.add(request);
                  if (request.path.endsWith('/auth/refresh')) {
                    throw rejected(request, 401);
                  }
                  return success(request, {});
                }),
              );
              ref.onDispose(api.close);
              return api;
            }),
          ],
          child: const SkillPlatform(),
        ),
      );
      await tester.pumpAndSettle();

      expect(requests, isEmpty);
      expect(find.text('服务协议与隐私保护提示'), findsOneWidget);
      expect(find.textContaining('未满 18 周岁限制提示'), findsOneWidget);

      await tester.tap(find.text('《个人信息收集清单》'));
      await tester.pumpAndSettle();
      expect(find.text('个人信息收集清单'), findsOneWidget);
      expect(requests, isEmpty);
      await tester.tap(find.byType(BackButton));
      await tester.pumpAndSettle();

      await tester.tap(find.text('《第三方 SDK 共享清单》'));
      await tester.pumpAndSettle();
      expect(find.text('第三方 SDK 共享清单'), findsOneWidget);
      expect(requests, isEmpty);
      await tester.tap(find.byType(BackButton));
      await tester.pumpAndSettle();

      await tester.tap(find.text('同意并继续（确认已满 18 周岁）'));
      await tester.pumpAndSettle();
      expect(consentStore.token, privacyConsentVersion);
      expect(requests, hasLength(1));
      expect(requests.single.path, '/api/v1/auth/refresh');
      expect(find.text('验证码登录'), findsOneWidget);
    },
  );

  testWidgets('mandatory version update dialog cannot be dismissed', (
    tester,
  ) async {
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          privacyConsentStoreProvider.overrideWithValue(
            MemoryRefreshTokenStore(privacyConsentVersion),
          ),
          refreshTokenStoreProvider.overrideWithValue(MemoryRefreshTokenStore()),
          appVersionCheckProvider.overrideWith(
            (ref) async => const AppVersionInfo(
              updateAvailable: true,
              forceUpdate: true,
              currentBuild: 1,
              latestVersion: '1.2.0',
              downloadUrl: 'https://apps.apple.com/app/id0000000000',
              releaseNotes: '关键安全更新',
            ),
          ),
        ],
        child: const SkillPlatform(),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('需要更新版本'), findsOneWidget);
    expect(find.text('最新版本：v1.2.0'), findsOneWidget);
    expect(find.text('稍后再说'), findsNothing);
    expect(find.text('前往更新'), findsOneWidget);
  });

  testWidgets('offline checkout and order detail display safety prompt and SOS', (
    tester,
  ) async {
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          apiProvider.overrideWith((ref) {
            final api = SkillApi(
              credentials: () => const Session('u1', 'access', 'refresh'),
              change: (_) {},
              tokens: MemoryRefreshTokenStore(),
              dio: fakeDio((request) async {
                if (request.path.endsWith('/orders/o1')) {
                  return success(request, {
                    'id': 'o1',
                    'order_no': 'o_1234567890abcdef1234567890abcdef',
                    'expert_id': 'u2',
                    'status': 'accepted',
                    'service_mode': 'onsite',
                    'service_start_at': '2026-12-12T10:00:00Z',
                    'total_amount': '1999',
                    'events': const [],
                  });
                }
                return success(request, {});
              }),
            );
            ref.onDispose(api.close);
            return api;
          }),
        ],
        child: const MaterialApp(home: OrderDetail('o1')),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('线下见面安全提示'), findsOneWidget);
    expect(find.text('一键求助（SOS）'), findsOneWidget);
  });

  test('CrashReporter stays inert before consent and scrubs PII/tokens', () async {
    final sent = <String>[];
    final reporter = CrashReporter(
      dsn: 'https://publickey@sentry.example.com/42',
      dio: fakeDio((request) async {
        sent.add(request.data.toString());
        return success(request, {});
      }),
    );
    addTearDown(reporter.dispose);

    expect(reporter.configured, isTrue);
    expect(
      await reporter.capture(
        Exception('Bearer secret-token-123 phone 13800138000 id 11010519491231002X'),
        StackTrace.current,
      ),
      isFalse,
    );
    expect(sent, isEmpty);

    reporter.enableAfterConsent();
    expect(
      await reporter.capture(
        Exception('Bearer secret-token-123 phone 13800138000 id 11010519491231002X'),
        StackTrace.current,
      ),
      isTrue,
    );
    expect(sent, hasLength(1));
    expect(sent.single, isNot(contains('secret-token-123')));
    expect(sent.single, isNot(contains('13800138000')));
    expect(sent.single, isNot(contains('11010519491231002X')));
    expect(sent.single, contains('[REDACTED]'));
    expect(sent.single, contains('[REDACTED_PHONE]'));
    expect(sent.single, contains('[REDACTED_ID_CARD]'));
  });
}
