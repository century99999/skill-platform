import 'dart:math';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'refresh_token_store.dart';
import 'risk.dart';

typedef Record = Map<String, dynamic>;

Record object(Object? value) => value is Map<String, dynamic> ? value : {};
List<Record> records(Object? value) =>
    value is List ? value.whereType<Map<String, dynamic>>().toList() : [];
String str(Record row, String key) => row[key]?.toString() ?? '';
String money(Object? cents) {
  final value = BigInt.tryParse(cents?.toString() ?? '');
  if (value == null) return '—';
  final abs = value.abs();
  final hundred = BigInt.from(100);
  return '${value.isNegative ? '−' : ''}¥${abs ~/ hundred}.${(abs % hundred).toString().padLeft(2, '0')}';
}

const demoMode = kDebugMode && bool.fromEnvironment('MOCK_MODE');
String get apiOrigin {
  const configured = String.fromEnvironment('API_ORIGIN');
  if (configured.isNotEmpty) {
    final uri = Uri.tryParse(configured);
    if (uri == null ||
        uri.host.isEmpty ||
        (uri.scheme != 'https' && (!kDebugMode || uri.scheme != 'http'))) {
      throw StateError('API_ORIGIN 必须为有效的 API 地址，发布版本使用 HTTPS');
    }
    return configured;
  }
  if (!kDebugMode) throw StateError('请配置 API_ORIGIN');
  return defaultTargetPlatform == TargetPlatform.android && !kIsWeb
      ? 'http://10.0.2.2:3000'
      : 'http://127.0.0.1:3000';
}

class ApiException implements Exception {
  const ApiException(this.message, [this.status, this.code]);
  final String message;
  final int? status;
  final int? code;
  @override
  String toString() => message;
}

final sessionProvider = NotifierProvider<SessionNotifier, Session?>(
  SessionNotifier.new,
);
final refreshTokenStoreProvider = Provider<RefreshTokenStore>(
  (_) => const SecureRefreshTokenStore(),
);
final sessionStartupProvider = FutureProvider<void>(
  (ref) => ref.read(apiProvider).restore(),
  retry: (_, _) => null,
);
typedef CitySelection = ({String code, String name});
final citySelectionProvider = NotifierProvider<CityNotifier, CitySelection>(
  CityNotifier.new,
);
final cityProvider = Provider<String>(
  (ref) => ref.watch(citySelectionProvider).code,
);
final apiProvider = Provider<SkillApi>((ref) {
  final api = SkillApi(
    credentials: () => ref.read(sessionProvider),
    change: ref.read(sessionProvider.notifier).set,
    tokens: ref.watch(refreshTokenStoreProvider),
    ticket: () => challenge(ref.read(navigatorProvider)),
  );
  ref.onDispose(api.close);
  return api;
});

class CityNotifier extends Notifier<CitySelection> {
  @override
  CitySelection build() => (code: '', name: '全国');
  void choose(String code, [String name = '全国']) {
    state = (code: code, name: name);
  }
}

class Session {
  const Session(this.id, this.access, this.refresh);
  factory Session.from(Record data) {
    final id = data['user_id'];
    final access = data['access_token'];
    final refresh = data['refresh_token'];
    if (id is! String ||
        id.isEmpty ||
        access is! String ||
        access.isEmpty ||
        refresh is! String ||
        refresh.isEmpty) {
      throw const ApiException('会话响应不完整，请重新登录');
    }
    return Session(id, access, refresh);
  }
  final String id;
  final String access;
  final String refresh;
}

class SessionNotifier extends Notifier<Session?> {
  @override
  Session? build() => null;
  void set(Session? session) => state = session;
}

