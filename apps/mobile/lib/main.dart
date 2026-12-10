import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import 'api.dart';
import 'compliance.dart';
import 'crash_reporter.dart';
import 'demands.dart';
import 'device_push.dart';
import 'discovery.dart';
import 'messages.dart';
import 'mine.dart';
import 'orders.dart';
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
      key: ValueKey('$accepted:$user'),
      title: '技能平台',
      locale: const Locale('zh', 'CN'),
      supportedLocales: const [Locale('zh', 'CN')],
      localizationsDelegates: GlobalMaterialLocalizations.delegates,
      theme: ThemeData(
        colorScheme: ColorScheme.fromSeed(seedColor: const Color(0xff156c5b)),
        scaffoldBackgroundColor: const Color(0xfff7f9f5),
        appBarTheme: const AppBarTheme(backgroundColor: Color(0xfff7f9f5)),
        cardTheme: const CardThemeData(
          elevation: 0,
          color: Colors.white,
          margin: EdgeInsets.only(bottom: 8),
        ),
        inputDecorationTheme: const InputDecorationTheme(
          border: OutlineInputBorder(),
        ),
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

  @override
  Widget build(BuildContext context) => Scaffold(
    body: SafeArea(
      child: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 410),
          child: ListView(
            shrinkWrap: true,
            padding: const EdgeInsets.all(24),
            children: [
              Icon(
                Icons.handyman_outlined,
                color: Theme.of(context).colorScheme.primary,
                size: 46,
              ),
              const SizedBox(height: 18),
              Text(
                '技能平台',
                textAlign: TextAlign.center,
                style: Theme.of(context).textTheme.headlineMedium,
              ),
              const SizedBox(height: 8),
              Text(
                '本平台仅面向年满 18 周岁成年人提供服务',
                textAlign: TextAlign.center,
                style: Theme.of(context).textTheme.bodySmall,
              ),
              const SizedBox(height: 24),
              TextField(
                controller: _phone,
                keyboardType: TextInputType.phone,
                autofillHints: const [AutofillHints.telephoneNumberNational],
                decoration: const InputDecoration(labelText: '手机号'),
              ),
              const SizedBox(height: 12),
              TextField(
                controller: _code,
                keyboardType: TextInputType.number,
                autofillHints: const [AutofillHints.oneTimeCode],
                decoration: const InputDecoration(labelText: '验证码'),
              ),
              const SizedBox(height: 10),
              Align(
                alignment: Alignment.centerRight,
                child: SubmitButton(_sent ? '重新发送验证码' : '发送验证码', () async {
                  await ref
                      .read(apiProvider)
                      .call(
                        'POST',
                        '/auth/sms-code',
                        authenticated: false,
                        data: {'phone': _mobile(), 'scene': 'login'},
                      );
                  if (context.mounted) {
                    setState(() => _sent = true);
                    toast(context, '验证码已发送');
                  }
                }, outlined: true),
              ),
              if (demoMode)
                const Padding(
                  padding: EdgeInsets.symmetric(vertical: 8),
                  child: Text('开发环境验证码 123456'),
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
                        .call('POST', '/auth/login/apple/nonce', authenticated: false);
                    throw const ApiException('请在正式签名包配置 Sign in with Apple 后使用');
                  }, outlined: true),
                if (wechatLoginEnabled) ...[
                  const SizedBox(height: 8),
                  SubmitButton('微信登录', () async {
                    throw const ApiException('请在正式发布包配置微信开放平台 AppID 后使用');
                  }, outlined: true),
                ],
              ],
              const SizedBox(height: 16),
              Wrap(
                alignment: WrapAlignment.center,
                spacing: 4,
                children: [
                  TextButton(
                    onPressed: () => openPage(
                      context,
                      const AgreementSummaryPage(type: 'user', title: '用户协议'),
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
            ],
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
    appBar: AppBar(
      title: Text(
        _titles[_selected],
        style: const TextStyle(fontWeight: FontWeight.w800),
      ),
    ),
    body: SafeArea(top: false, child: _pages[_selected]),
    bottomNavigationBar: NavigationBar(
      selectedIndex: _selected,
      onDestinationSelected: (index) => setState(() => _selected = index),
      destinations: const [
        NavigationDestination(icon: Icon(Icons.explore_outlined), label: '首页'),
        NavigationDestination(
          icon: Icon(Icons.assignment_outlined),
          label: '需求',
        ),
        NavigationDestination(
          icon: Icon(Icons.receipt_long_outlined),
          label: '订单',
        ),
        NavigationDestination(
          icon: Icon(Icons.chat_bubble_outline),
          label: '消息',
        ),
        NavigationDestination(icon: Icon(Icons.person_outline), label: '我的'),
      ],
    ),
  );
}
