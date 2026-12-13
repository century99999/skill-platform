import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import 'package:webview_flutter/webview_flutter.dart';

import 'api.dart';
import 'refresh_token_store.dart';
import 'widgets.dart';

const privacyConsentVersion = '2026-12-v1';

final privacyConsentStoreProvider = Provider<RefreshTokenStore>(
  (_) => const SecureRefreshTokenStore(key: 'compliance.privacy_consent'),
);

final privacyConsentProvider =
    AsyncNotifierProvider<PrivacyConsentNotifier, bool>(
      PrivacyConsentNotifier.new,
    );

class PrivacyConsentNotifier extends AsyncNotifier<bool> {
  @override
  Future<bool> build() async {
    final saved = await ref.read(privacyConsentStoreProvider).read();
    return saved == privacyConsentVersion;
  }

  Future<void> accept() async {
    await ref.read(privacyConsentStoreProvider).write(privacyConsentVersion);
    state = const AsyncData(true);
  }

  Future<void> revoke() async {
    await ref.read(privacyConsentStoreProvider).clear();
    state = const AsyncData(false);
  }
}

class PrivacyConsentGate extends ConsumerStatefulWidget {
  const PrivacyConsentGate({super.key});

  @override
  ConsumerState<PrivacyConsentGate> createState() => _PrivacyConsentGateState();
}

