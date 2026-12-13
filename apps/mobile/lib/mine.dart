import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';

import 'api.dart';
import 'payments.dart';
import 'appearance.dart';
import 'compliance.dart';
import 'discovery.dart';
import 'device_push.dart';
import 'social.dart';
import 'version_check.dart';
import 'user_avatar.dart';
import 'widgets.dart';

class MinePage extends ConsumerWidget {
  const MinePage({super.key});
  @override
  Widget build(BuildContext context, WidgetRef ref) => LoadedPage(
    load: (api) => api.get('/account/me'),
    builder: (context, row, reload) => [
      SizedBox(
        height: (MediaQuery.sizeOf(context).height * .17).clamp(64, 170),
      ),
      Card(
        child: ListTile(
          contentPadding: const EdgeInsets.symmetric(
            horizontal: 16,
            vertical: 8,
          ),
          leading: UserAvatar(row, radius: 28),
          title: Text(
            str(row, 'nickname'),
            style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700),
          ),
          subtitle: Text(
            '${str(row, 'phone_masked')} · ${row['is_verified'] == true ? '已实名' : '未实名'}',
          ),
          trailing: const Icon(Icons.chevron_right),
          onTap: () => openPage(context, UserPage(str(row, 'id'))),
        ),
      ),
      Card(
        child: Column(
          children: [
            _entry(
              context,
              Icons.edit_outlined,
              '编辑资料',
              EditProfile(initial: row, onSaved: reload),
            ),
            _entry(
              context,
              Icons.verified_user_outlined,
              '实名认证',
              const IdentityPage(),
            ),
            _entry(
              context,
              Icons.account_balance_wallet_outlined,
              '钱包与提现',
              const WalletPage(),
            ),
            _entry(
              context,
              Icons.stars_outlined,
              '虚拟币与 VIP',
              const DigitalShop(),
            ),
            _entry(context, Icons.handyman_outlined, '我的技能', const MySkills()),
            _entry(
              context,
              Icons.people_outline,
              '关注',
              const SocialList(title: '我的关注', path: '/me/following'),
            ),
          ],
        ),
      ),
      Card(
        child: Column(
          children: [
            _entry(
              context,
              Icons.settings_outlined,
              '设置',
              const SettingsPage(),
            ),
            _entry(
              context,
              Icons.person_remove_outlined,
              '账号注销',
              const AccountDeletionPage(),
            ),
          ],
        ),
      ),
      SubmitButton(
        '退出登录',
        () => ref.read(apiProvider).logout(),
        outlined: true,
      ),
    ],
  );

  Widget _entry(
    BuildContext context,
    IconData icon,
    String name,
    Widget page,
  ) => ListTile(
    leading: Icon(icon, color: brand),
    title: Text(name),
    trailing: const Icon(Icons.chevron_right),
    onTap: () => openPage(context, page),
  );
}

class EditProfile extends ConsumerStatefulWidget {
  const EditProfile({
    super.key,
    required this.initial,
    this.initialized,
    this.onSaved,
  });
  final Record initial;
  final VoidCallback? initialized;
  final VoidCallback? onSaved;
  @override
  ConsumerState<EditProfile> createState() => _EditProfileState();
}

class _EditProfileState extends ConsumerState<EditProfile> {
  late final TextEditingController _nickname;
  late final TextEditingController _bio;
  late int _gender;
  bool get first => widget.initialized != null;
  @override
  void initState() {
    super.initState();
    _nickname = TextEditingController(
      text: first ? '' : str(widget.initial, 'nickname'),
    );
    _bio = TextEditingController(text: str(widget.initial, 'bio'));
    _gender = 0;
  }

