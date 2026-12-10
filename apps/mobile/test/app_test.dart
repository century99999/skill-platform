import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:skill_platform/api.dart';
import 'package:skill_platform/compliance.dart';
import 'package:skill_platform/main.dart';
import 'package:skill_platform/version_check.dart';

import 'support/fake_session_api.dart';
import 'support/memory_refresh_token_store.dart';

void main() {
  testWidgets('without a saved token the app opens the SMS sign-in form', (
    tester,
  ) async {
    final requests = <RequestOptions>[];
    await tester.pumpWidget(
      app(MemoryRefreshTokenStore(), (request) async {
        requests.add(request);
        throw rejected(request, 500);
      }),
    );
    await tester.pumpAndSettle();
    expect(requests, isEmpty);
    expect(find.text('手机号'), findsOneWidget);
    expect(find.text('验证码登录'), findsOneWidget);
  });

  testWidgets('startup waits for rotation and opens the signed-in app', (
    tester,
  ) async {
    final store = MemoryRefreshTokenStore('refresh-old');
    final refresh = Completer<void>();
    final requests = <RequestOptions>[];
    await tester.pumpWidget(
      app(store, (request) async {
        requests.add(request);
        if (request.path.endsWith('/auth/refresh')) {
          await refresh.future;
          return success(request, sessionData('rotated'));
        }
        return success(request, {'profile_initialized': true});
      }),
    );
    for (var i = 0; requests.isEmpty && i < 10; i++) {
      await tester.pump(const Duration(milliseconds: 10));
    }
    expect(find.bySemanticsLabel('正在恢复登录'), findsOneWidget);
    expect(find.text('验证码登录'), findsNothing);
    expect(requests, hasLength(1));
    expect(requests.single.path, '/api/v1/auth/refresh');
    expect(requests.single.data, {'refresh_token': 'refresh-old'});
    expect(requests.single.headers['Authorization'], isNull);

    refresh.complete();
    await tester.pumpAndSettle();
    expect(find.text('找技能'), findsOneWidget);
    expect(store.token, 'refresh-rotated');
    expect(requests[1].path, '/api/v1/account/me');
    expect(requests[1].headers['Authorization'], 'Bearer access-rotated');
  });

  for (final status in [401, 503]) {
    testWidgets(
      'startup refresh failure ($status) clears the token and opens sign-in',
      (tester) async {
        final store = MemoryRefreshTokenStore('refresh-old');
        final requests = <RequestOptions>[];
        await tester.pumpWidget(
          app(store, (request) async {
            requests.add(request);
            throw rejected(request, status);
          }),
        );
        await tester.pumpAndSettle();
        expect(requests.single.path, '/api/v1/auth/refresh');
        expect(store.token, isNull);
        expect(find.text('验证码登录'), findsOneWidget);
      },
    );
  }
}

ProviderScope app(MemoryRefreshTokenStore store, FakeResponse respond) =>
    ProviderScope(
      overrides: [
        privacyConsentStoreProvider.overrideWithValue(
          MemoryRefreshTokenStore(privacyConsentVersion),
        ),
        appVersionCheckProvider.overrideWith((ref) async => null),
        refreshTokenStoreProvider.overrideWithValue(store),
        apiProvider.overrideWith((ref) {
          final api = SkillApi(
            credentials: () => ref.read(sessionProvider),
            change: ref.read(sessionProvider.notifier).set,
            tokens: ref.read(refreshTokenStoreProvider),
            dio: fakeDio(respond),
          );
          ref.onDispose(api.close);
          return api;
        }),
      ],
      child: const SkillPlatform(),
    );