class _PrivacyConsentGateState extends ConsumerState<PrivacyConsentGate> {
  bool _declined = false;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 440),
            child: ListView(
              shrinkWrap: true,
              padding: const EdgeInsets.all(24),
              children: [
                Icon(
                  Icons.privacy_tip_outlined,
                  size: 48,
                  color: theme.colorScheme.primary,
                ),
                const SizedBox(height: 16),
                Text(
                  '服务协议与隐私保护提示',
                  textAlign: TextAlign.center,
                  style: theme.textTheme.headlineSmall?.copyWith(
                    fontWeight: FontWeight.w700,
                  ),
                ),
                const SizedBox(height: 16),
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          '欢迎使用技能平台。在您点击“同意并继续”之前，应用不会初始化任何第三方 SDK，也不会收集您的设备标识、位置、通讯录或剪贴板等个人信息。',
                          style: theme.textTheme.bodyMedium,
                        ),
                        const SizedBox(height: 12),
                        Container(
                          width: double.infinity,
                          padding: const EdgeInsets.all(12),
                          decoration: BoxDecoration(
                            color: theme.colorScheme.errorContainer,
                            borderRadius: BorderRadius.circular(8),
                          ),
                          child: Text(
                            '未满 18 周岁限制提示：本平台涉及实名交易与线下技能预约服务，仅面向年满 18 周岁的成年人提供。未满 18 周岁请勿注册或使用。',
                            style: theme.textTheme.bodySmall?.copyWith(
                              color: theme.colorScheme.onErrorContainer,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                        ),
                        const SizedBox(height: 12),
                        const Text(
                          '权限按需申请说明：位置、通知、相册和相机权限仅在您主动使用对应功能时向系统申请，拒绝权限后仅对应功能降级，不会导致应用闪退。',
                        ),
                      ],
                    ),
                  ),
                ),
                const SizedBox(height: 8),
                Wrap(
                  spacing: 8,
                  runSpacing: 4,
                  children: [
                    TextButton(
                      onPressed: () => openPage(
                        context,
                        const AgreementSummaryPage(type: 'user', title: '用户协议'),
                      ),
                      child: const Text('《用户协议》'),
                    ),
                    TextButton(
                      onPressed: () => openPage(
                        context,
                        const AgreementSummaryPage(
                          type: 'privacy',
                          title: '隐私政策',
                        ),
                      ),
                      child: const Text('《隐私政策》'),
                    ),
                    TextButton(
                      onPressed: () =>
                          openPage(context, const PersonalInfoListPage()),
                      child: const Text('《个人信息收集清单》'),
                    ),
                    TextButton(
                      onPressed: () =>
                          openPage(context, const ThirdPartySdkListPage()),
                      child: const Text('《第三方 SDK 共享清单》'),
                    ),
                  ],
                ),
                if (_declined) ...[
                  const SizedBox(height: 8),
                  Text(
                    '您尚未同意隐私政策，当前应用已保持离线静默且未收集任何信息。如需使用服务，请确认已满 18 周岁并点击同意。',
                    style: theme.textTheme.bodySmall?.copyWith(
                      color: theme.colorScheme.error,
                    ),
                  ),
                ],
                const SizedBox(height: 16),
                SubmitButton('同意并继续（确认已满 18 周岁）', () async {
                  await ref.read(privacyConsentProvider.notifier).accept();
                }),
                const SizedBox(height: 8),
                OutlinedButton(
                  onPressed: () {
                    setState(() => _declined = true);
                    if (defaultTargetPlatform == TargetPlatform.android) {
                      SystemNavigator.pop();
                    }
                  },
                  child: const Text('暂不同意并退出'),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class AgreementSummaryPage extends ConsumerStatefulWidget {
  const AgreementSummaryPage({
    super.key,
    required this.type,
    required this.title,
  });

  final String type;
  final String title;

  static const _fallbackText = {
    'user':
        '1. 适用对象：本平台仅面向年满 18 周岁、具备完全民事行为能力的自然人提供服务。\n'
        '2. 交易规则：线上及线下技能预约均通过平台担保流转；线下服务须在公共安全场所进行并遵守法律法规。\n'
        '3. 虚拟商品：虚拟币与 VIP 权益在 iOS 端仅通过 Apple 应用内购买获取。\n'
        '4. 账号注销：您可随时在「我的 → 设置 → 账号注销」发起注销申请，满足前置条件后 7 天冷静期到期自动完成匿名化注销。',
    'privacy':
        '1. 同意前零收集：您同意本政策前，应用不初始化第三方 SDK，不采集设备标识、位置、相册或剪贴板信息。\n'
        '2. 加密与最小化：手机号、实名姓名、身份证号和收款账号均加密存储，登录刷新令牌存放于 iOS Keychain 或 Android Keystore。\n'
        '3. 权限管理：所有敏感权限仅在使用对应功能时动态申请，拒绝授权不会影响浏览与其他基础功能。\n'
        '4. 权利行使：您可查阅、更正、删除个人信息，或申请注销账号。',
    'expert':
        '1. 达人须完成成年人实名认证，需要资质的技能分类须提交真实有效职业资质并通过审核。\n'
        '2. 达人须按预约时间与约定服务方式履约，不得引导用户脱离平台私下交易。',
    'coin':
        '1. 虚拟币仅用于平台内解锁合规权益与互动服务，不可提现或转让。\n'
        '2. iOS 端虚拟币和 VIP 仅通过 Apple 应用内购买完成，退款按平台与 Apple 规则扣回对应权益。',
  };

  @override
  ConsumerState<AgreementSummaryPage> createState() => _AgreementState();
}

Uri? agreementUri(Record response) {
  final uri = Uri.tryParse(str(response, 'url'));
  return response['available'] == true &&
          uri != null &&
          uri.scheme == 'https' &&
          uri.host.isNotEmpty &&
          uri.userInfo.isEmpty
      ? uri
      : null;
}

class _AgreementState extends ConsumerState<AgreementSummaryPage> {
  WebViewController? controller;
  bool loading = false;
  int attempt = 0;
  @override
  void initState() {
    super.initState();
    if (ref.read(privacyConsentProvider).value == true) load();
  }

  Future<void> load() async {
    final current = ++attempt;
    loading = true;
    void offline() {
      if (!mounted || current != attempt) return;
      attempt++;
      setState(() {
        controller = null;
        loading = false;
      });
    }

    try {
      final api = ref.read(apiProvider);
      final data = object(
        await api.call(
          'GET',
          '/agreements/${widget.type}',
          authenticated: false,
        ),
      );
      final url = agreementUri(data);
      if (url == null || !mounted) {
        offline();
        return;
      }
      final view = WebViewController();
      await view.setJavaScriptMode(JavaScriptMode.disabled);
      await view.setNavigationDelegate(
        NavigationDelegate(
          onNavigationRequest: (r) {
            final target = Uri.tryParse(r.url);
            return target != null &&
                    target.scheme == 'https' &&
                    target.origin == url.origin &&
                    target.userInfo.isEmpty
                ? NavigationDecision.navigate
                : NavigationDecision.prevent;
          },
          onWebResourceError: (e) {
            if (e.isForMainFrame != false) offline();
          },
          onHttpError: (e) {
            if (e.request == null || e.request?.uri == url) offline();
          },
          onPageFinished: (_) {
            if (mounted && current == attempt) setState(() => loading = false);
          },
        ),
      );
      if (!mounted || attempt != current) return;
      setState(() => controller = view);
      await view.loadRequest(url);
      await Future<void>.delayed(const Duration(seconds: 15));
      if (mounted && loading) offline();
    } catch (_) {
      offline();
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: Text(widget.title)),
    body: controller != null
        ? Stack(
            children: [
              WebViewWidget(controller: controller!),
              if (loading) const LinearProgressIndicator(),
            ],
          )
        : ListView(
            padding: const EdgeInsets.all(16),
            children: [
              if (loading) const LinearProgressIndicator(),
              const Text('离线摘要'),
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Text(
                    AgreementSummaryPage._fallbackText[widget.type] ?? '',
                  ),
                ),
              ),
              if (!loading && ref.watch(privacyConsentProvider).value == true)
                TextButton(
                  onPressed: () {
                    setState(() {
                      loading = true;
                    });
                    load();
                  },
                  child: const Text('重新获取完整协议'),
                ),
            ],
          ),
  );
}

