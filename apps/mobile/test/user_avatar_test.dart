import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:skill_platform/api.dart';
import 'package:skill_platform/user_avatar.dart';

void main() {
  test('portrait references stay inside the two bundled atlases', () {
    for (var i = 0; i < 32; i++) {
      expect(demoPortraitIndex('asset://demo-avatar/$i'), i);
    }
    for (final invalid in [
      '',
      'asset://demo-avatar/32',
      'asset://demo-avatar/-1',
      'asset://demo-avatar/1.png',
      'https://example.org/a.jpg',
    ]) {
      expect(demoPortraitIndex(invalid), isNull);
    }
  });
  testWidgets(
    'only Mock profiles with known portrait IDs use the local artwork',
    (tester) async {
      await tester.pumpWidget(
        const MaterialApp(
          home: Scaffold(
            body: Row(
              children: [
                UserAvatar({'avatar_url': 'asset://demo-avatar/0'}),
                UserAvatar({'avatar_url': 'asset://demo-avatar/15'}),
                UserAvatar({'avatar_url': 'asset://demo-avatar/16'}),
                UserAvatar({'avatar_url': 'asset://demo-avatar/31'}),
                UserAvatar({}),
              ],
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(
        find.byIcon(Icons.person_outline),
        findsNWidgets(demoMode ? 1 : 5),
      );
      if (demoMode) {
        expect(find.byType(Image), findsNWidgets(4));
        final cells = tester.widgetList<FractionallySizedBox>(
          find.descendant(
            of: find.byType(UserAvatar),
            matching: find.byType(FractionallySizedBox),
          ),
        );
        expect(cells.map((cell) => cell.alignment), [
          Alignment.topLeft,
          Alignment.bottomRight,
          Alignment.topLeft,
          Alignment.bottomRight,
        ]);
        final images = tester.widgetList<Image>(find.byType(Image));
        expect(images.map((i) => (i.image as AssetImage).assetName), [
          for (final sheet in [0, 0, 1, 1]) 'assets/demo/portraits-$sheet.png',
        ]);
      } else {
        expect(find.byType(Image), findsNothing);
      }
    },
  );
}
