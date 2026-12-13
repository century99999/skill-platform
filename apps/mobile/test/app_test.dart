import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart'
    show BackButton, Size, NavigationDestination;
import 'package:skill_platform/api.dart';
import 'package:skill_platform/appearance.dart';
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

  testWidgets(
    'compact sign-in keeps verification controls reachable above keyboard',
    (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(320, 568);
      tester.view.viewInsets = const FakeViewPadding(bottom: 260);
      addTearDown(tester.view.reset);
      await tester.pumpWidget(
        app(
          MemoryRefreshTokenStore(),
          (request) async => throw rejected(request, 500),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.byType(PhotoBackground), findsOneWidget);
      for (final label in ['手机号', '验证码', '发送验证码', '验证码登录']) {
        final control = find.text(label);
        await tester.ensureVisible(control);
        await tester.pumpAndSettle();
        expect(tester.getCenter(control).dy, inInclusiveRange(0, 308));
      }
    },
  );

  testWidgets(
    'compact discovery switches feeds and keeps one photo across tabs and search',
    (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(320, 640);
      addTearDown(tester.view.reset);
      await tester.pumpWidget(
        app(MemoryRefreshTokenStore('refresh-old'), (request) async {
          if (request.path.endsWith('/auth/refresh')) {
            return success(request, sessionData('rotated'));
          }
          if (request.path.endsWith('/home/feed')) {
            return success(request, {
              'categories': [
                {'id': '1', 'name': '摄影服务'},
              ],
              'recommended_skills': [
                {
                  'id': '2',
                  'title': '人像摄影',
                  'price': 1999,
                  'price_unit': 'hour',
                  'service_modes': ['online'],
                },
              ],
              'recommended_experts': [
                {'id': '3', 'nickname': '摄影师'},
              ],
            });
          }
          return success(request, {'profile_initialized': true, 'items': []});
        }),
      );
      await tester.pumpAndSettle();
      final photo = find.byType(PhotoBackground);
      final initial = tester.element(photo);
      expect(find.text('摄影服务'), findsOneWidget);
      expect(find.text('人像摄影'), findsOneWidget);
      await tester.tap(find.text('推荐达人'));
      await tester.pumpAndSettle();
      expect(find.text('摄影师'), findsOneWidget);
      expect(find.text('人像摄影'), findsNothing);
      await tester.tap(find.text('搜索技能或达人'));
      await tester.pumpAndSettle();
      expect(find.text('关键词'), findsOneWidget);
      expect(tester.element(photo), same(initial));
      await tester.tap(find.byType(BackButton));
      await tester.pumpAndSettle();
      for (final label in ['需求', '订单', '消息', '我的', '首页']) {
        final tab = find.byWidgetPredicate(
          (w) => w is NavigationDestination && w.label == label,
        );
        await tester.tap(tab);
        await tester.pumpAndSettle();
        expect(tester.element(photo), same(initial));
      }
    },
  );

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
      'startup refresh failure ($status) only clears rejected credentials',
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
        expect(store.token, status == 401 ? isNull : equals('refresh-old'));
        expect(
          find.text('未能恢复登录，点此重试'),
          status == 401 ? findsNothing : findsOneWidget,
        );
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
