import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:skill_platform/api.dart';
import 'package:skill_platform/compliance.dart';
import 'package:skill_platform/messages.dart';

import 'support/fake_session_api.dart';
import 'support/memory_refresh_token_store.dart';

void main() {
  test('only available HTTPS agreements are opened', () {
    expect(
      agreementUri({'available': true, 'url': 'https://example.org/terms'}),
      isNotNull,
    );
    for (final url in [
      'http://example.org',
      'file:///data',
      'javascript:alert(1)',
      'https://abc@example.org',
    ]) {
      expect(agreementUri({'available': true, 'url': url}), isNull);
    }
    expect(sendError(20007), contains('拉黑'));
    expect(sendError(20006), contains('拦截'));
  });
  for (final type in ['user', 'privacy', 'expert', 'coin']) {
    testWidgets('offline fallback $type', (t) async {
      String? path;
      final client = SkillApi(
        credentials: () => null,
        change: (_) {},
        tokens: MemoryRefreshTokenStore(),
        dio: fakeDio((r) async {
          path = r.path;
          throw rejected(r, 503);
        }),
      );
      final container = ProviderContainer(
        overrides: [
          privacyConsentStoreProvider.overrideWithValue(
            MemoryRefreshTokenStore(privacyConsentVersion),
          ),
          apiProvider.overrideWithValue(client),
        ],
      );
      addTearDown(client.close);
      addTearDown(container.dispose);
      await container.read(privacyConsentProvider.future);
      await t.pumpWidget(
        UncontrolledProviderScope(
          container: container,
          child: MaterialApp(
            home: AgreementSummaryPage(type: type, title: type),
          ),
        ),
      );
      await t.pumpAndSettle();
      expect(path, '/api/v1/agreements/$type');
      expect(find.text('离线摘要'), findsOneWidget);
      expect(find.text('重新获取完整协议'), findsOneWidget);
    });
  }
}
