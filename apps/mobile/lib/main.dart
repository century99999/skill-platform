import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart' show SystemUiOverlayStyle;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import 'api.dart';
import 'appearance.dart';
import 'compliance.dart';
import 'crash_reporter.dart';
import 'demands.dart';
import 'device_push.dart';
import 'discovery.dart';
import 'messages.dart';
import 'mine.dart';
import 'orders.dart';
import 'risk.dart';
import 'version_check.dart';
import 'widgets.dart';

const wechatLoginEnabled = bool.fromEnvironment('WECHAT_LOGIN_ENABLED');
const appleLoginEnabled =
    bool.fromEnvironment('APPLE_LOGIN_ENABLED') || wechatLoginEnabled;

void main() => runApp(const ProviderScope(child: SkillPlatform()));

class SkillPlatform extends ConsumerWidget {
  const SkillPlatform({super.key});
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final consent = ref.watch(privacyConsentProvider);
    final accepted = consent.value == true;
    final user = accepted
        ? ref.watch(sessionProvider.select((session) => session?.id))
        : null;
    return MaterialApp(
      navigatorKey: ref.watch(navigatorProvider),
      key: ValueKey('$accepted:$user'),
      title: '技能平台',
      locale: const Locale('zh', 'CN'),
      supportedLocales: const [Locale('zh', 'CN')],
      localizationsDelegates: GlobalMaterialLocalizations.delegates,
      debugShowCheckedModeBanner: false,
      theme: platformTheme(),
      builder: (context, child) => AnnotatedRegion<SystemUiOverlayStyle>(
        value: SystemUiOverlayStyle.light,
        child: PhotoBackground(child: child!),
      ),
      home: consent.isLoading
          ? const Scaffold(
              body: Center(
                child: CircularProgressIndicator(semanticsLabel: '正在初始化'),
              ),
            )
          : !accepted
          ? const PrivacyConsentGate()
          : const _ConsentedShell(),
    );
  }
}

class _ConsentedShell extends ConsumerStatefulWidget {
  const _ConsentedShell();

  @override
  ConsumerState<_ConsentedShell> createState() => _ConsentedShellState();
}

class _ConsentedShellState extends ConsumerState<_ConsentedShell> {
  bool _versionPrompted = false;

  @override
  void initState() {
    super.initState();
    ref.read(crashReporterProvider).enableAfterConsent();
  }

  @override
  Widget build(BuildContext context) {
    ref.watch(devicePushProvider);
    final version = ref.watch(appVersionCheckProvider).value;
    if (version != null && version.updateAvailable && !_versionPrompted) {
      _versionPrompted = true;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) showVersionUpdateDialog(context, version);
      });
    }
    final restoring = ref.watch(sessionStartupProvider).isLoading;
    final user = ref.watch(sessionProvider.select((session) => session?.id));
    if (restoring) {
      return const Scaffold(
        body: Center(
          child: CircularProgressIndicator(semanticsLabel: '正在恢复登录'),
        ),
      );
    }
    if (user == null) return const LoginPage();
    return const ProfileGate();
  }
}

class LoginPage extends ConsumerStatefulWidget {
  const LoginPage({super.key});
  @override
  ConsumerState<LoginPage> createState() => _LoginPageState();
}

class _LoginPageState extends ConsumerState<LoginPage> {
  final _phone = TextEditingController();
  final _code = TextEditingController();
  bool _sent = false;

  @override
  void dispose() {
    _phone.dispose();
    _code.dispose();
    super.dispose();
  }

  String _mobile() {
    final phone = _phone.text.trim();
    if (!RegExp(r'^1[3-9]\d{9}$').hasMatch(phone)) {
      throw const ApiException('请输入有效的中国大陆手机号');
    }
    return phone;
  }

