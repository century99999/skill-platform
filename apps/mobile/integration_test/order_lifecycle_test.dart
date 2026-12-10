import 'dart:math';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:skill_platform/api.dart';
import 'package:skill_platform/compliance.dart';
import 'package:skill_platform/main.dart';
import 'package:skill_platform/refresh_token_store.dart';
import 'package:skill_platform/version_check.dart';

import '../test/support/synthetic_identity.dart';

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('the buyer and expert can complete and review a Mock order', (
    tester,
  ) async {
    expect(demoMode, isTrue, reason: 'Run with --dart-define=MOCK_MODE=true.');
    final random = Random.secure();
    final suffix = (100000 + random.nextInt(900000)).toString();
    final buyerStore = SecureRefreshTokenStore(key: 'm8.buyer.$suffix');
    final expertStore = SecureRefreshTokenStore(key: 'm8.expert.$suffix');
    final consentStore = SecureRefreshTokenStore(key: 'm106.consent.$suffix');
    addTearDown(buyerStore.clear);
    addTearDown(expertStore.clear);
    addTearDown(consentStore.clear);

    ProviderContainer account(RefreshTokenStore store) {
      final container = ProviderContainer(
        overrides: [
          privacyConsentStoreProvider.overrideWithValue(consentStore),
          appVersionCheckProvider.overrideWith((ref) async => null),
          refreshTokenStoreProvider.overrideWithValue(store),
        ],
      );
      addTearDown(container.dispose);
      return container;
    }

    final buyer = account(buyerStore);
    final expert = account(expertStore);
    final skill = '模拟器验收 $suffix';
    final review = '模拟器验收评价 $suffix';

    Future<void> show(ProviderContainer account) async {
      await tester.pumpWidget(
        UncontrolledProviderScope(
          key: ObjectKey(account),
          container: account,
          child: const SkillPlatform(),
        ),
      );
      await settle(tester);
    }

    Future<String> register(ProviderContainer account, String name) async {
      await show(account);
      if (find.text('同意并继续（确认已满 18 周岁）').evaluate().isNotEmpty) {
        await tap(tester, '同意并继续（确认已满 18 周岁）');
      }
      final number = '199${10000000 + random.nextInt(90000000)}';
      await enter(tester, '手机号', number);
      await tap(tester, '发送验证码');
      await waitFor(tester, find.text('重新发送验证码'));
      await enter(tester, '验证码', '123456');
      await tap(tester, '验证码登录');
      await waitFor(tester, find.text('完善资料'));
      await enter(tester, '昵称', name);
      await tap(tester, '保存资料');
      await tapNav(tester, '我的');
      await tap(tester, '实名认证');
      await enter(tester, '测试姓名', name);
      await enter(tester, '测试身份证号', syntheticCard(random));
      await tap(tester, '提交模拟实名');
      await waitFor(tester, find.text('职业资质'));
      await tester.tap(find.byType(BackButton));
      await settle(tester);
      return number;
    }

    await register(expert, '模拟器达人 $suffix');
    await tap(tester, '我的技能');
    await tap(tester, '发布技能');
    await tap(tester, '技能分类');
    await tap(tester, '摄影服务');
    await enter(tester, '技能名称', skill);
    await enter(tester, '技能介绍', '本地模拟订单验收');
    await enter(tester, '单价（分）', '1999');
    await tap(tester, '提交技能审核');
    await tap(tester, '模拟审核通过');
    await waitFor(tester, find.text('已上架'));

    final buyerRegisteredAt = DateTime.now();
    final buyerPhone = await register(buyer, '模拟器买家 $suffix');
    await tapNav(tester, '首页');
    await tap(tester, '搜索技能或达人');
    await enter(tester, '关键词', skill, submit: true);
    await tapWidget(
      tester,
      find.descendant(of: find.byType(ListTile), matching: find.text(skill)),
    );
    await tap(tester, '预约下单');
    await tap(tester, '获取报价');
    await visible(tester, find.text('订单实付'));
    expect(find.text('¥19.99'), findsOneWidget);
    await tap(tester, '创建订单');
    final orderText = find.textContaining(RegExp(r'^o_[0-9a-f]{32}$'));
    await waitFor(tester, orderText);
    final orderNo = tester.widget<Text>(orderText).data!;
    await tap(tester, '去支付');
    await tap(tester, '完成模拟支付');
    await waitFor(tester, find.text('待达人接单'));

    // Keep each user's own authenticated session, as on two separate phones.
    await show(expert);
    await tapNav(tester, '订单');
    await tap(tester, '我接的单');
    await tap(tester, orderNo);
    await tap(tester, '接受订单');
    await tap(tester, '开始服务 / 签到');
    await tap(tester, '标记服务完成');
    await waitFor(tester, find.text('待确认'));

    await show(buyer);
    await tapNav(tester, '订单');
    await tap(tester, orderNo);
    await tap(tester, '确认完成');
    await tap(tester, '评价服务');
    await enter(tester, '服务体验', review);
    await tap(tester, '提交评价');
    await visible(tester, find.text(review));
    expect(find.text('已完成'), findsWidgets);
    expect(find.text('5 / 5'), findsOneWidget);

    // This identifier links the UI result to the local settlement ledger.
    debugPrint('M8_ACCEPTANCE_ORDER=$orderNo');

    final original = await buyerStore.read();
    expect(original?.isNotEmpty, isTrue);
    await show(account(buyerStore));
    await tapNav(tester, '我的');
    final rotated = await buyerStore.read();
    expect(rotated != null && rotated != original, isTrue);
    await tap(tester, '账号注销');
    await enter(tester, '验证当前绑定手机号', buyerPhone);
    // Respect the backend 60-second per-phone SMS cooldown between login and deletion codes.
    final cooldownRemaining =
        const Duration(seconds: 62) - DateTime.now().difference(buyerRegisteredAt);
    if (cooldownRemaining > Duration.zero) {
      await Future<void>.delayed(cooldownRemaining);
      await settle(tester);
    }
    await tap(tester, '发送注销验证码');
    await waitFor(tester, find.text('重新发送注销验证码'));
    await enter(tester, '注销短信验证码', '123456');
    await tap(tester, '确认提交注销申请');
    await tap(tester, '确认注销');
    await waitFor(tester, find.text('验证码登录'));
    expect(await buyerStore.read(), isNull);

    await tester.pumpWidget(const SizedBox.shrink());
    await settle(tester);
  }, timeout: const Timeout(Duration(minutes: 5)));
}

