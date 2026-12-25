import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:local_auth/local_auth.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../../../core/network/api_client.dart';
import '../../../core/storage/secure_storage.dart';
import '../data/auth_repository.dart';
import '../domain/auth_models.dart';

/// offline: signed in, but the server could not be reached at start-up. The session is kept; the user retries.
enum AuthStatus { initial, loading, authenticated, unauthenticated, offline }

class AuthState {
  final AuthStatus status;
  final MobileBootstrap? bootstrap;
  final String? error;

  const AuthState({
    this.status = AuthStatus.initial,
    this.bootstrap,
    this.error,
  });

  bool get isAuthenticated => status == AuthStatus.authenticated && bootstrap != null;

  AuthState copyWith({
    AuthStatus? status,
    MobileBootstrap? bootstrap,
    String? error,
  }) {
    return AuthState(
      status: status ?? this.status,
      bootstrap: bootstrap ?? this.bootstrap,
      error: error,
    );
  }
}

class AuthNotifier extends StateNotifier<AuthState> {
  final AuthRepository _repo;
  final SecureStorageService _storage;
  final LocalAuthentication _localAuth = LocalAuthentication();

  AuthNotifier(this._repo, this._storage, ApiClient api) : super(const AuthState()) {
    api.onUnauthorized = sessionExpired;
    restoreSession();
  }

  Future<void> restoreSession({bool askBiometric = true}) async {
    final token = await _storage.getAccessToken();
    if (token == null || token.isEmpty) {
      state = const AuthState(status: AuthStatus.unauthenticated);
      return;
    }

    if (askBiometric && await _storage.isBiometricEnabled()) {
      try {
        final canCheck = await _localAuth.canCheckBiometrics;
        if (canCheck) {
          final passed = await _localAuth.authenticate(
            localizedReason: 'Authenticate to unlock AutoBooks',
          );
          if (!passed) {
            state = const AuthState(status: AuthStatus.unauthenticated);
            return;
          }
        }
      } catch (_) {}
    }

    state = state.copyWith(status: AuthStatus.loading, error: null);
    try {
      final boot = await _repo.fetchBootstrap();
      state = AuthState(status: AuthStatus.authenticated, bootstrap: boot);
    } on ApiException catch (e) {
      if (e.isUnauthorized) {
        // The token was revoked or expired: only then sign out.
        await _storage.clearSession();
        state = AuthState(status: AuthStatus.unauthenticated, error: e.message);
      } else {
        state = AuthState(status: AuthStatus.offline, error: e.message);
      }
    } catch (e) {
      state = AuthState(status: AuthStatus.offline, error: e.toString());
    }
  }

  /// Reload roles and permissions (pull-to-refresh, after an admin changes access).
  Future<void> refreshBootstrap() async {
    try {
      final boot = await _repo.fetchBootstrap();
      state = AuthState(status: AuthStatus.authenticated, bootstrap: boot);
    } catch (_) {
      // Keep the current workspace; screens show their own errors.
    }
  }

  Future<bool> login(String email, String password) async {
    state = state.copyWith(status: AuthStatus.loading, error: null);
    try {
      final boot = await _repo.login(email: email, password: password);
      state = AuthState(status: AuthStatus.authenticated, bootstrap: boot);
      return true;
    } catch (e) {
      state = AuthState(status: AuthStatus.unauthenticated, error: e.toString());
      return false;
    }
  }

  Future<void> switchCompany(String companyId) async {
    final previous = state.bootstrap;
    state = state.copyWith(status: AuthStatus.loading, error: null);
    try {
      final boot = await _repo.switchCompany(companyId);
      state = AuthState(status: AuthStatus.authenticated, bootstrap: boot);
    } catch (e) {
      if (previous?.activeCompanyId != null) {
        await _storage.saveCompanyId(previous!.activeCompanyId!);
      }
      state = AuthState(status: AuthStatus.authenticated, bootstrap: previous, error: e.toString());
    }
  }

  void sessionExpired() {
    if (state.status == AuthStatus.unauthenticated) return;
    _storage.clearSession();
    state = const AuthState(
      status: AuthStatus.unauthenticated,
      error: 'Your session has ended. Please sign in again.',
    );
  }

  Future<void> logout() async {
    await _repo.logout();
    state = const AuthState(status: AuthStatus.unauthenticated);
  }
}

final authProvider = StateNotifierProvider<AuthNotifier, AuthState>((ref) {
  return AuthNotifier(
    ref.watch(authRepositoryProvider),
    ref.watch(secureStorageProvider),
    ref.watch(apiClientProvider),
  );
});

// ───────────────────────── Active workspace (persona) ─────────────────────────

class PersonaChoice extends StateNotifier<String?> {
  static const _key = 'nexora_active_persona';
  PersonaChoice() : super(null) {
    _load();
  }

  Future<void> _load() async {
    final prefs = await SharedPreferences.getInstance();
    final saved = prefs.getString(_key);
    if (mounted && saved != null && state == null) state = saved;
  }

  Future<void> choose(Persona p) async {
    state = p.code;
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_key, p.code);
  }
}

final personaChoiceProvider = StateNotifierProvider<PersonaChoice, String?>((ref) => PersonaChoice());

/// The workspace the app shows now: the person's last choice if they still hold it, else their default.
final activePersonaProvider = Provider<Persona?>((ref) {
  final perms = ref.watch(authProvider.select((a) => a.bootstrap?.permissions));
  if (perms == null) return null;
  final chosen = Persona.fromCode(ref.watch(personaChoiceProvider));
  if (chosen != null && perms.has(chosen)) return chosen;
  if (perms.primaryPersona != null && perms.has(perms.primaryPersona!)) return perms.primaryPersona;
  return perms.personas.isNotEmpty ? perms.personas.first : null;
});

// ───────────────────────── Company-scoped data ─────────────────────────

final activeCompanyIdProvider = Provider<String?>((ref) => ref.watch(authProvider.select((a) => a.bootstrap?.activeCompanyId)));

/// The API client for data providers: they reload when the user switches company, so one company's numbers
/// never show under another's name.
ApiClient scopedApi(Ref ref) {
  ref.watch(activeCompanyIdProvider);
  return ref.watch(apiClientProvider);
}