  @override
  void dispose() {
    _nickname.dispose();
    _bio.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: Text(first ? '完善资料' : '编辑资料')),
    body: ListView(
      padding: const EdgeInsets.all(16),
      children: [
        TextField(
          controller: _nickname,
          maxLength: first ? 30 : 40,
          decoration: const InputDecoration(labelText: '昵称'),
        ),
        if (first)
          DropdownButtonFormField<int>(
            initialValue: _gender,
            decoration: const InputDecoration(labelText: '性别'),
            items: const [
              DropdownMenuItem(value: 0, child: Text('暂不设置')),
              DropdownMenuItem(value: 1, child: Text('男')),
              DropdownMenuItem(value: 2, child: Text('女')),
            ],
            onChanged: (value) {
              if (value != null) setState(() => _gender = value);
            },
          ),
        if (!first)
          TextField(
            controller: _bio,
            maxLength: 500,
            maxLines: 4,
            decoration: const InputDecoration(labelText: '个人简介'),
          ),
        const SizedBox(height: 16),
        SubmitButton('保存资料', () async {
          final nickname = _nickname.text.trim();
          if (nickname.isEmpty) throw const ApiException('请输入昵称');
          final api = ref.read(apiProvider);
          if (first) {
            await api.post('/account/profile/init', {
              'nickname': nickname,
              'gender': _gender,
            });
            if (mounted) widget.initialized?.call();
          } else {
            await api.put('/me/profile', {
              'nickname': nickname,
              'bio': _bio.text.trim(),
            });
            if (context.mounted) {
              widget.onSaved?.call();
              Navigator.pop(context);
            }
          }
        }),
        if (first)
          SubmitButton(
            '切换账号',
            () => ref.read(apiProvider).logout(),
            outlined: true,
          ),
      ],
    ),
  );
}

class IdentityPage extends StatelessWidget {
  const IdentityPage({super.key});
  @override
  Widget build(BuildContext context) => LoadedPage(
    title: '实名认证',
    load: (api) => api.get('/identity/status'),
    builder: (context, data, reload) {
      final realName = object(data['real_name']);
      return [
        ListTile(
          leading: const Icon(Icons.verified_user_outlined),
          title: const Text('实名认证'),
          subtitle: Text(localized(realName['status'])),
        ),
        if (realName['status'] != 'passed' &&
            (demoMode || object(data['face'])['launch_supported'] == true))
          IdentityForm(onFinished: reload),
        if (realName['status'] != 'passed' &&
            !demoMode &&
            object(data['face'])['launch_supported'] != true)
          const Text('当前版本尚未配置人脸服务'),
        if (realName['status'] == 'passed')
          ListTile(
            title: const Text('职业资质'),
            onTap: () => openPage(context, const Qualifications()),
          ),
      ];
    },
  );
}

class IdentityForm extends ConsumerStatefulWidget {
  const IdentityForm({super.key, required this.onFinished});
  final VoidCallback onFinished;
  @override
  ConsumerState<IdentityForm> createState() => _IdentityFormState();
}

class _IdentityFormState extends ConsumerState<IdentityForm> {
  final _name = TextEditingController();
  final _card = TextEditingController();
  String? _token;
  Uri? _launchUrl;
  @override
  void dispose() {
    _name.dispose();
    _card.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      TextField(
        controller: _name,
        enabled: _token == null,
        maxLength: 40,
        decoration: const InputDecoration(
          labelText: demoMode ? '测试姓名' : '证件姓名',
        ),
      ),
      TextField(
        controller: _card,
        enabled: _token == null,
        maxLength: 18,
        obscureText: true,
        enableSuggestions: false,
        autocorrect: false,
        decoration: const InputDecoration(
          labelText: demoMode ? '测试身份证号' : '身份证号',
        ),
      ),
      if (demoMode) const Text('开发模拟环境，请使用测试资料'),
      const SizedBox(height: 10),
      if (_launchUrl != null) SubmitButton('打开人脸核验', () => _open(_launchUrl!)),
      SubmitButton(
        demoMode ? '提交模拟实名' : (_token == null ? '开始人脸核验' : '查询核验结果'),
        () async {
          final api = ref.read(apiProvider);
          if (_token == null) {
            final id = _card.text.trim().toUpperCase();
            if (_name.text.trim().isEmpty ||
                !RegExp(r'^[1-9]\d{16}[0-9X]$').hasMatch(id)) {
              throw const ApiException('请填写证件姓名和有效格式的证件号');
            }
            final result = await api.post('/identity/face/start', {
              'real_name': _name.text.trim(),
              'id_card': id,
            });
            if (!mounted) return;
            final url = Uri.tryParse(str(result, 'launch_url'));
            setState(() {
              _token = str(result, 'biz_token');
              _launchUrl =
                  url != null && url.scheme == 'https' && url.host.isNotEmpty
                  ? url
                  : null;
            });
            if (!demoMode) {
              if (_launchUrl == null) {
                setState(() => _token = null);
                throw const ApiException('暂时无法打开核验页面');
              }
              _card.clear();
              _name.clear();
              await _open(_launchUrl!);
              return;
            }
          }
          final result = await api.post('/identity/face/finish', {
            'biz_token': _token,
          });
          if (!context.mounted) return;
          if (result['status'] == 'pending') {
            throw const ApiException('核验尚未完成，请稍后查询');
          }
          if (result['status'] != 'passed') {
            setState(() {
              _token = null;
              _launchUrl = null;
            });
            throw ApiException(
              str(result, 'fail_reason').isNotEmpty
                  ? str(result, 'fail_reason')
                  : '未通过核验',
            );
          }
          _card.clear();
          _name.clear();
          toast(context, '实名认证已通过');
          widget.onFinished();
        },
      ),
    ],
  );

  Future<void> _open(Uri url) async {
    if (!await launchUrl(url, mode: LaunchMode.externalApplication)) {
      throw const ApiException('暂时无法打开核验页面');
    }
  }
}

