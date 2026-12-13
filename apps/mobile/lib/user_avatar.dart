import 'package:material_ui/material_ui.dart';

import 'api.dart';

/// Only the local development fixtures can select a cell in a development atlas.
int? demoPortraitIndex(String url) {
  final match = RegExp(r'^asset://demo-avatar/([0-9]{1,2})$').firstMatch(url);
  if (match == null) return null;
  final index = int.parse(match[1]!);
  return index < 32 ? index : null;
}

class UserAvatar extends StatelessWidget {
  const UserAvatar(this.user, {super.key, this.radius = 25});
  final Record user;
  final double radius;

  @override
  Widget build(BuildContext context) {
    final index = demoMode ? demoPortraitIndex(str(user, 'avatar_url')) : null;
    if (index == null) {
      return CircleAvatar(
        radius: radius,
        child: const Icon(Icons.person_outline),
      );
    }
    // Both 4×4 atlases share the image cache across all list rows.
    final column = index % 4;
    final row = (index % 16) ~/ 4;
    return SizedBox.square(
      dimension: radius * 2,
      child: ClipOval(
        child: FractionallySizedBox(
          widthFactor: 4,
          heightFactor: 4,
          alignment: Alignment(column * 2 / 3 - 1, row * 2 / 3 - 1),
          child: Image.network(
            '$apiOrigin/dev/portraits/${index ~/ 16}',
            headers: const {'X-Mobile-Mode': 'mock-debug'},
            errorBuilder: (_, _, _) => const Icon(Icons.person_outline),
            excludeFromSemantics: true,
            filterQuality: FilterQuality.medium,
          ),
        ),
      ),
    );
  }
}