class SkillApi {
  SkillApi({
    required this.credentials,
    required this.change,
    required this.tokens,
    Dio? dio,
    this.ticket = challenge,
  }) : _dio =
           dio ??
           Dio(
             BaseOptions(
               baseUrl: apiOrigin,
               connectTimeout: const Duration(seconds: 8),
               receiveTimeout: const Duration(seconds: 15),
             ),
           );
  final Dio _dio;
  final Future<String> Function() ticket;
  final Session? Function() credentials;
  final void Function(Session?) change;
  final RefreshTokenStore tokens;
  final _refresh = <String, Future<Session?>>{};
  Future<void>? _restoring;
  Future<void> _changes = Future.value();
  Session? _unsaved;
  int _generation = 0;
  Future<void> _serialize(Future<void> Function() work) {
    final result = _changes.then((_) => work());
    _changes = result.catchError((Object _) {});
    return result;
  }

  int _beginLogin() {
    if (_logout != null) throw const ApiException('正在退出，请稍后重试');
    _unsaved = null;
    return ++_generation;
  }

  Future<void>? _logout;
  final _random = Random.secure();

  void close() => _dio.close(force: true);
  String key() => List.generate(
    24,
    (_) => _random.nextInt(256).toRadixString(16).padLeft(2, '0'),
  ).join();

  Future<void> restore() =>
      _restoring ??= _restore().whenComplete(() => _restoring = null);
  Future<void> _restore() async {
    if (credentials() != null || _logout != null) return;
    final generation = _generation;
    final unsaved = _unsaved;
    if (unsaved != null) {
      await _save(unsaved, generation);
      return;
    }
    final token = await tokens.read();
    if (token == null || generation != _generation) return;
    try {
      final next = await _refreshSession(token);
      if (generation == _generation) {
        await _save(next, generation, recoverable: true);
      }
    } on ApiException catch (error) {
      if (generation != _generation) return;
      if (error.status != 401 && error.code != 40101) rethrow;
      await _clear(generation);
    }
  }

  Future<Session> login(String phone, String code) async {
    final generation = _beginLogin();
    final session = Session.from(
      object(
        await call(
          'POST',
          '/auth/login/sms',
          data: {'phone': phone, 'code': code},
          authenticated: false,
        ),
      ),
    );
    await _save(session, generation);
    return session;
  }

  Future<String?> socialLogin(String provider, Record data) async {
    final generation = _beginLogin();
    final result = object(
      await call(
        'POST',
        '/auth/login/$provider',
        data: data,
        authenticated: false,
      ),
    );
    if (generation != _generation) throw const ApiException('登录已取消');
    if (result['need_bind_phone'] == true) {
      final token = str(result, 'bind_token');
      if (token.isEmpty) throw const ApiException('绑定请求已失效');
      return token;
    }
    await _save(Session.from(result), generation);
    return null;
  }

  Future<void> logout() => _logout ??= _signOut().whenComplete(() {
    _logout = null;
  });

  Future<void> _signOut() async {
    final pending = _refresh[credentials()?.refresh];
    if (pending != null) {
      try {
        await pending;
      } catch (_) {
        // A failed renewal must not block local sign-out.
      }
    }
    final session = credentials();
    try {
      await _clear(++_generation);
    } finally {
      if (session != null) await _revoke(session);
    }
  }

  Future<void> _revoke(Session session) async {
    Future<void> send(Session valid) async {
      await _send('POST', '/auth/logout', valid, null, {}, null, false);
    }

    try {
      await send(session);
    } on ApiException catch (error) {
      if (error.status != 401) rethrow;
      // If the access token expired, revoke the successor of the saved session.
      try {
        await send(await _refreshSession(session.refresh));
      } on ApiException catch (error) {
        if (error.status != 401) rethrow;
      }
    }
  }

  Future<void> _save(
    Session session,
    int generation, {
    bool recoverable = false,
  }) => _serialize(() async {
    if (generation != _generation) throw const ApiException('登录已取消');
    if (recoverable) _unsaved = session;
    try {
      await tokens.write(session.refresh);
    } catch (_) {
      throw const ApiException('无法保存登录状态，请解锁设备后重试');
    }
    if (generation != _generation) throw const ApiException('登录已取消');
    _unsaved = null;
    change(session);
  });

