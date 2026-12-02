import 'dart:math';

import 'package:flutter_test/flutter_test.dart';
import 'package:skill_platform/api.dart';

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

void main() {
  test('Dart client completes the order and review lifecycle against the development API', () async {
    final random = Random.secure();
    final clients = <SkillApi>[];
    addTearDown(() {
      for (final client in clients) {
        client.close();
      }
    });

    Future<SkillApi> account(String nickname) async {
      Session? session;
      final api = SkillApi(
        credentials: () => session,
        change: (value) => session = value,
      );
      clients.add(api);
      final phone = '199${(random.nextInt(90000000) + 10000000)}';
      await api.call(
        'POST',
        '/auth/sms-code',
        authenticated: false,
        data: {'phone': phone, 'scene': 'login'},
      );
      await api.login(phone, '123456');
      expect(
        (await api.post('/account/profile/init', {
          'nickname': nickname,
          'gender': 0,
        }))['profile_initialized'],
        true,
      );
      final identity = await api.post('/identity/face/start', {
        'real_name': nickname,
        'id_card': syntheticCard(random),
      });
      final result = await api.post('/identity/face/finish', {
        'biz_token': identity['biz_token'],
      });
      expect(result['status'], 'passed');
      return api;
    }

    final buyer = await account('移动端验收买家');
    final expert = await account('移动端验收达人');
    final categories = records(await expert.call('GET', '/categories'));
    final photography = [
      for (final root in categories) ...records(root['children']),
      ...categories,
    ].firstWhere((category) => category['name'] == '摄影服务');
    final skill = await expert.post('/me/skills', {
      'title': 'M8 移动端开发验收',
      'description': '本地模拟交易验收技能',
      'category_id': photography['id'],
      'price': 1999,
      'price_unit': 'hour',
      'service_modes': ['online'],
    });
    final skillId = str(skill, 'id');
    await expert.call(
      'POST',
      '/dev/skills/$skillId/review',
      development: true,
      data: {'decision': 'pass'},
    );
    expect((await buyer.get('/skills/$skillId'))['id'], skillId);
    final payload = {
      'skill_id': skillId,
      'quantity': 1,
      'service_mode': 'online',
      'service_start_at': DateTime.now()
          .toUtc()
          .add(const Duration(hours: 2))
          .toIso8601String(),
    };
    expect((await buyer.post('/orders/quote', payload))['total_amount'], 1999);
    final order = await buyer.post('/orders', payload, buyer.key());
    final orderId = str(order, 'id');
    final payment = await buyer.post('/orders/$orderId/pay', {
      'channel': 'wechat',
    }, buyer.key());
    await buyer.call(
      'POST',
      "/dev/payments/${str(payment, 'payment_id')}/succeed",
      development: true,
    );
    expect(
      (await expert.post('/orders/$orderId/accept'))['status'],
      'accepted',
    );
    expect(
      (await expert.post('/orders/$orderId/checkin'))['status'],
      'in_service',
    );
    expect(
      (await expert.post('/orders/$orderId/finish'))['status'],
      'pending_confirm',
    );
    expect(
      (await buyer.post('/orders/$orderId/confirm'))['status'],
      'completed',
    );
    await buyer.post('/orders/$orderId/review', {
      'rating': 5,
      'content': '开发验收完成',
    });
    final detail = await buyer.get('/orders/$orderId');
    expect(object(detail['review'])['rating'], 5);
    expect((await expert.get('/me/wallet'))['balance'], 1600);
    await buyer.logout();
    await expert.logout();
  }, skip: !demoMode || !const bool.fromEnvironment('M8_SMOKE'));
}
