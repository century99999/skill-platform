import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:skill_platform/main.dart';

void main() {
  testWidgets('mobile shell starts at the SMS sign-in form', (tester) async {
    await tester.pumpWidget(const ProviderScope(child: SkillPlatform()));
    await tester.pumpAndSettle();
    expect(find.text('手机号'), findsOneWidget);
    expect(find.text('验证码登录'), findsOneWidget);
  });
}