  Future<void> _sendCode() async {
    await ref
        .read(apiProvider)
        .call(
          'POST',
          '/auth/sms-code',
          authenticated: false,
          data: {'phone': _mobile(), 'scene': 'login'},
        );
    if (!mounted) return;
    setState(() => _sent = true);
    toast(context, '验证码已发送');
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    backgroundColor: Colors.transparent,
    body: SafeArea(
      minimum: const EdgeInsets.fromLTRB(16, 12, 16, 12),
      child: Align(
        alignment: Alignment.bottomCenter,
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 460),
          child: SingleChildScrollView(
            keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
            child: Container(
              decoration: BoxDecoration(
                color: const Color(0xf2fffdfa),
                borderRadius: BorderRadius.circular(30),
              ),
              padding: const EdgeInsets.fromLTRB(22, 24, 22, 12),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  const Row(
                    children: [
                      Icon(Icons.hub_rounded, color: brand, size: 30),
                      SizedBox(width: 9),
                      Expanded(
                        child: Text(
                          '技能平台',
                          style: TextStyle(
                            fontSize: 26,
                            fontWeight: FontWeight.w800,
                            letterSpacing: 1,
                          ),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 6),
                  Text(
                    '本平台仅面向年满 18 周岁成年人提供服务',
                    style: Theme.of(context).textTheme.bodySmall,
                  ),
                  const SizedBox(height: 20),
                  TextField(
                    controller: _phone,
                    keyboardType: TextInputType.phone,
                    textInputAction: TextInputAction.next,
                    autofillHints: const [
                      AutofillHints.telephoneNumberNational,
                    ],
                    decoration: const InputDecoration(
                      labelText: '手机号',
                      prefixIcon: Icon(Icons.phone_iphone_rounded, size: 21),
                    ),
                  ),
                  const SizedBox(height: 12),
                  LayoutBuilder(
                    builder: (context, constraints) {
                      final field = TextField(
                        controller: _code,
                        keyboardType: TextInputType.number,
                        autofillHints: const [AutofillHints.oneTimeCode],
                        decoration: const InputDecoration(
                          labelText: '验证码',
                          prefixIcon: Icon(Icons.shield_outlined, size: 21),
                        ),
                      );
                      final send = SubmitButton(
                        _sent ? '重新发送验证码' : '发送验证码',
                        _sendCode,
                        outlined: true,
                      );
                      if (constraints.maxWidth <
                          170 +
                              MediaQuery.textScalerOf(context).scale(14) * 10) {
                        return Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [field, const SizedBox(height: 8), send],
                        );
                      }
                      return Row(
                        children: [
                          Expanded(child: field),
                          const SizedBox(width: 8),
                          send,
                        ],
                      );
                    },
                  ),
                  if (demoMode)
                    const Padding(
                      padding: EdgeInsets.symmetric(vertical: 8),
                      child: Text(
                        '开发环境验证码 123456',
                        style: TextStyle(fontSize: 12, color: brand),
                      ),
                    ),
                  const SizedBox(height: 10),
                  SubmitButton('验证码登录', () async {
                    final code = _code.text.trim();
                    if (!RegExp(r'^\d{6}$').hasMatch(code)) {
                      throw const ApiException('请输入 6 位验证码');
                    }
                    await ref.read(apiProvider).login(_mobile(), code);
                  }),
                  if (wechatLoginEnabled || appleLoginEnabled) ...[
                    const SizedBox(height: 16),
                    const Divider(),
                    const SizedBox(height: 8),
                    if (appleLoginEnabled &&
                        (kIsWeb || defaultTargetPlatform == TargetPlatform.iOS))
                      SubmitButton('通过 Apple 登录', () async {
                        await ref
                            .read(apiProvider)
                            .call(
                              'POST',
                              '/auth/login/apple/nonce',
                              authenticated: false,
                            );
                        throw const ApiException(
                          '请在正式签名包配置 Sign in with Apple 后使用',
                        );
                      }, outlined: true),
                    if (wechatLoginEnabled) ...[
                      const SizedBox(height: 8),
                      SubmitButton('微信登录', () async {
                        throw const ApiException('请在正式发布包配置微信开放平台 AppID 后使用');
                      }, outlined: true),
                    ],
                  ],
                  const SizedBox(height: 16),
                  TextButtonTheme(
                    data: TextButtonThemeData(
                      style: TextButton.styleFrom(
                        padding: const EdgeInsets.symmetric(horizontal: 4),
                        minimumSize: const Size(40, 40),
                        visualDensity: VisualDensity.compact,
                        foregroundColor: const Color(0xff405e56),
                        textStyle: const TextStyle(fontSize: 12),
                      ),
                    ),
                    child: Wrap(
                      alignment: WrapAlignment.center,
                      spacing: 4,
                      children: [
                        TextButton(
                          onPressed: () => openPage(
                            context,
                            const AgreementSummaryPage(
                              type: 'user',
                              title: '用户协议',
                            ),
                          ),
                          child: const Text('用户协议'),
                        ),
                        TextButton(
                          onPressed: () => openPage(
                            context,
                            const AgreementSummaryPage(
                              type: 'privacy',
                              title: '隐私政策',
                            ),
                          ),
                          child: const Text('隐私政策'),
                        ),
                        TextButton(
                          onPressed: () =>
                              openPage(context, const PersonalInfoListPage()),
                          child: const Text('个人信息收集清单'),
                        ),
                        TextButton(
                          onPressed: () =>
                              openPage(context, const ThirdPartySdkListPage()),
                          child: const Text('第三方 SDK 清单'),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    ),
  );
}

class ProfileGate extends ConsumerStatefulWidget {
  const ProfileGate({super.key});
  @override
  ConsumerState<ProfileGate> createState() => _ProfileGateState();
}

class _ProfileGateState extends ConsumerState<ProfileGate> {
  late Future<Record> _profile;
  @override
  void initState() {
    super.initState();
    _profile = _load();
  }

  Future<Record> _load() => ref.read(apiProvider).get('/account/me');
  void _retry() {
    setState(() {
      _profile = _load();
    });
  }

  @override
  Widget build(BuildContext context) => FutureBuilder<Record>(
    future: _profile,
    builder: (context, snapshot) {
      if (snapshot.connectionState != ConnectionState.done) {
        return const Scaffold(body: Center(child: CircularProgressIndicator()));
      }
      if (snapshot.hasError) {
        return Scaffold(
          appBar: AppBar(title: const Text('技能平台')),
          body: ErrorPanel(error: snapshot.error!, retry: _retry),
        );
      }
      final me = snapshot.data ?? {};
      if (me['profile_initialized'] == true) return const MainTabs();
      return EditProfile(initial: me, initialized: _retry);
    },
  );
}

class MainTabs extends StatefulWidget {
  const MainTabs({super.key});
  @override
  State<MainTabs> createState() => _MainTabsState();
}

class _MainTabsState extends State<MainTabs> {
  int _selected = 0;
  static const _titles = ['找技能', '需求广场', '订单', '消息', '我的'];
  static const _pages = [
    DiscoveryPage(),
    DemandsPage(),
    OrdersPage(),
    MessagesPage(),
    MinePage(),
  ];

  @override
  Widget build(BuildContext context) => Scaffold(
    backgroundColor: Colors.transparent,
    appBar: _selected == 0
        ? null
        : AppBar(
            systemOverlayStyle: SystemUiOverlayStyle.light,
            title: Text(
              _titles[_selected],
              style: const TextStyle(
                fontSize: 25,
                fontWeight: FontWeight.w800,
                color: Colors.white,
                shadows: [Shadow(color: Colors.black45, blurRadius: 10)],
              ),
            ),
          ),
    body: SafeArea(
      top: _selected == 0,
      bottom: false,
      child: _selected == 0
          ? _pages.first
          : DecoratedBox(
              decoration: const BoxDecoration(
                gradient: LinearGradient(
                  begin: Alignment.topCenter,
                  end: Alignment.bottomCenter,
                  colors: [Colors.transparent, Color(0x99fffaf4)],
                  stops: [.13, 1],
                ),
              ),
              child: SizedBox.expand(child: _pages[_selected]),
            ),
    ),
    bottomNavigationBar: NavigationBar(
      selectedIndex: _selected,
      onDestinationSelected: (index) => setState(() => _selected = index),
      destinations: const [
        NavigationDestination(
          icon: Icon(Icons.home_outlined),
          selectedIcon: Icon(Icons.home_rounded, color: brand),
          label: '首页',
        ),
        NavigationDestination(
          selectedIcon: Icon(Icons.assignment_rounded, color: brand),
          icon: Icon(Icons.assignment_outlined),
          label: '需求',
        ),
        NavigationDestination(
          selectedIcon: Icon(Icons.receipt_long_rounded, color: brand),
          icon: Icon(Icons.receipt_long_outlined),
          label: '订单',
        ),
        NavigationDestination(
          selectedIcon: Icon(Icons.chat_bubble_rounded, color: brand),
          icon: Icon(Icons.chat_bubble_outline),
          label: '消息',
        ),
        NavigationDestination(
          selectedIcon: Icon(Icons.person_rounded, color: brand),
          icon: Icon(Icons.person_outline),
          label: '我的',
        ),
      ],
    ),
  );
}
