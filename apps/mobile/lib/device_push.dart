import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:jpush_flutter/jpush_flutter.dart';
import 'package:jpush_flutter/jpush_interface.dart';

import 'api.dart';
import 'compliance.dart';
import 'refresh_token_store.dart';

final devicePushProvider = Provider<DevicePush>((ref) {
  final push = DevicePush();
  ref.listen(sessionProvider.select((session) => session?.id), (
    previous,
    next,
  ) {
    if (ref.read(privacyConsentProvider).value != true) return;
    if (previous != null && previous != next) {
      unawaited(push.disable().catchError((Object _) {}));
    }
  });
  ref.listen(sessionStartupProvider, (_, next) {
    if (ref.read(privacyConsentProvider).value != true) return;
    if (!next.isLoading && ref.read(sessionProvider) == null) {
      unawaited(push.disable().catchError((Object _) {}));
    }
  });
  return push;
});

class DevicePush {
  static const _store = SecureRefreshTokenStore(
    key: 'push.device_registration',
  );
  static const _android = MethodChannel('skill_platform/notifications');
  static const _deadline = Duration(seconds: 8);
  JPushFlutterInterface? _plugin;
  bool _configured = false;
  Future<void> _pending = Future.value();

  bool get supported =>
      !kIsWeb &&
      (defaultTargetPlatform == TargetPlatform.iOS ||
          defaultTargetPlatform == TargetPlatform.android);

  Future<void> _serialize(Future<void> Function() operation) {
    final result = _pending.then((_) => operation());
    _pending = result.then((_) {}, onError: (Object _, StackTrace _) {});
    return result;
  }

  Future<void> enable(SkillApi api, String userId) => _serialize(() async {
    if (!supported) throw const ApiException('当前设备不支持推送');
    final registration = await api.get('/me/push');
    final appKey = str(registration, 'app_key');
    final alias = str(registration, 'alias');
    if (appKey.isEmpty || alias.isEmpty || api.credentials()?.id != userId) {
      throw const ApiException('当前无法启用消息推送');
    }
    // Keep enough device state to remove the registration after a cold restart.
    await _store.write(
      jsonEncode({
        'app_key': appKey,
        'apns_production': registration['apns_production'] == true,
      }),
    );
    final plugin = _setup(registration);
    if (defaultTargetPlatform == TargetPlatform.iOS) {
      plugin.applyPushAuthority();
    } else {
      await _android.invokeMethod<void>('request');
    }
    final rid = await plugin.getRegistrationID().timeout(_deadline);
    if (rid.isEmpty) throw const ApiException('设备注册尚未完成，请稍后重试');
    if (api.credentials()?.id != userId) {
      throw const ApiException('登录状态已变化，请重新授权');
    }
    await plugin.resumePush().timeout(_deadline);
    final result = await plugin.setAlias(alias).timeout(_deadline);
    if (result['errorCode'] != null && result['errorCode'] != 0) {
      throw const ApiException('设备绑定失败，请稍后重试');
    }
  });

  Future<void> disable() => _serialize(() async {
    if (!supported) return;
    final saved = await _store.read();
    if (saved == null) return;
    final plugin = _setup(object(jsonDecode(saved)));
    try {
      await plugin.deleteAlias().timeout(_deadline);
    } finally {
      await plugin.stopPush().timeout(_deadline);
    }
    await _store.clear();
  });

  JPushFlutterInterface _setup(Record registration) {
    final plugin = _plugin ??= JPush.newJPush();
    if (!_configured) {
      plugin.setCollectControl(
        imsi: false,
        mac: false,
        wifi: false,
        bssid: false,
        ssid: false,
        imei: false,
        cell: false,
        gps: false,
      );
      plugin.setup(
        appKey: str(registration, 'app_key'),
        production: registration['apns_production'] == true,
        channel: 'skill-platform',
        debug: false,
      );
      _configured = true;
    }
    return plugin;
  }
}