class PersonalInfoListPage extends StatelessWidget {
  const PersonalInfoListPage({super.key});

  static const _items = [
    ('手机号码', '账号注册、验证码登录、换绑与注销身份核验', '用户主动输入时收集', '必需（基础账号功能）'),
    ('昵称、性别、个人简介与头像', '展示个人主页、技能服务名片与订单沟通识别', '用户完善或编辑资料时收集', '昵称必需，其余选填'),
    (
      '真实姓名、身份证号与人脸核验结果',
      '成年人年龄校验（满 18 周岁）与达人实名准入合规',
      '用户主动发起实名认证时收集，密文存储',
      '发布技能及高安全交易必需，未实名可浏览',
    ),
    (
      '位置信息（经纬度与城市）',
      '附近技能距离排序、上门车费估算、线下签到与一键求助',
      '用户主动点击定位、筛选附近或发起求助时收集',
      '非必需，拒绝后可手动切换城市或使用线上服务',
    ),
    (
      '订单、收款账号与钱包流水',
      '完成技能预约、资金结算、退款及合规提现打款',
      '下单、支付或申请提现时收集，收款信息加密存储',
      '交易与提现场景必需',
    ),
    (
      '设备推送令牌与通知开关',
      '发送订单状态变化、报名通知及私信提醒',
      '用户在设置页主动开启设备推送授权后收集',
      '非必需，关闭不影响核心交易流程',
    ),
    (
      '应用崩溃日志（不含账号凭证）',
      '定位客户端闪退问题，提升稳定性',
      '用户同意隐私政策且环境配置 DSN 后仅在异常发生时脱敏上报',
      '非必需，脱敏剥离 Token、手机号与身份证号',
    ),
  ];

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('个人信息收集清单')),
    body: ListView(
      padding: const EdgeInsets.all(16),
      children: [
        for (final item in _items)
          Card(
            child: Padding(
              padding: const EdgeInsets.all(14),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    item.$1,
                    style: Theme.of(context).textTheme.titleMedium
                        ?.copyWith(fontWeight: FontWeight.w700),
                  ),
                  const SizedBox(height: 6),
                  Text('使用目的：${item.$2}'),
                  Text('收集时机：${item.$3}'),
                  Text('必要性与降级：${item.$4}'),
                ],
              ),
            ),
          ),
      ],
    ),
  );
}

class ThirdPartySdkListPage extends StatelessWidget {
  const ThirdPartySdkListPage({super.key});

