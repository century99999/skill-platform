import 'package:flutter/services.dart' show SystemUiOverlayStyle;
import 'package:material_ui/material_ui.dart';

const brand = Color(0xff006b58);
const ink = Color(0xff192d2a);
const priceStyle = TextStyle(
  color: Color(0xffbf4429),
  fontSize: 18,
  fontWeight: FontWeight.w800,
);

class PhotoBackground extends StatelessWidget {
  const PhotoBackground({super.key, required this.child});
  final Widget child;

  @override
  Widget build(BuildContext context) => Stack(
    fit: StackFit.expand,
    children: [
      Image.asset(
        'assets/images/login-portrait.jpg',
        fit: BoxFit.cover,
        alignment: const Alignment(0, -0.65),
        excludeFromSemantics: true,
      ),
      const DecoratedBox(
        decoration: BoxDecoration(
          gradient: LinearGradient(
            begin: Alignment.topCenter,
            end: Alignment.bottomCenter,
            colors: [Color(0x70352126), Color(0x00352126), Color(0x59352126)],
            stops: [0, 0.29, 1],
          ),
        ),
      ),
      child,
    ],
  );
}

ThemeData platformTheme() {
  final colors = ColorScheme.fromSeed(seedColor: brand).copyWith(
    primary: brand,
    onSurface: ink,
    surface: const Color(0xfffffdfb),
    primaryContainer: const Color(0xffd2f5e9),
  );
  const fieldShape = OutlineInputBorder(
    borderRadius: BorderRadius.all(Radius.circular(16)),
    borderSide: BorderSide(color: Color(0x2400473c)),
  );
  return ThemeData(
    colorScheme: colors,
    scaffoldBackgroundColor: const Color(0xb8fbf9f6),
    appBarTheme: const AppBarTheme(
      backgroundColor: Colors.transparent,
      surfaceTintColor: Colors.transparent,
      scrolledUnderElevation: 0,
      centerTitle: false,
      systemOverlayStyle: SystemUiOverlayStyle.dark,
      titleTextStyle: TextStyle(
        fontSize: 22,
        fontWeight: FontWeight.w800,
        color: ink,
      ),
    ),
    navigationBarTheme: NavigationBarThemeData(
      height: 68,
      backgroundColor: const Color(0xfafffdfb),
      surfaceTintColor: Colors.transparent,
      indicatorColor: colors.primaryContainer,
      indicatorShape: const StadiumBorder(),
      labelTextStyle: WidgetStateProperty.resolveWith((states) {
        final active = states.contains(WidgetState.selected);
        return TextStyle(
          fontSize: 12,
          fontWeight: active ? FontWeight.w700 : FontWeight.w500,
          color: active ? brand : const Color(0xff566561),
        );
      }),
    ),
    cardTheme: const CardThemeData(
      elevation: 0,
      color: Color(0xedffffff),
      margin: EdgeInsets.only(bottom: 10),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.all(Radius.circular(18)),
      ),
    ),
    inputDecorationTheme: const InputDecorationTheme(
      filled: true,
      fillColor: Color(0xebffffff),
      border: fieldShape,
      enabledBorder: fieldShape,
      focusedBorder: OutlineInputBorder(
        borderRadius: BorderRadius.all(Radius.circular(16)),
        borderSide: BorderSide(color: brand, width: 1.5),
      ),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: OutlinedButton.styleFrom(
        backgroundColor: const Color(0xedffffff),
        minimumSize: const Size(64, 46),
      ),
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(
        minimumSize: const Size(64, 48),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
        textStyle: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
      ),
    ),
    segmentedButtonTheme: SegmentedButtonThemeData(
      style: SegmentedButton.styleFrom(
        backgroundColor: const Color(0xd9ffffff),
        selectedBackgroundColor: brand,
        selectedForegroundColor: Colors.white,
        side: BorderSide.none,
      ),
    ),
  );
}
