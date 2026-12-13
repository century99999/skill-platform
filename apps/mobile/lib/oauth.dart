import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:fluwx/fluwx.dart';
import 'package:sign_in_with_apple/sign_in_with_apple.dart';

import 'api.dart';
import 'widgets.dart';

final wechat = Fluwx();
const wxId = String.fromEnvironment('WECHAT_LOGIN_APP_ID');
const wxLink = String.fromEnvironment('WECHAT_UNIVERSAL_LINK');
bool get ios => defaultTargetPlatform == TargetPlatform.iOS;
Future<bool> registerWechat() async {
  if (wxId.isEmpty ||
      (ios && (!wxLink.startsWith('https://') || !wxLink.endsWith('/')))) {
    return false;
  }
  return await wechat.registerApi(
        appId: wxId,
        universalLink: ios ? wxLink : null,
      ) &&
      await wechat.isWeChatInstalled;
}

typedef Authorize = Future<String?> Function(String provider, String state);
Future<String?> nativeAuthorization(String provider, String state) async {
  if (provider == 'apple') {
    try {
      final result = await SignInWithApple.getAppleIDCredential(
        scopes: [],
        nonce: state,
      );
      if (result.identityToken == null) {
        throw const ApiException('未取得 Apple 登录凭证');
      }
      return result.identityToken;
    } on SignInWithAppleAuthorizationException catch (e) {
      if (e.code == AuthorizationErrorCode.canceled) return null;
      throw const ApiException('Apple 登录失败');
    }
  }
  final done = Completer<String?>();
  final sub = wechat.addSubscriber((reply) {
    if (reply is! WeChatAuthResponse || done.isCompleted) return;
    if (reply.errCode == -2) {
      done.complete(null);
      return;
    }
    if (reply.errCode != 0 ||
        reply.state != state ||
        (reply.code ?? '').isEmpty) {
      done.completeError(const ApiException('微信授权失败'));
      return;
    }
    done.complete(reply.code);
  });
  try {
    if (!await wechat.authBy(
      which: NormalAuth(scope: 'snsapi_userinfo', state: state),
    )) {
      throw const ApiException('无法打开微信');
    }
    return await done.future.timeout(
      const Duration(minutes: 3),
      onTimeout: () => null,
    );
  } finally {
    sub.cancel();
  }
}

class SocialLogin extends ConsumerStatefulWidget {
  const SocialLogin({super.key, this.authorize, this.simulated = demoMode});
  final Authorize? authorize;
  final bool simulated;
  @override
  ConsumerState<SocialLogin> createState() => _SocialLoginState();
}

class _SocialLoginState extends ConsumerState<SocialLogin> {
  bool installed = false, busy = false;
  @override
  void initState() {
    super.initState();
    installed = kDebugMode && widget.simulated;
    if (!installed && const bool.fromEnvironment('WECHAT_LOGIN_ENABLED')) {
      unawaited(check());
    }
  }

  Future<void> check() async {
    try {
      final ok = await registerWechat();
      if (mounted) setState(() => installed = ok);
    } catch (_) {
      /* No registered app. */
    }
  }

  Future<String?> mock(String provider, String state) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(provider == 'apple' ? 'Apple 授权' : '微信授权'),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('取消'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('同意授权'),
          ),
        ],
      ),
    );
    return ok == true ? 'mock-mobile-$provider' : null;
  }

  Future<void> login(String provider) async {
    if (busy) return;
    busy = true;
    try {
      final api = ref.read(apiProvider);
      final apple = provider == 'apple';
      final path = '/auth/login/$provider';
      final state = apple
          ? str(
              object(
                await api.call('POST', '$path/nonce', authenticated: false),
              ),
              'nonce',
            )
          : api.key();
      if (!mounted) return;
      if (state.isEmpty) throw const ApiException('登录请求已失效');
      final authorize =
          widget.authorize ??
          (kDebugMode && widget.simulated ? mock : nativeAuthorization);
      final proof = await authorize(provider, state);
      if (!mounted || proof == null) return;
      final result = await api.socialLogin(
        provider,
        apple ? {'identity_token': proof, 'nonce': state} : {'code': proof},
      );
      if (!mounted || result == null) return;
      openPage(context, _Binding(provider, result));
    } on ApiException {
      rethrow;
    } catch (_) {
      throw const ApiException('授权失败，请重试');
    } finally {
      busy = false;
    }
  }

  @override
  Widget build(BuildContext context) {
    final apple =
        (kDebugMode && widget.simulated) ||
        (ios &&
            (installed ||
                const bool.fromEnvironment('APPLE_LOGIN_ENABLED') ||
                const bool.fromEnvironment('WECHAT_LOGIN_ENABLED')));
    if (!apple && !installed) return const SizedBox.shrink();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const Divider(height: 26),
        if (apple)
          SubmitButton('通过 Apple 登录', () => login('apple'), outlined: true),
        if (installed) ...[
          const SizedBox(height: 8),
          SubmitButton('微信登录', () => login('wechat'), outlined: true),
        ],
      ],
    );
  }
}

class _Binding extends ConsumerStatefulWidget {
  const _Binding(this.provider, this.token);
  final String provider, token;
  @override
  ConsumerState<_Binding> createState() => _BindingState();
}

class _BindingState extends ConsumerState<_Binding> {
  String phone = '', code = '';
  String number() {
    if (!RegExp(r'^1[3-9]\d{9}$').hasMatch(phone)) {
      throw const ApiException('请输入正确的手机号');
    }
    return phone;
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('绑定手机号')),
    body: ListView(
      padding: const EdgeInsets.all(20),
      children: [
        TextField(
          keyboardType: TextInputType.phone,
          decoration: const InputDecoration(labelText: '手机号'),
          onChanged: (s) => phone = s.trim(),
        ),
        const SizedBox(height: 12),
        TextField(
          keyboardType: TextInputType.number,
          decoration: const InputDecoration(labelText: '验证码'),
          onChanged: (s) => code = s.trim(),
        ),
        const SizedBox(height: 12),
        SubmitButton('获取绑定验证码', () async {
          await ref
              .read(apiProvider)
              .call(
                'POST',
                '/auth/sms-code',
                data: {'phone': number(), 'scene': 'register'},
                authenticated: false,
              );
          if (context.mounted) toast(context, '验证码已发送');
        }, outlined: true),
        const SizedBox(height: 12),
        SubmitButton('确认绑定', () async {
          if (!RegExp(r'^\d{6}$').hasMatch(code)) {
            throw const ApiException('请输入 6 位验证码');
          }
          final again = await ref.read(apiProvider).socialLogin(
            widget.provider,
            {'bind_token': widget.token, 'phone': number(), 'sms_code': code},
          );
          if (again != null) throw const ApiException('请重新授权');
        }),
      ],
    ),
  );
}