  static const _sdks = [
    ('腾讯验证码', '腾讯云', '防止恶意请求', '同意隐私政策后执行受保护操作时', '验证行为、网络及设备风险信息'),
    (
      '微信 OpenSDK',
      '深圳市腾讯计算机系统有限公司',
      '微信授权与服务订单支付',
      '同意后探测微信安装状态，授权或支付由用户发起',
      '安装状态、授权码、支付参数',
    ),
    ('支付宝 SDK', '支付宝（中国）网络技术有限公司', '服务订单支付', '选择对应收银台时', '支付订单参数及设备环境'),
    (
      'Apple 授权与 StoreKit',
      'Apple',
      '账号授权、虚拟商品购买和未完成交易恢复',
      '同意后主动登录或登录后恢复购买',
      '授权凭证、交易标识及签名交易',
    ),
    (
      '腾讯云即时通信 IM SDK（tencent_cloud_chat_sdk）',
      '深圳市腾讯计算机系统有限公司',
      '单聊消息收发与会话同步',
      '用户同意隐私政策、登录并进入消息模块主动启用后初始化',
      '网络状态、用户 ID（服务端签发 UserSig）及消息内容',
    ),
    (
      '极光推送 SDK（jpush_flutter）',
      '深圳市和讯华谷信息技术有限公司',
      '订单状态、新报名、消息与求助通知推送（Android 支持厂商通道）',
      '用户同意隐私政策并在「设置」主动授权推送后初始化；已显式关闭 IMEI/IMSI/MAC/Wi-Fi/GPS 采集',
      '推送注册标识（RegistrationID）、通知权限状态及厂商推送通道标识',
    ),
    (
      '腾讯云慧眼人脸核身 H5',
      '深圳市腾讯计算机系统有限公司',
      '实名活体核验与成年人身份确认',
      '用户主动点击「开始人脸核验」后通过外部安全浏览器拉起',
      '实名核验会话凭证，核验结果仅由服务端向腾讯云查询',
    ),
    (
      '系统安全存储（flutter_secure_storage）',
      '本地系统框架（iOS Keychain / Android Keystore）',
      '加密保存登录刷新令牌与隐私同意状态，不向任何第三方上传',
      '用户同意隐私政策后用于持久化登录态',
      '仅本地加密存储刷新令牌',
    ),
    (
      '错误追踪（Sentry 兼容协议，可选）',
      '由运维部署配置指定（未配置 DSN 时完全关闭）',
      '收集脱敏崩溃堆栈以排查客户端闪退',
      '仅在用户同意隐私政策且配置 SENTRY_DSN 时启用',
      '脱敏后的异常类型、堆栈、应用版本号与操作系统类型',
    ),
  ];

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('第三方 SDK 共享清单')),
    body: ListView(
      padding: const EdgeInsets.all(16),
      children: [
        for (final sdk in _sdks)
          Card(
            child: Padding(
              padding: const EdgeInsets.all(14),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    sdk.$1,
                    style: Theme.of(context).textTheme.titleMedium
                        ?.copyWith(fontWeight: FontWeight.w700),
                  ),
                  const SizedBox(height: 6),
                  Text('运营主体：${sdk.$2}'),
                  Text('使用目的：${sdk.$3}'),
                  Text('初始化时机：${sdk.$4}'),
                  Text('涉及信息：${sdk.$5}'),
                ],
              ),
            ),
          ),
      ],
    ),
  );
}

class AccountDeletionPage extends ConsumerStatefulWidget {
  const AccountDeletionPage({super.key});

  @override
  ConsumerState<AccountDeletionPage> createState() =>
      _AccountDeletionPageState();
}

class _AccountDeletionPageState extends ConsumerState<AccountDeletionPage> {
  final _phone = TextEditingController();
  final _code = TextEditingController();
  final _reason = TextEditingController();
  bool _sent = false;
  bool _submitting = false;

  @override
  void dispose() {
    _phone.dispose();
    _code.dispose();
    _reason.dispose();
    super.dispose();
  }

  String _mobile() {
    final phone = _phone.text.trim();
    if (!RegExp(r'^1[3-9]\d{9}$').hasMatch(phone)) {
      throw const ApiException('请输入当前绑定的 11 位手机号');
    }
    return phone;
  }

