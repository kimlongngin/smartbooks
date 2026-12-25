import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../core/network/api_client.dart';
import '../../../core/storage/secure_storage.dart';
import '../domain/auth_models.dart';

class AuthRepository {
  final ApiClient _api;
  final SecureStorageService _storage;

  AuthRepository(this._api, this._storage);

  Future<MobileBootstrap> login({
    required String email,
    required String password,
  }) async {
    final res = await _api.postJson('/mobile/auth/login', data: {
      'email': email.trim(),
      'password': password,
    });
    final token = res['accessToken']?.toString();
    if (token == null || token.isEmpty) {
      throw const ApiException('Authentication failed: missing access token.');
    }
    await _storage.saveAccessToken(token);
    final companies = res['companies'] as List? ?? [];
    if (companies.isNotEmpty) {
      final firstId = (companies.first as Map)['id']?.toString();
      if (firstId != null && firstId.isNotEmpty) {
        await _storage.saveCompanyId(firstId);
      }
    }
    return fetchBootstrap();
  }

  Future<MobileBootstrap> fetchBootstrap() async {
    final res = await _api.getJson('/mobile/bootstrap');
    final boot = MobileBootstrap.fromJson(res);
    if (boot.activeCompanyId != null && boot.activeCompanyId!.isNotEmpty) {
      await _storage.saveCompanyId(boot.activeCompanyId!);
    }
    return boot;
  }

  Future<void> refreshSession() async {
    final res = await _api.postJson('/mobile/auth/refresh');
    final token = res['accessToken']?.toString();
    if (token != null && token.isNotEmpty) {
      await _storage.saveAccessToken(token);
    }
  }

  Future<MobileBootstrap> switchCompany(String companyId) async {
    await _storage.saveCompanyId(companyId);
    return fetchBootstrap();
  }

  Future<void> logout() async {
    try {
      await _api.postJson('/mobile/auth/logout');
    } catch (_) {
      // Best-effort remote revocation; always clear local secure tokens
    }
    await _storage.clearSession();
  }
}

final authRepositoryProvider = Provider<AuthRepository>((ref) {
  return AuthRepository(
    ref.watch(apiClientProvider),
    ref.watch(secureStorageProvider),
  );
});
