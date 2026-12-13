import 'dart:async';
import 'dart:convert';

import 'package:material_ui/material_ui.dart';
import 'package:webview_flutter/webview_flutter.dart';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'compliance.dart';
import 'api.dart';

final navigatorProvider = Provider((ref) {
  ref.watch(privacyConsentProvider);
  ref.watch(sessionProvider.select((s) => s?.id));
  return GlobalKey<NavigatorState>();
});

bool protectedRequest(String method, String path) =>
    (method == 'PUT' && path == '/account/phone') ||
    (method == 'POST' &&
        (const {
              '/auth/sms-code',
              '/auth/login/sms',
              '/auth/login/password',
              '/auth/login/apple',
              '/auth/login/wechat',
              '/account/password/reset',
              '/account/deletion',
              '/orders',
              '/demands',
              '/me/withdrawals',
            }.contains(path) ||
            RegExp(r'^/users/\d+/contact/unlock$').hasMatch(path)));

String? captchaToken(Object? response) {
  final data = object(response);
  final ticket = str(data, 'ticket');
  final rand = str(data, 'randstr');
  if (data['ret'] != 0 ||
      ticket.startsWith('trerror') ||
      !RegExp(r'^[A-Za-z0-9_-]{10,1024}$').hasMatch(ticket) ||
      !RegExp(r'^[A-Za-z0-9_-]{1,128}$').hasMatch(rand)) {
    return null;
  }
  return '$ticket.$rand';
}

Future<String> challenge([GlobalKey<NavigatorState>? navigator]) async {
  if (demoMode) return 'mock-safe';
  const id = String.fromEnvironment('TENCENT_CAPTCHA_APP_ID');
  final ctx = navigator?.currentState?.overlay?.context;
  if (ctx == null || !RegExp(r'^\d+$').hasMatch(id)) {
    throw const ApiException('安全验证尚未配置');
  }
  final result = await showDialog<String>(
    context: ctx,
    barrierDismissible: false,
    builder: (_) => const _Captcha(id),
  );
  if (result == null) throw const ApiException('已取消安全验证');
  if (result.isEmpty) throw const ApiException('安全验证失败，请重试');
  return result;
}

class _Captcha extends StatefulWidget {
  const _Captcha(this.id);
  final String id;
  @override
  State<_Captcha> createState() => _CaptchaState();
}

class _CaptchaState extends State<_Captcha> {
  late final WebViewController controller;
  Timer? timer;
  bool finished = false;
  void finish(String? token) {
    if (!mounted || finished || ModalRoute.of(context)?.isCurrent != true) {
      return;
    }
    finished = true;
    Navigator.pop(context, token);
  }

  @override
  void initState() {
    super.initState();
    controller = WebViewController();
    timer = Timer(const Duration(minutes: 3), () => finish(''));
    unawaited(load());
  }

  Future<void> load() async {
    try {
      await controller.setJavaScriptMode(JavaScriptMode.unrestricted);
      await controller.addJavaScriptChannel(
        'Risk',
        onMessageReceived: (m) {
          try {
            final data = object(jsonDecode(m.message));
            finish(data['ret'] == 2 ? null : captchaToken(data) ?? '');
          } catch (_) {
            finish('');
          }
        },
      );
      await controller.loadHtmlString(
        '''<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
 <script>function done(r){Risk.postMessage(JSON.stringify(r))}</script>
 <script src="https://turing.captcha.qcloud.com/TCaptcha.js" onerror="done({ret:-1})"></script>
 <script>try{new TencentCaptcha("APPID",done,{}).show()}catch(e){done({ret:-1})}</script>'''
            .replaceFirst('APPID', widget.id),
        baseUrl: const String.fromEnvironment('API_ORIGIN'),
      );
    } catch (_) {
      finish('');
    }
  }

  @override
  void dispose() {
    timer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Dialog.fullscreen(
    child: Scaffold(
      appBar: AppBar(
        title: const Text('安全验证'),
        leading: CloseButton(onPressed: () => finish(null)),
      ),
      body: SafeArea(child: WebViewWidget(controller: controller)),
    ),
  );
}
