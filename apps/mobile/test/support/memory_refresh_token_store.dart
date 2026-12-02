import 'package:skill_platform/refresh_token_store.dart';

class MemoryRefreshTokenStore implements RefreshTokenStore {
  MemoryRefreshTokenStore([this.token]);
  String? token;

  @override
  Future<String?> read() async => token;

  @override
  Future<void> write(String token) async {
    this.token = token;
  }

  @override
  Future<void> clear() async {
    token = null;
  }
}