Future<void> settle(WidgetTester tester) => tester.pumpAndSettle(
  const Duration(milliseconds: 125),
  EnginePhase.sendSemanticsUpdate,
  const Duration(seconds: 25),
);

Future<void> waitFor(WidgetTester tester, Finder finder) async {
  final deadline = DateTime.now().add(const Duration(seconds: 25));
  while (finder.evaluate().isEmpty && DateTime.now().isBefore(deadline)) {
    await tester.pump(const Duration(milliseconds: 150));
  }
  final headings = tester
      .widgetList<AppBar>(find.byType(AppBar))
      .map((bar) => bar.title)
      .whereType<Text>()
      .map((title) => title.data)
      .join(', ');
  expect(finder, findsWidgets, reason: 'Active app bars: $headings');
}

Future<void> visible(WidgetTester tester, Finder finder) async {
  if (finder.evaluate().isEmpty &&
      find.byType(Scrollable).evaluate().isNotEmpty) {
    await tester.scrollUntilVisible(
      finder,
      200,
      scrollable: find.byType(Scrollable).first,
      maxScrolls: 8,
    );
  }
  await waitFor(tester, finder);
  await tester.ensureVisible(finder.first);
  await settle(tester);
}

Future<void> tap(WidgetTester tester, String label) =>
    tapWidget(tester, find.text(label));

Future<void> tapWidget(WidgetTester tester, Finder finder) async {
  await settle(tester);
  await visible(tester, finder);
  await tester.tap(finder.hitTestable().first);
  await settle(tester);
}

Future<void> tapNav(WidgetTester tester, String label) async {
  final item = find.byWidgetPredicate(
    (widget) => widget is NavigationDestination && widget.label == label,
    description: 'navigation destination «$label»',
  );
  await waitFor(tester, item);
  await tester.tap(item);
  await settle(tester);
}

Future<void> enter(
  WidgetTester tester,
  String label,
  String value, {
  bool submit = false,
}) async {
  final field = find.byWidgetPredicate(
    (widget) => widget is TextField && widget.decoration?.labelText == label,
    description: 'text field «$label»',
  );
  await settle(tester);
  await visible(tester, field);
  await tester.enterText(field, value);
  if (submit) {
    await tester.testTextInput.receiveAction(TextInputAction.search);
  } else {
    FocusManager.instance.primaryFocus?.unfocus();
  }
  await settle(tester);
}