  Future<void> _clear(int generation) => _serialize(() async {
    if (generation != _generation) return;
    _unsaved = null;
    try {
      await tokens.clear();
    } finally {
      if (generation == _generation) change(null);
    }
  });

  Future<Session> _refreshSession(String token) async => Session.from(
    object(
      await _send(
        'POST',
        '/auth/refresh',
        null,
        null,
        {'refresh_token': token},
        null,
        false,
      ),
    ),
  );

  Future<Record> get(String path, {Record? query}) async =>
      object(await call('GET', path, query: query));
  Future<Record> post(
    String path, [
    Record data = const {},
    String? idempotency,
  ]) async =>
      object(await call('POST', path, data: data, idempotency: idempotency));
  Future<Record> put(String path, Record data) async =>
      object(await call('PUT', path, data: data));
  Future<void> delete(String path) async => call('DELETE', path);

  Future<dynamic> call(
    String method,
    String path, {
    Record? query,
    Record? data,
    String? idempotency,
    bool authenticated = true,
    bool development = false,
  }) async {
    if (development && !demoMode) throw const ApiException('模拟服务仅在开发模式可用');
    final session = authenticated ? credentials() : null;
    if (authenticated && session == null) throw const ApiException('请登录', 401);
    final guarded = protectedRequest(method, path);
    var current = session;
    var refreshed = false;
    var challenged = false;
    while (true) {
      final proof = guarded ? await ticket() : null;
      if (current != null &&
          (credentials()?.id != current.id || _logout != null)) {
        throw const ApiException('登录状态已改变', 401);
      }
      try {
        return await _send(
          method,
          path,
          current,
          query,
          data,
          idempotency,
          development,
          proof,
        );
      } on ApiException catch (error) {
        if (guarded && error.code == 40303 && !challenged) {
          challenged = true;
          continue;
        }
        if (current == null || error.status != 401 || refreshed) rethrow;
        refreshed = true;
        current = await _renew(current);
        if (current == null || _logout != null) rethrow;
      }
    }
  }

  Future<Session?> _renew(Session previous) async {
    final current = credentials();
    if (_logout != null || current == null || current.id != previous.id) {
      return null;
    }
    if (current.access != previous.access) return current;
    final generation = _generation;
    final pending = _refresh[previous.refresh];
    if (pending != null) return pending;
    final renewal = () async {
      try {
        final next = _unsaved ?? await _refreshSession(previous.refresh);
        if (next.id != previous.id || generation != _generation) return null;
        if (credentials()?.access != previous.access) return null;
        await _save(next, generation, recoverable: true);
        return next;
      } on ApiException catch (error) {
        if (error.status != 401) rethrow;
        if (credentials()?.access == previous.access) await _clear(generation);
        return null;
      }
    }();
    _refresh[previous.refresh] = renewal;
    try {
      return await renewal;
    } finally {
      _refresh.remove(previous.refresh);
    }
  }

  Future<dynamic> _send(
    String method,
    String path,
    Session? session,
    Record? query,
    Record? data,
    String? id,
    bool development, [
    String? proof,
  ]) async {
    try {
      final response = await _dio.request<dynamic>(
        development ? path : '/api/v1$path',
        queryParameters: query,
        data: data,
        options: Options(
          method: method,
          headers: {
            if (session != null) 'Authorization': 'Bearer ${session.access}',
            'X-Mobile-Mode': demoMode ? 'mock-debug' : 'normal',
            'Idempotency-Key': ?id,
            'X-Device-Risk-Token': ?proof,
          },
        ),
      );
      final body = object(response.data);
      if (body['code'] != 0) {
        throw ApiException(
          str(body, 'message'),
          null,
          int.tryParse('${body['code']}'),
        );
      }
      return body['data'];
    } on DioException catch (error) {
      final body = object(error.response?.data);
      final message = str(body, 'message');
      throw ApiException(
        message.isEmpty ? '请求失败，请检查网络后重试' : message,
        error.response?.statusCode,
        int.tryParse('${body['code']}'),
      );
    }
  }
}