class Qualifications extends ConsumerWidget {
  const Qualifications({super.key});
  @override
  Widget build(BuildContext context, WidgetRef ref) => LoadedPage(
    title: '职业资质',
    load: (api) async => {
      'items': await api.call('GET', '/identity/certifications'),
    },
    builder: (context, data, reload) => [
      for (final row in records(data['items']))
        ListTile(
          title: Text(str(row, 'title')),
          trailing: Text(localized(row['status'])),
        ),
      SubmitButton('提交资质', () async {
        final title = await askText(context, '资质名称', limit: 80);
        if (title == null || title.isEmpty || !context.mounted) return;
        final url = await askText(context, '证明材料 HTTPS 地址', limit: 2048);
        if (url == null || url.isEmpty) return;
        await ref.read(apiProvider).post('/identity/certifications', {
          'cert_type': 'qualification',
          'title': title,
          'proof_url': url,
        });
        if (context.mounted) reload();
      }),
    ],
  );
}

class WalletPage extends StatelessWidget {
  const WalletPage({super.key});
  @override
  Widget build(BuildContext context) => LoadedPage(
    title: '钱包与提现',
    load: (api) => api.get('/me/wallet'),
    builder: (context, data, reload) => [
      Card(
        child: Padding(
          padding: const EdgeInsets.all(20),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Text('可用余额'),
              Text(
                money(data['balance']),
                style: Theme.of(context).textTheme.headlineLarge,
              ),
              Text('冻结 ${money(data['frozen'])} · 虚拟币 ${data['coin_balance']}'),
            ],
          ),
        ),
      ),
      FilledButton(
        onPressed: () async {
          await Navigator.of(context).push(
            MaterialPageRoute<void>(
              builder: (_) => WithdrawPage(minimum: data['min_withdraw']),
            ),
          );
          if (context.mounted) reload();
        },
        child: const Text('申请提现'),
      ),
      ListTile(
        title: const Text('提现记录'),
        trailing: const Icon(Icons.chevron_right),
        onTap: () => openPage(
          context,
          Scaffold(
            appBar: AppBar(title: const Text('提现记录')),
            body: PagedList(
              path: '/me/withdrawals',
              row: (row) => Card(
                child: ListTile(
                  title: Text(
                    '${money(row['amount'])} · ${localized(row['status'])}',
                  ),
                  subtitle: Text(
                    row['reject_reason']?.toString() ??
                        localTime(row['created_at']),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
      ListTile(
        title: const Text('钱包流水'),
        trailing: const Icon(Icons.chevron_right),
        onTap: () => openPage(
          context,
          Scaffold(
            appBar: AppBar(title: const Text('钱包流水')),
            body: PagedList(
              path: '/me/wallet/ledger',
              query: const {'account': 'balance'},
              row: (row) => Card(
                child: ListTile(
                  title: Text(money(row['change'])),
                  subtitle: Text(localTime(row['created_at'])),
                  trailing: Text('余额 ${money(row['balance_after'])}'),
                ),
              ),
            ),
          ),
        ),
      ),
    ],
  );
}

class WithdrawPage extends ConsumerStatefulWidget {
  const WithdrawPage({super.key, this.minimum});
  final Object? minimum;
  @override
  ConsumerState<WithdrawPage> createState() => _WithdrawPageState();
}

class _WithdrawPageState extends ConsumerState<WithdrawPage> {
  final _amount = TextEditingController();
  final _name = TextEditingController();
  final _account = TextEditingController();
  String? _key;
  @override
  void dispose() {
    _amount.dispose();
    _name.dispose();
    _account.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('申请提现')),
    body: ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Text('最低提现 ${money(widget.minimum)}'),
        const SizedBox(height: 12),
        TextField(
          controller: _amount,
          keyboardType: TextInputType.number,
          onChanged: (_) => _key = null,
          decoration: const InputDecoration(labelText: '提现金额（分）'),
        ),
        const SizedBox(height: 12),
        TextField(
          controller: _name,
          onChanged: (_) => _key = null,
          decoration: const InputDecoration(labelText: '收款人'),
        ),
        const SizedBox(height: 12),
        TextField(
          controller: _account,
          onChanged: (_) => _key = null,
          decoration: const InputDecoration(labelText: '银行卡号'),
          enableSuggestions: false,
          keyboardType: TextInputType.number,
        ),
        const SizedBox(height: 12),
        SubmitButton('提交提现申请', () async {
          final amount = int.tryParse(_amount.text.trim());
          if (amount == null ||
              amount < (int.tryParse('${widget.minimum}') ?? 1) ||
              amount > 9007199254740991 ||
              _name.text.trim().isEmpty ||
              _account.text.trim().isEmpty) {
            throw const ApiException('请填写有效金额和收款资料');
          }
          final api = ref.read(apiProvider);
          await api.post('/me/withdrawals', {
            'amount': amount,
            'channel': 'bank',
            'account_info': {
              'name': _name.text.trim(),
              'account': _account.text.trim(),
            },
          }, _key ??= api.key());
          if (context.mounted) {
            toast(context, '提现已提交审核');
            Navigator.pop(context);
          }
        }),
      ],
    ),
  );
}

class MySkills extends ConsumerWidget {
  const MySkills({super.key});
  @override
  Widget build(BuildContext context, WidgetRef ref) => LoadedPage(
    title: '我的技能',
    load: (api) => api.get('/me/skills'),
    builder: (context, data, reload) {
      final api = ref.read(apiProvider);
      void edit(Record? row) async {
        await Navigator.of(context)
            .push(MaterialPageRoute<void>(builder: (_) => EditSkill(row: row)));
        if (context.mounted) reload();
      }

      return [
        FilledButton(onPressed: () => edit(null), child: const Text('发布技能')),
        const SizedBox(height: 12),
        for (final row in records(data['items']))
          Card(
            child: Padding(
              padding: const EdgeInsets.all(12),
              child: Column(
                children: [
                  ListTile(
                    title: Text(str(row, 'title')),
                    subtitle: Text(
                      row['status'] == 'online'
                          ? '已上架'
                          : localized(row['status']),
                    ),
                    trailing: Text(money(row['price'])),
                    onTap: () => edit(row),
                  ),
                  Wrap(
                    spacing: 8,
                    children: [
                      if (['online', 'offline'].contains(row['status']))
                        SubmitButton(row['status'] == 'online' ? '下架' : '上架', () async {
                          await api.post(
                            '/me/skills/${row['id']}/${row['status'] == 'online' ? 'offline' : 'online'}',
                          );
                          if (context.mounted) reload();
                        }, outlined: true),
                      if (row['status'] == 'online' &&
                          row['is_recommended'] != true)
                        SubmitButton('设为主推', () async {
                          await api.post('/me/skills/${row['id']}/recommend');
                          if (context.mounted) reload();
                        }, outlined: true),
                      if (demoMode && row['status'] == 'reviewing')
                        SubmitButton('模拟审核通过', () async {
                          await api.call(
                            'POST',
                            '/dev/skills/${row['id']}/review',
                            development: true,
                            data: {'decision': 'pass'},
                          );
                          if (context.mounted) reload();
                        }),
                    ],
                  ),
                ],
              ),
            ),
          ),
      ];
    },
  );
}

class EditSkill extends StatelessWidget {
  const EditSkill({super.key, this.row});
  final Record? row;
  @override
  Widget build(BuildContext context) => LoadedPage(
    title: row == null ? '发布技能' : '编辑技能',
    load: (api) async => {'categories': await getCategories(api)},
    builder: (context, data, reload) => [
      SkillForm(categories: records(data['categories']), row: row),
    ],
  );
}

class SkillForm extends ConsumerStatefulWidget {
  const SkillForm({super.key, required this.categories, this.row});
  final List<Record> categories;
  final Record? row;
  @override
  ConsumerState<SkillForm> createState() => _SkillFormState();
}

class _SkillFormState extends ConsumerState<SkillForm> {
  late final TextEditingController _title;
  late final TextEditingController _description;
  late final TextEditingController _price;
  int? _category;
  late String _unit;
  late Set<String> _modes;

  @override
  void initState() {
    super.initState();
    final row = widget.row ?? {};
    _title = TextEditingController(text: str(row, 'title'));
    _description = TextEditingController(text: str(row, 'description'));
    _price = TextEditingController(text: str(row, 'price'));
    _category = row['category_id'] as int?;
    _unit = row['price_unit']?.toString() ?? 'hour';
    _modes = (row['service_modes'] as List? ?? ['online'])
        .whereType<String>()
        .toSet();
  }

  @override
  void dispose() {
    _title.dispose();
    _description.dispose();
    _price.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      DropdownButtonFormField<int>(
        initialValue: widget.categories.any((row) => row['id'] == _category)
            ? _category
            : null,
        isExpanded: true,
        decoration: const InputDecoration(labelText: '技能分类'),
        items: [
          for (final row in widget.categories)
            DropdownMenuItem(
              value: row['id'] as int,
              child: Text(str(row, 'label'), overflow: TextOverflow.ellipsis),
            ),
        ],
        onChanged: (value) => setState(() => _category = value),
      ),
      const SizedBox(height: 12),
      TextField(
        controller: _title,
        maxLength: 80,
        decoration: const InputDecoration(labelText: '技能名称'),
      ),
      TextField(
        controller: _description,
        maxLength: 2000,
        maxLines: 4,
        decoration: const InputDecoration(labelText: '技能介绍'),
      ),
      TextField(
        controller: _price,
        keyboardType: TextInputType.number,
        decoration: const InputDecoration(labelText: '单价（分）'),
      ),
      const SizedBox(height: 12),
      DropdownButtonFormField<String>(
        initialValue: _unit,
        decoration: const InputDecoration(labelText: '单位'),
        items: [
          for (final unit in ['hour', 'session', 'day'])
            DropdownMenuItem(value: unit, child: Text(localized(unit))),
        ],
        onChanged: (value) {
          if (value != null) setState(() => _unit = value);
        },
      ),
      const SectionHeading('服务方式'),
      Wrap(
        spacing: 8,
        children: [
          for (final mode in ['online', 'onsite', 'at_store'])
            FilterChip(
              label: Text(localized(mode)),
              selected: _modes.contains(mode),
              onSelected: (selected) => setState(() {
                if (selected) {
                  _modes.add(mode);
                } else {
                  _modes.remove(mode);
                }
              }),
            ),
        ],
      ),
      const SizedBox(height: 12),
      SubmitButton('提交技能审核', () async {
        final price = int.tryParse(_price.text.trim());
        if (_category == null ||
            _title.text.trim().isEmpty ||
            _description.text.trim().isEmpty ||
            price == null ||
            price <= 0 ||
            price > 9007199254740991 ||
            _modes.isEmpty) {
          throw const ApiException('请填写完整技能资料和有效价格');
        }
        final api = ref.read(apiProvider);
        final data = {
          'category_id': _category,
          'title': _title.text.trim(),
          'description': _description.text.trim(),
          'price': price,
          'price_unit': _unit,
          'service_modes': _modes.toList(),
        };
        if (widget.row == null) {
          await api.post('/me/skills', data);
        } else {
          await api.put('/me/skills/${widget.row!['id']}', data);
        }
        if (context.mounted) Navigator.pop(context);
      }),
    ],
  );
}

class SettingsPage extends ConsumerWidget {
  const SettingsPage({super.key});
  static const settings = {
    'notify_order': '订单通知',
    'notify_message': '消息通知',
    'notify_interaction': '互动通知',
    'notify_marketing': '运营通知',
    'hide_from_nearby': '从附近隐藏',
    'hide_visit_trace': '隐藏访问痕迹',
    'allow_stranger_msg': '允许陌生人消息',
    'record_profile_visits': '记录我的访客',
  };

