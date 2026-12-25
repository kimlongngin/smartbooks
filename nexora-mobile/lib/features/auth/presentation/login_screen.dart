import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../core/config/app_config.dart';
import '../../../core/l10n/app_strings.dart';
import '../../../core/network/api_client.dart';
import '../../../core/storage/secure_storage.dart';
import '../../../core/theme/app_theme.dart';
import 'auth_provider.dart';

class LoginScreen extends ConsumerStatefulWidget {
  const LoginScreen({super.key});

  @override
  ConsumerState<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends ConsumerState<LoginScreen> {
  final _formKey = GlobalKey<FormState>();
  final _emailCtrl = TextEditingController();
  final _passwordCtrl = TextEditingController();
  final _apiUrlCtrl = TextEditingController(text: AppConfig.defaultApiBaseUrl);
  bool _obscure = true;
  bool _showServerSettings = false;
  bool _testingConn = false;
  bool? _connOk;

  @override
  void initState() {
    super.initState();
    _loadSavedUrl();
  }

  Future<void> _loadSavedUrl() async {
    final saved = await ref.read(secureStorageProvider).getApiBaseUrl();
    if (saved != null && saved.isNotEmpty && mounted) {
      _apiUrlCtrl.text = saved;
    }
  }

  @override
  void dispose() {
    _emailCtrl.dispose();
    _passwordCtrl.dispose();
    _apiUrlCtrl.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (!_formKey.currentState!.validate()) return;
    final normalized = AppConfig.normalizeApiBaseUrl(_apiUrlCtrl.text);
    _apiUrlCtrl.text = normalized;
    await ref.read(apiClientProvider).setBaseUrl(normalized);
    await ref.read(authProvider.notifier).login(
          _emailCtrl.text,
          _passwordCtrl.text,
        );
  }

  Future<void> _testConnection() async {
    setState(() {
      _testingConn = true;
      _connOk = null;
    });
    final normalized = AppConfig.normalizeApiBaseUrl(_apiUrlCtrl.text);
    _apiUrlCtrl.text = normalized;
    await ref.read(apiClientProvider).setBaseUrl(normalized);
    final ok = await ref.read(apiClientProvider).testConnection(normalized);
    if (mounted) {
      setState(() {
        _testingConn = false;
        _connOk = ok;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final auth = ref.watch(authProvider);
    final isLoading = auth.status == AuthStatus.loading;
    final isDark = Theme.of(context).brightness == Brightness.dark;

    return Scaffold(
      body: SingleChildScrollView(
        child: Column(
          children: [
            // Premium Gradient Hero Header
            Container(
              width: double.infinity,
              decoration: const BoxDecoration(
                gradient: NexoraColors.brandGradient,
                borderRadius: BorderRadius.vertical(bottom: Radius.circular(32)),
              ),
              child: SafeArea(
                bottom: false,
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(24, 14, 24, 48),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                        children: [
                          Container(
                            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
                            decoration: BoxDecoration(
                              color: Colors.white.withValues(alpha: 0.14),
                              borderRadius: BorderRadius.circular(20),
                            ),
                            child: const Row(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                Icon(Icons.verified_user_outlined, color: Colors.white, size: 14),
                                SizedBox(width: 5),
                                Text(
                                  'Enterprise Mobile',
                                  style: TextStyle(color: Colors.white, fontSize: 11.5, fontWeight: FontWeight.w600),
                                ),
                              ],
                            ),
                          ),
                          Container(
                            decoration: BoxDecoration(
                              color: Colors.white.withValues(alpha: 0.14),
                              borderRadius: BorderRadius.circular(12),
                            ),
                            child: Row(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                _LangButton(
                                  label: 'EN',
                                  active: ref.watch(localeProvider).languageCode == 'en',
                                  onTap: () => ref.read(localeProvider.notifier).state = const Locale('en'),
                                ),
                                _LangButton(
                                  label: 'ខ្មែរ',
                                  active: ref.watch(localeProvider).languageCode == 'km',
                                  onTap: () => ref.read(localeProvider.notifier).state = const Locale('km'),
                                ),
                              ],
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 28),
                      Container(
                        width: 58,
                        height: 58,
                        decoration: BoxDecoration(
                          color: Colors.white.withValues(alpha: 0.16),
                          borderRadius: BorderRadius.circular(16),
                          border: Border.all(color: Colors.white.withValues(alpha: 0.28)),
                        ),
                        child: const Icon(Icons.hub_rounded, color: Colors.white, size: 32),
                      ),
                      const SizedBox(height: 16),
                      Text(
                        s.appTitle,
                        style: const TextStyle(
                          color: Colors.white,
                          fontSize: 28,
                          fontWeight: FontWeight.w800,
                          letterSpacing: -0.4,
                        ),
                      ),
                      const SizedBox(height: 6),
                      Text(
                        s.loginSubtitle,
                        style: TextStyle(
                          color: Colors.white.withValues(alpha: 0.82),
                          fontSize: 14,
                          height: 1.4,
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),

            // Elevated Overlapping Login Card
            Transform.translate(
              offset: const Offset(0, -24),
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 20),
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 440),
                  child: Container(
                    padding: const EdgeInsets.all(22),
                    decoration: BoxDecoration(
                      color: isDark ? NexoraColors.navyLight : Colors.white,
                      borderRadius: BorderRadius.circular(24),
                      border: Border.all(
                        color: isDark ? NexoraColors.borderDark : NexoraColors.borderLight,
                      ),
                      boxShadow: [
                        BoxShadow(
                          color: Colors.black.withValues(alpha: isDark ? 0.3 : 0.06),
                          blurRadius: 24,
                          offset: const Offset(0, 10),
                        ),
                      ],
                    ),
                    child: Form(
                      key: _formKey,
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          if (auth.error != null) ...[
                            Container(
                              padding: const EdgeInsets.all(12),
                              decoration: BoxDecoration(
                                color: NexoraColors.danger.withValues(alpha: 0.1),
                                borderRadius: BorderRadius.circular(12),
                                border: Border.all(color: NexoraColors.danger.withValues(alpha: 0.3)),
                              ),
                              child: Row(
                                children: [
                                  const Icon(Icons.error_outline, color: NexoraColors.danger, size: 20),
                                  const SizedBox(width: 8),
                                  Expanded(
                                    child: Text(
                                      auth.error!,
                                      style: const TextStyle(color: NexoraColors.danger, fontSize: 13),
                                    ),
                                  ),
                                ],
                              ),
                            ),
                            const SizedBox(height: 16),
                          ],
                          TextFormField(
                            controller: _emailCtrl,
                            keyboardType: TextInputType.emailAddress,
                            textInputAction: TextInputAction.next,
                            decoration: InputDecoration(
                              labelText: s.emailLabel,
                              prefixIcon: const Icon(Icons.email_outlined),
                            ),
                            validator: (v) =>
                                (v == null || !v.contains('@')) ? 'Enter a valid email' : null,
                          ),
                          const SizedBox(height: 14),
                          TextFormField(
                            controller: _passwordCtrl,
                            obscureText: _obscure,
                            textInputAction: TextInputAction.done,
                            onFieldSubmitted: (_) => _submit(),
                            decoration: InputDecoration(
                              labelText: s.passwordLabel,
                              prefixIcon: const Icon(Icons.lock_outline),
                              suffixIcon: IconButton(
                                onPressed: () => setState(() => _obscure = !_obscure),
                                icon: Icon(_obscure ? Icons.visibility_off : Icons.visibility),
                              ),
                            ),
                            validator: (v) =>
                                (v == null || v.length < 4) ? 'Enter your password' : null,
                          ),
                          const SizedBox(height: 12),
                          InkWell(
                            borderRadius: BorderRadius.circular(10),
                            onTap: () => setState(() => _showServerSettings = !_showServerSettings),
                            child: Padding(
                              padding: const EdgeInsets.symmetric(vertical: 6, horizontal: 4),
                              child: Row(
                                children: [
                                  Icon(
                                    Icons.wifi_tethering,
                                    size: 16,
                                    color: _connOk == true
                                        ? NexoraColors.success
                                        : _connOk == false
                                            ? NexoraColors.danger
                                            : NexoraColors.primaryBlue,
                                  ),
                                  const SizedBox(width: 6),
                                  Expanded(
                                    child: Text(
                                      s.serverUrl,
                                      style: const TextStyle(
                                        fontSize: 13,
                                        fontWeight: FontWeight.w600,
                                        color: NexoraColors.primaryBlue,
                                      ),
                                    ),
                                  ),
                                  Icon(
                                    _showServerSettings ? Icons.expand_less : Icons.expand_more,
                                    size: 18,
                                    color: NexoraColors.mutedText,
                                  ),
                                ],
                              ),
                            ),
                          ),
                          if (_showServerSettings) ...[
                            const SizedBox(height: 8),
                            TextFormField(
                              controller: _apiUrlCtrl,
                              decoration: InputDecoration(
                                labelText: s.serverUrl,
                                hintText: '192.168.1.4',
                                helperText: _connOk == true
                                    ? 'Connected to AutoBooks server!'
                                    : _connOk == false
                                        ? 'Server unreachable — check Wi-Fi IP'
                                        : 'Enter Wi-Fi IP (e.g. 192.168.1.4) or full URL',
                                prefixIcon: const Icon(Icons.wifi),
                                suffixIcon: IconButton(
                                  tooltip: 'Test Connection',
                                  onPressed: _testingConn ? null : _testConnection,
                                  icon: _testingConn
                                      ? const SizedBox(
                                          width: 18,
                                          height: 18,
                                          child: CircularProgressIndicator(strokeWidth: 2),
                                        )
                                      : Icon(
                                          _connOk == true
                                              ? Icons.check_circle
                                              : _connOk == false
                                                  ? Icons.cancel
                                                  : Icons.network_check,
                                          color: _connOk == true
                                              ? NexoraColors.success
                                              : _connOk == false
                                                  ? NexoraColors.danger
                                                  : NexoraColors.primaryBlue,
                                        ),
                                ),
                              ),
                            ),
                          ],
                          const SizedBox(height: 20),
                          FilledButton(
                            style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(52)),
                            onPressed: isLoading ? null : _submit,
                            child: isLoading
                                ? const SizedBox(
                                    width: 22,
                                    height: 22,
                                    child: CircularProgressIndicator(
                                      strokeWidth: 2.2,
                                      color: Colors.white,
                                    ),
                                  )
                                : Row(
                                    mainAxisAlignment: MainAxisAlignment.center,
                                    children: [
                                      Text(s.signIn),
                                      const SizedBox(width: 8),
                                      const Icon(Icons.arrow_forward_rounded, size: 18),
                                    ],
                                  ),
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _LangButton extends StatelessWidget {
  final String label;
  final bool active;
  final VoidCallback onTap;

  const _LangButton({required this.label, required this.active, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: onTap,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
        decoration: BoxDecoration(
          color: active ? Colors.white : Colors.transparent,
          borderRadius: BorderRadius.circular(10),
        ),
        child: Text(
          label,
          style: TextStyle(
            fontSize: 12,
            fontWeight: FontWeight.w700,
            color: active ? NexoraColors.navy : Colors.white,
          ),
        ),
      ),
    );
  }
}
