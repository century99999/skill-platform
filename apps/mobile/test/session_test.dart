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

  test(
    'temporary failure keeps token; concurrent restore retries rotate once',
    () async {
      store.token = 'refresh-old';
      var count = 0;
      final api = client((r) async {
        if (++count == 1) throw rejected(r, 503);
        return success(r, sessionData('new'));
      });
      await expectLater(api.restore(), throwsA(isA<ApiException>()));
      expect(store.token, 'refresh-old');
      await Future.wait([api.restore(), api.restore()]);
      expect(count, 2);
      expect(store.token, 'refresh-new');
    },
  );
  test('secure storage locked before read or after rotation can retry without reusing a revoked token', () async {
    final locked = LockedStore();
    store = locked;
    var calls = 0;
    final api = client((r) async {
      calls++;
      return success(r, sessionData('saved'));
    });
    await expectLater(api.restore(), throwsStateError);
    expect(calls, 0);
    expect(store.token, 'refresh-old');
    locked.canRead = true;
    await expectLater(api.restore(), throwsA(isA<ApiException>()));
    expect(session, isNull);
    locked.canWrite = true;
    await api.restore();
    expect(calls, 1);
    expect(store.token, 'refresh-saved');
    expect(session?.id, '42');
  });
  for (final expired in [true, false]) {
    test(
      'stale startup result (expired=$expired) cannot overwrite a new login',
      () async {
        store.token = 'refresh-old';
        final entered = Completer<void>(), release = Completer<void>();
        final api = client((r) async {
          if (r.path.endsWith('/refresh')) {
            entered.complete();
            await release.future;
            if (expired) throw rejected(r, 401);
            return success(r, sessionData('stale'));
          }
          return success(r, {...sessionData('other'), 'user_id': '43'});
        });
        final old = api.restore();
        await entered.future;
        await api.login('19900000002', '123456');
        release.complete();
        await old;
        expect(session?.id, '43');
        expect(store.token, 'refresh-other');
      },
    );
  }
}

class LockedStore extends MemoryRefreshTokenStore {
  LockedStore() : super('refresh-old');
  bool canRead = false, canWrite = false;
  @override
  Future<String?> read() async {
    if (!canRead) throw StateError('locked');
    return super.read();
  }

  @override
  Future<void> write(String token) async {
    if (!canWrite) throw StateError('locked');
    await super.write(token);
  }
}