  @override
  Widget build(BuildContext context, WidgetRef ref) => LoadedPage(
    title: '设置',
    load: (api) => api.get('/me/settings'),
    builder: (context, data, reload) => [
      for (final setting in settings.entries)
        SwitchListTile(
          title: Text(setting.value),
          value: data[setting.key] == true,
          onChanged: (value) async {
            try {
              await ref.read(apiProvider).put('/me/settings', {
                setting.key: value,
              });
              if (context.mounted) reload();
            } catch (error) {
              if (context.mounted) toast(context, error);
            }
          },
        ),
      if (ref.read(devicePushProvider).supported) ...[
        SubmitButton('授权此设备接收推送', () async {
          final user = ref.read(sessionProvider)?.id;
          if (user == null) return;
          await ref
              .read(devicePushProvider)
              .enable(ref.read(apiProvider), user);
          if (context.mounted) toast(context, '设备已绑定，请在系统设置允许通知');
        }),
        SubmitButton('停止此设备推送', () async {
          await ref.read(devicePushProvider).disable();
          if (context.mounted) toast(context, '此设备推送已关闭');
        }, outlined: true),
      ],
      ListTile(
        title: const Text('黑名单'),
        trailing: const Icon(Icons.chevron_right),
        onTap: () => openPage(
          context,
          const SocialList(title: '黑名单', path: '/me/blocks', blocked: true),
        ),
      ),
      const Divider(),
      ListTile(
        title: const Text('个人信息收集清单'),
        trailing: const Icon(Icons.chevron_right),
        onTap: () => openPage(context, const PersonalInfoListPage()),
      ),
      ListTile(
        title: const Text('第三方 SDK 共享清单'),
        trailing: const Icon(Icons.chevron_right),
        onTap: () => openPage(context, const ThirdPartySdkListPage()),
      ),
      for (final entry in const {'expert': '达人服务协议', 'coin': '虚拟币规则'}.entries)
        ListTile(
          title: Text(entry.value),
          trailing: const Icon(Icons.chevron_right),
          onTap: () => openPage(
            context,
            AgreementSummaryPage(type: entry.key, title: entry.value),
          ),
        ),
      ListTile(
        title: const Text('用户协议'),
        trailing: const Icon(Icons.chevron_right),
        onTap: () => openPage(
          context,
          const AgreementSummaryPage(type: 'user', title: '用户协议'),
        ),
      ),
      ListTile(
        title: const Text('隐私政策'),
        trailing: const Icon(Icons.chevron_right),
        onTap: () => openPage(
          context,
          const AgreementSummaryPage(type: 'privacy', title: '隐私政策'),
        ),
      ),
      ListTile(
        title: const Text('检查更新'),
        subtitle: Text('当前构建号 $appBuildNumber'),
        trailing: const Icon(Icons.chevron_right),
        onTap: () async {
          final info = await fetchAppVersion(ref.read(apiProvider));
          if (!context.mounted) return;
          if (info == null) {
            toast(context, '暂无法检查更新，请稍后重试');
            return;
          }
          if (!info.updateAvailable) {
            toast(context, '当前已是最新版本');
            return;
          }
          await showVersionUpdateDialog(context, info);
        },
      ),
      ListTile(
        leading: Icon(
          Icons.delete_forever_outlined,
          color: Theme.of(context).colorScheme.error,
        ),
        title: Text(
          '账号注销',
          style: TextStyle(color: Theme.of(context).colorScheme.error),
        ),
        subtitle: const Text('7 天冷静期后永久匿名化清除账号'),
        trailing: const Icon(Icons.chevron_right),
        onTap: () => openPage(context, const AccountDeletionPage()),
      ),
    ],
  );
}