  @override
  Widget build(BuildContext context) => LoadedPage(
    title: '账号注销',
    load: (api) => api.get('/account/me'),
    builder: (context, me, reload) {
      final api = ref.read(apiProvider);
      final deleting = me['status'] == 'deleting';
      return [
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  '注销说明（7 天冷静期）',
                  style: Theme.of(context).textTheme.titleMedium
                      ?.copyWith(fontWeight: FontWeight.w700),
                ),
                const SizedBox(height: 8),
                Text('当前账号：${str(me, 'phone_masked')}'),
                const SizedBox(height: 6),
                const Text(
                  '1. 申请注销前须确保无进行中的订单、未关闭需求、未处理纠纷，且钱包可用余额和冻结金额均为 ¥0.00。\n'
                  '2. 提交后账号进入 7 天冷静期，期间可随时撤销申请；冷静期结束后系统将自动匿名化清除个人资料、实名信息与第三方绑定。',
                ),
              ],
            ),
          ),
        ),
        if (deleting) ...[
          const SizedBox(height: 12),
          Card(
            color: Theme.of(context).colorScheme.errorContainer,
            child: const ListTile(
              leading: Icon(Icons.schedule_outlined),
              title: Text('账号已处于注销冷静期'),
              subtitle: Text('若希望保留账号，可点击下方按钮撤销注销申请。'),
            ),
          ),
          const SizedBox(height: 12),
          SubmitButton('撤销注销申请', () async {
            await api.call('DELETE', '/account/deletion');
            if (context.mounted) {
              toast(context, '已撤销注销申请');
              reload();
            }
          }),
        ] else ...[
          const SizedBox(height: 12),
          TextField(
            controller: _phone,
            keyboardType: TextInputType.phone,
            decoration: const InputDecoration(labelText: '验证当前绑定手机号'),
          ),
          const SizedBox(height: 12),
          TextField(
            controller: _code,
            keyboardType: TextInputType.number,
            decoration: const InputDecoration(labelText: '注销短信验证码'),
          ),
          const SizedBox(height: 8),
          Align(
            alignment: Alignment.centerRight,
            child: SubmitButton(_sent ? '重新发送注销验证码' : '发送注销验证码', () async {
              await api.call(
                'POST',
                '/auth/sms-code',
                authenticated: false,
                data: {'phone': _mobile(), 'scene': 'delete'},
              );
              if (context.mounted) {
                setState(() => _sent = true);
                toast(context, '注销验证码已发送');
              }
            }, outlined: true),
          ),
          if (demoMode)
            const Padding(
              padding: EdgeInsets.symmetric(vertical: 6),
              child: Text('开发环境注销验证码 123456'),
            ),
          const SizedBox(height: 8),
          TextField(
            controller: _reason,
            maxLength: 500,
            maxLines: 3,
            decoration: const InputDecoration(labelText: '注销原因（选填）'),
          ),
          const SizedBox(height: 12),
          FilledButton(
            onPressed: _submitting
                ? null
                : () async {
                    final code = _code.text.trim();
                    if (!RegExp(r'^\d{6}$').hasMatch(code)) {
                      toast(context, '请输入 6 位注销验证码');
                      return;
                    }
                    final confirmed = await showDialog<bool>(
                      context: context,
                      builder: (dialogContext) => AlertDialog(
                        title: const Text('确认申请注销账号'),
                        content: const Text('提交后账号将进入 7 天冷静期，冷静期结束后无法恢复。是否继续？'),
                        actions: [
                          TextButton(
                            onPressed: () =>
                                Navigator.pop(dialogContext, false),
                            child: const Text('取消'),
                          ),
                          FilledButton(
                            onPressed: () => Navigator.pop(dialogContext, true),
                            child: const Text('确认注销'),
                          ),
                        ],
                      ),
                    );
                    if (confirmed != true || !context.mounted) return;
                    setState(() => _submitting = true);
                    try {
                      await api.post('/account/deletion', {
                        'code': code,
                        if (_reason.text.trim().isNotEmpty)
                          'reason': _reason.text.trim(),
                      });
                      if (!context.mounted) return;
                      toast(context, '已提交注销申请，账号进入 7 天冷静期');
                      await api.logout();
                    } catch (error) {
                      if (context.mounted) toast(context, error);
                    } finally {
                      if (mounted) setState(() => _submitting = false);
                    }
                  },
            child: _submitting
                ? const SizedBox(
                    width: 18,
                    height: 18,
                    child: CircularProgressIndicator(strokeWidth: 2),
                  )
                : const Text('确认提交注销申请'),
          ),
        ],
      ];
    },
  );
}
