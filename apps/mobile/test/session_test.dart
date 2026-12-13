import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:skill_platform/api.dart';

import 'support/fake_session_api.dart';
import 'support/memory_refresh_token_store.dart';

void main() {
  late MemoryRefreshTokenStore store;
  Session? session;
  setUp(() {
    store = MemoryRefreshTokenStore();
    session = null;
  });

  SkillApi client(FakeResponse respond) {
    final api = SkillApi(
      credentials: () => session,
      change: (next) => session = next,
      tokens: store,
      ticket: () async => 'mock-safe',
      dio: fakeDio(respond),
    );
    addTearDown(api.close);
    return api;
  }

  test('SMS login stores only the refresh token', () async {
    final api = client((request) async {
      expect(request.path, '/api/v1/auth/login/sms');
      return success(request, sessionData('new'));
    });
    await api.login('19900000001', '123456');
    expect(store.token, 'refresh-new');
    expect(session?.access, 'access-new');
  });

  test(
    'concurrent expired requests share a refresh and persist its successor',
    () async {
      session = Session.from(sessionData('old'));
      store.token = 'refresh-old';
      var rotations = 0;
      final secondRequest = Completer<void>();
      var oldRequests = 0;
      final api = client((request) async {
        if (request.path.endsWith('/auth/refresh')) {
          rotations++;
          await secondRequest.future;
          return success(request, sessionData('next'));
        }
        if (request.headers['Authorization'] == 'Bearer access-old') {
          if (++oldRequests == 2) secondRequest.complete();
          throw rejected(request, 401);
        }
        expect(request.headers['Authorization'], 'Bearer access-next');
        return success(request, {'id': '42'});
      });

      await Future.wait([api.get('/account/me'), api.get('/account/me')]);
      expect(rotations, 1);
      expect(store.token, 'refresh-next');
    },
  );

  test(
    'logout clears local credentials even when the server is unavailable',
    () async {
      session = Session.from(sessionData('old'));
      store.token = 'refresh-old';
      final api = client((request) async {
        expect(request.path, '/api/v1/auth/logout');
        expect(request.headers['Authorization'], 'Bearer access-old');
        expect(store.token, isNull);
        expect(session, isNull);
        throw rejected(request, 503);
      });
      await expectLater(api.logout(), throwsA(isA<ApiException>()));
      expect(store.token, isNull);
      expect(session, isNull);
    },
  );

  test(
    'logout with expired access revokes the rotated session without saving it',
    () async {
      session = Session.from(sessionData('old'));
      store.token = 'refresh-old';
      final calls = <String>[];
      final api = client((request) async {
        final authorization = request.headers['Authorization'];
        calls.add(request.path);
        expect(store.token, isNull);
        if (request.path.endsWith('/auth/refresh')) {
          expect(request.data, {'refresh_token': 'refresh-old'});
          return success(request, sessionData('next'));
        }
        if (authorization == 'Bearer access-old') throw rejected(request, 401);
        expect(authorization, 'Bearer access-next');
        return success(request, {'logged_out': true});
      });

      await api.logout();
      expect(calls, [
        '/api/v1/auth/logout',
        '/api/v1/auth/refresh',
        '/api/v1/auth/logout',
      ]);
      expect(store.token, isNull);
      expect(session, isNull);
    },
  );

  test('in-flight refresh cannot restore a signed-out session', () async {
    session = Session.from(sessionData('old'));
    store.token = 'refresh-old';
    final refreshing = Completer<void>();
    final rotated = Completer<void>();
    final api = client((request) async {
      if (request.path.endsWith('/auth/refresh')) {
        refreshing.complete();
        await rotated.future;
        return success(request, sessionData('next'));
      }
      if (request.path.endsWith('/auth/logout')) {
        expect(request.headers['Authorization'], 'Bearer access-next');
        expect(store.token, isNull);
        return success(request, {'logged_out': true});
      }
      if (request.headers['Authorization'] == 'Bearer access-old') {
        throw rejected(request, 401);
      }
      return success(request, {});
    });

    final request = api.get('/account/me');
    await refreshing.future;
    final logout = api.logout();
    final denied = expectLater(request, throwsA(isA<ApiException>()));
    rotated.complete();
    await Future.wait([denied, logout]);
    expect(store.token, isNull);
    expect(session, isNull);
  });
}
