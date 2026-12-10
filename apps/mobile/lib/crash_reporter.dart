import 'dart:async';
import 'dart:convert';
import 'dart:ui';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

const sentryDsn = String.fromEnvironment('SENTRY_DSN');
const appRelease = String.fromEnvironment(
  'APP_RELEASE',
  defaultValue: 'skill-platform@0.1.0+1',
);

final crashReporterProvider = Provider<CrashReporter>((ref) {
  final reporter = CrashReporter(dsn: sentryDsn);
  ref.onDispose(reporter.dispose);
  return reporter;
});

class ParsedSentryDsn {
  const ParsedSentryDsn({
    required this.envelopeUri,
    required this.publicKey,
    required this.raw,
  });

  final Uri envelopeUri;
  final String publicKey;
  final String raw;

  static ParsedSentryDsn? parse(String value) {
    final trimmed = value.trim();
    if (trimmed.isEmpty) return null;
    final uri = Uri.tryParse(trimmed);
    if (uri == null ||
        (uri.scheme != 'https' && (!kDebugMode || uri.scheme != 'http')) ||
        uri.host.isEmpty ||
        uri.userInfo.isEmpty) {
      return null;
    }
    final publicKey = uri.userInfo.split(':').first;
    final segments = uri.pathSegments.where((s) => s.isNotEmpty).toList();
    if (publicKey.isEmpty || segments.isEmpty) return null;
    final projectId = segments.last;
    final prefix = segments.length > 1
        ? '/${segments.sublist(0, segments.length - 1).join('/')}'
        : '';
    final envelopeUri = Uri(
      scheme: uri.scheme,
      host: uri.host,
      port: uri.hasPort ? uri.port : null,
      path: '$prefix/api/$projectId/envelope/',
    );
    return ParsedSentryDsn(
      envelopeUri: envelopeUri,
      publicKey: publicKey,
      raw: trimmed,
    );
  }
}

String scrubCrashText(String input) {
  return input
      .replaceAll(
        RegExp(r'Bearer\s+[A-Za-z0-9._~+/=-]+', caseSensitive: false),
        'Bearer [REDACTED]',
      )
      .replaceAll(
        RegExp(
          r'(?:refresh_token|access_token|token|password|secret)["\x27:= ]+[^\s,}"\x27]+',
          caseSensitive: false,
        ),
        '[REDACTED_CREDENTIAL]',
      )
      .replaceAll(RegExp(r'(?<!\d)1[3-9]\d{9}(?!\d)'), '[REDACTED_PHONE]')
      .replaceAll(
        RegExp(r'(?<!\d)[1-9]\d{16}[0-9Xx](?!\d)'),
        '[REDACTED_ID_CARD]',
      );
}

class CrashReporter {
  CrashReporter({required String dsn, Dio? dio})
    : _dsn = ParsedSentryDsn.parse(dsn),
      _dio =
          dio ??
          Dio(
            BaseOptions(
              connectTimeout: const Duration(seconds: 5),
              receiveTimeout: const Duration(seconds: 5),
            ),
          );

  final ParsedSentryDsn? _dsn;
  final Dio _dio;
  bool _enabled = false;
  bool _hooksInstalled = false;
  FlutterExceptionHandler? _previousFlutterHandler;
  ErrorCallback? _previousPlatformHandler;

  bool get configured => _dsn != null;
  bool get enabled => _enabled;

  void enableAfterConsent() {
    if (_enabled) return;
    _enabled = true;
    if (_dsn == null || _hooksInstalled) return;
    _hooksInstalled = true;
    _previousFlutterHandler = FlutterError.onError;
    FlutterError.onError = (details) {
      unawaited(
        capture(
          details.exception,
          details.stack ?? StackTrace.current,
          source: 'flutter',
        ),
      );
      _previousFlutterHandler?.call(details);
    };
    _previousPlatformHandler = PlatformDispatcher.instance.onError;
    PlatformDispatcher.instance.onError = (error, stack) {
      unawaited(capture(error, stack, source: 'platform'));
      return _previousPlatformHandler?.call(error, stack) ?? false;
    };
  }

  String buildEnvelope(
    Object error,
    StackTrace stack, {
    required String source,
    DateTime? timestamp,
  }) {
    final now = (timestamp ?? DateTime.now()).toUtc();
    final eventId = now.microsecondsSinceEpoch.toRadixString(16).padLeft(32, '0');
    final header = jsonEncode({
      'event_id': eventId.substring(eventId.length - 32),
      'sent_at': now.toIso8601String(),
      if (_dsn != null) 'dsn': _dsn.raw,
    });
    final itemHeader = jsonEncode({'type': 'event'});
    final payload = jsonEncode({
      'event_id': eventId.substring(eventId.length - 32),
      'timestamp': now.millisecondsSinceEpoch / 1000,
      'level': 'error',
      'platform': 'other',
      'release': appRelease,
      'environment': kReleaseMode ? 'production' : 'development',
      'tags': {'source': source, 'os': defaultTargetPlatform.name},
      'message': scrubCrashText(error.toString()),
      'extra': {'stack': scrubCrashText(stack.toString())},
    });
    return '$header\n$itemHeader\n$payload\n';
  }

  Future<bool> capture(
    Object error,
    StackTrace stack, {
    String source = 'app',
  }) async {
    if (!_enabled || _dsn == null) return false;
    try {
      final envelope = buildEnvelope(error, stack, source: source);
      await _dio.post<void>(
        _dsn.envelopeUri.toString(),
        data: envelope,
        options: Options(
          headers: {
            'Content-Type': 'application/x-sentry-envelope',
            'X-Sentry-Auth':
                'Sentry sentry_version=7, sentry_client=skill-platform-mobile/0.1, sentry_key=${_dsn.publicKey}',
          },
        ),
      );
      return true;
    } catch (_) {
      return false;
    }
  }

  void dispose() {
    if (_hooksInstalled) {
      FlutterError.onError = _previousFlutterHandler;
      PlatformDispatcher.instance.onError = _previousPlatformHandler;
      _hooksInstalled = false;
    }
    _dio.close(force: true);
  }
}
