import 'dart:math';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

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
String get _baseUrl {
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
  const ApiException(this.message, [this.status]);
  final String message;
  final int? status;
  @override
  String toString() => message;
}

final sessionProvider = NotifierProvider<SessionNotifier, Session?>(
  SessionNotifier.new,
);
final cityProvider = NotifierProvider<CityNotifier, String>(CityNotifier.new);
final apiProvider = Provider<SkillApi>((ref) {
  final api = SkillApi(
    credentials: () => ref.read(sessionProvider),
    change: ref.read(sessionProvider.notifier).set,
  );
  ref.onDispose(api.close);
  return api;
});

class CityNotifier extends Notifier<String> {
  @override
  String build() => '';
  void choose(String value) => state = value;
}

class Session {
  const Session(this.id, this.access, this.refresh);
  factory Session.from(Record data) => Session(
    str(data, 'user_id'),
    str(data, 'access_token'),
    str(data, 'refresh_token'),
  );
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
  SkillApi({required this.credentials, required this.change})
    : _dio = Dio(
        BaseOptions(
          baseUrl: _baseUrl,
          connectTimeout: const Duration(seconds: 8),
          receiveTimeout: const Duration(seconds: 15),
        ),
      );
  final Dio _dio;
  final Session? Function() credentials;
  final void Function(Session?) change;
  Future<Session?>? _refresh;
  final _random = Random.secure();

  void close() => _dio.close(force: true);
  String key() => List.generate(
    24,
    (_) => _random.nextInt(256).toRadixString(16).padLeft(2, '0'),
  ).join();

  Future<Session> login(String phone, String code) async {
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
    change(session);
    return session;
  }

  Future<void> logout() async {
    await call('POST', '/auth/logout', data: {});
    change(null);
  }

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
    try {
      return await _send(
        method,
        path,
        session,
        query,
        data,
        idempotency,
        development,
      );
    } on ApiException catch (error) {
      if (session == null || error.status != 401) rethrow;
      final updated = await _renew(session);
      if (updated == null) rethrow;
      return _send(
        method,
        path,
        updated,
        query,
        data,
        idempotency,
        development,
      );
    }
  }

  Future<Session?> _renew(Session previous) async {
    final current = credentials();
    if (current == null || current.id != previous.id) return null;
    if (current.access != previous.access) return current;
    final pending = _refresh;
    if (pending != null) return pending;
    final renewal = () async {
      try {
        final result = object(
          await _send(
            'POST',
            '/auth/refresh',
            null,
            null,
            {'refresh_token': previous.refresh},
            null,
            false,
          ),
        );
        if (credentials()?.access != previous.access) return null;
        final next = Session.from(result);
        change(next);
        return next;
      } on ApiException catch (error) {
        if (error.status != 401) rethrow;
        if (credentials()?.access == previous.access) change(null);
        return null;
      }
    }();
    _refresh = renewal;
    try {
      return await renewal;
    } finally {
      _refresh = null;
    }
  }

  Future<dynamic> _send(
    String method,
    String path,
    Session? session,
    Record? query,
    Record? data,
    String? id,
    bool development,
  ) async {
    try {
      final response = await _dio.request<dynamic>(
        development ? path : '/api/v1$path',
        queryParameters: query,
        data: data,
        options: Options(
          method: method,
          headers: {
            if (session != null) 'Authorization': 'Bearer ${session.access}',
            'Idempotency-Key': ?id,
          },
        ),
      );
      final body = object(response.data);
      if (body['code'] != 0) throw ApiException(str(body, 'message'));
      return body['data'];
    } on DioException catch (error) {
      final body = object(error.response?.data);
      final message = str(body, 'message');
      throw ApiException(
        message.isEmpty ? '请求失败，请检查网络后重试' : message,
        error.response?.statusCode,
      );
    }
  }
}
