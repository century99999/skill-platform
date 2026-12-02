import 'dart:math';

String syntheticCard(Random random) {
  final day = (random.nextInt(27) + 1).toString().padLeft(2, '0');
  final serial = random.nextInt(1000).toString().padLeft(3, '0');
  final base = '990000199601$day$serial';
  const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  var checksum = 0;
  for (var i = 0; i < base.length; i++) {
    checksum += int.parse(base[i]) * weights[i];
  }
  return base + '10X98765432'[checksum % 11];
}
