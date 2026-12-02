import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'api.dart';
import 'demands.dart';
import 'discovery.dart';
import 'mine.dart';
import 'orders.dart';
import 'widgets.dart';

void main() => runApp(const ProviderScope(child: SkillPlatform()));

class SkillPlatform extends ConsumerWidget {
  const SkillPlatform({super.key});
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final restoring = ref.watch(sessionStartupProvider).isLoading;
    final user = ref.watch(sessionProvider.select((session) => session?.id));
    return MaterialApp(
      key: ValueKey(user),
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
      home: restoring
          ? const Scaffold(
              body: Center(
                child: CircularProgressIndicator(semanticsLabel: '正在恢复登录'),
              ),
            )
          : user == null
          ? const LoginPage()
          : const ProfileGate(),
    );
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
              const SizedBox(height: 28),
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

class MessagesPage extends StatelessWidget {
  const MessagesPage({super.key});
  @override
  Widget build(BuildContext context) => const Center(
    child: Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        Icon(Icons.forum_outlined, size: 40),
        SizedBox(height: 12),
        Text('站内消息待接入腾讯云 IM'),
      ],
    ),
  );
}
