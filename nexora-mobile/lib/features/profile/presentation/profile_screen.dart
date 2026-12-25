import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../../core/l10n/app_strings.dart';
import '../../../core/network/api_client.dart';
import '../../../core/storage/secure_storage.dart';
import '../../../core/theme/app_theme.dart';
import '../../../core/widgets/ui.dart';
import '../../auth/domain/auth_models.dart';
import '../../auth/presentation/auth_provider.dart';

class ProfileScreen extends ConsumerStatefulWidget {
  const ProfileScreen({super.key});

  @override
  ConsumerState<ProfileScreen> createState() => _ProfileScreenState();
}

class _ProfileScreenState extends ConsumerState<ProfileScreen> {
  bool _biometric = false;
  bool _syncing = false;
  List<OfflineDraftItem> _queue = [];

  @override
  void initState() {
    super.initState();
    _loadPrefs();
  }

  Future<void> _loadPrefs() async {
    final bio = await ref.read(secureStorageProvider).isBiometricEnabled();
    final q = await ref.read(offlineQueueProvider).list();
    if (mounted) {
      setState(() {
        _biometric = bio;
        _queue = q;
      });
    }
  }

  /// Sends sales saved offline. Each keeps the key it was made with, so a sale that did reach the server before the
  /// connection dropped is not booked twice; each goes to the company it was made in.
  Future<void> _syncOfflineQueue() async {
    if (_syncing) return;
    setState(() => _syncing = true);
    final s = AppStrings.of(ref);
    final queue = ref.read(offlineQueueProvider);
    final api = ref.read(apiClientProvider);
    var synced = 0;
    final problems = <String>[];
    for (final item in List<OfflineDraftItem>.from(_queue)) {
      try {
        if (item.type == 'DRAFT_ORDER') {
          final body = Map<String, dynamic>.from(item.payload);
          final companyId = body.remove('companyId')?.toString();
          body['idempotencyKey'] ??= item.idempotencyKey;
          await api.postJson(
            '/commerce/pos/checkout',
            data: body,
            headers: companyId == null || companyId.isEmpty ? null : {'X-Company-Id': companyId},
          );
        }
        await queue.remove(item.id);
        synced++;
      } on ApiException catch (e) {
        if (e.isNetwork) {
          problems.add(e.message);
          break; // still offline: try the rest later
        }
        problems.add('${item.title}: ${e.message}');
      } catch (e) {
        problems.add('${item.title}: $e');
      }
    }
    await _loadPrefs();
    if (!mounted) return;
    setState(() => _syncing = false);
    showSnack(
      context,
      problems.isEmpty
          ? s.t('Sent $synced saved sale(s)', 'បានផ្ញើការលក់ $synced')
          : '${s.t('Sent $synced. Not sent', 'បានផ្ញើ $synced។ មិនបានផ្ញើ')}: ${problems.first}',
      error: problems.isNotEmpty,
    );
  }

  Future<void> _removeQueued(OfflineDraftItem item) async {
    final s = AppStrings.of(ref);
    final ok = await confirmDialog(
      context,
      title: s.t('Delete saved sale?', 'លុបការលក់ដែលបានរក្សាទុក?'),
      message: item.title,
      confirmLabel: s.t('Delete', 'លុប'),
      cancelLabel: s.t('Cancel', 'បោះបង់'),
      danger: true,
    );
    if (!ok) return;
    await ref.read(offlineQueueProvider).remove(item.id);
    await _loadPrefs();
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final auth = ref.watch(authProvider);
    final boot = auth.bootstrap;
    final themeMode = ref.watch(themeModeProvider);
    final locale = ref.watch(localeProvider);
    final persona = ref.watch(activePersonaProvider);
    final perms = boot?.permissions;

    Widget tool(IconData icon, Color color, String title, String path) => ListTile(
          leading: Icon(icon, color: color),
          title: Text(title, style: const TextStyle(fontWeight: FontWeight.w600)),
          trailing: const Icon(Icons.chevron_right),
          onTap: () => context.push(path),
        );

    return Scaffold(
      appBar: AppBar(title: Text(s.navMore, style: const TextStyle(fontWeight: FontWeight.w800))),
      body: RefreshIndicator(
        onRefresh: () async {
          await ref.read(authProvider.notifier).refreshBootstrap();
          await _loadPrefs();
        },
        child: CenteredPageBody(
          maxWidth: 860,
          child: ListView(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 32),
          children: [
            if (boot != null)
              Container(
                padding: const EdgeInsets.all(20),
                decoration: BoxDecoration(
                  gradient: NexoraColors.brandGradient,
                  borderRadius: BorderRadius.circular(22),
                ),
                child: Row(
                  children: [
                    CircleAvatar(
                      radius: 28,
                      backgroundColor: Colors.white.withValues(alpha: 0.2),
                      child: Text(
                        boot.user.name.isNotEmpty ? boot.user.name[0].toUpperCase() : 'N',
                        style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w800, fontSize: 22),
                      ),
                    ),
                    const SizedBox(width: 14),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            boot.user.name,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(color: Colors.white, fontSize: 18, fontWeight: FontWeight.w800),
                          ),
                          Text(
                            boot.user.email,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(color: Colors.white.withValues(alpha: 0.8), fontSize: 12.5),
                          ),
                          const SizedBox(height: 8),
                          Wrap(
                            spacing: 6,
                            runSpacing: 4,
                            children: [
                              _ProfileBadge(boot.permissions.role),
                              if (persona != null) _ProfileBadge(s.personaName(persona)),
                              _ProfileBadge(boot.planName),
                            ],
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            const SizedBox(height: 16),
            if (boot != null && boot.companies.length > 1) ...[
              Card(
                child: ExpansionTile(
                  shape: const Border(),
                  leading: const Icon(Icons.business_rounded, color: NexoraColors.primaryBlue),
                  title: Text(s.switchCompany, style: const TextStyle(fontWeight: FontWeight.w700)),
                  subtitle: Text(boot.activeCompany?.name ?? ''),
                  children: [
                    for (final c in boot.companies)
                      ListTile(
                        title: Text(c.name, style: const TextStyle(fontWeight: FontWeight.w600)),
                        subtitle: Text(c.role),
                        trailing: c.id == boot.activeCompanyId ? const Icon(Icons.check_circle_rounded, color: NexoraColors.success) : null,
                        onTap: () => ref.read(authProvider.notifier).switchCompany(c.id),
                      ),
                  ],
                ),
              ),
              const SizedBox(height: 12),
            ],
            if (perms != null && perms.personas.length > 1) ...[
              SectionTitle(s.switchWorkspace),
              Card(
                child: Column(
                  children: [
                    for (final p in perms.personas)
                      ListTile(
                        leading: Icon(_personaIcon(p), color: p == persona ? NexoraColors.primaryBlue : NexoraColors.mutedText),
                        title: Text(s.personaName(p), style: TextStyle(fontWeight: p == persona ? FontWeight.w800 : FontWeight.w500)),
                        subtitle: Text(s.personaHint(p)),
                        trailing: p == persona ? const Icon(Icons.check_circle, color: NexoraColors.primaryBlue) : null,
                        onTap: () {
                          ref.read(personaChoiceProvider.notifier).choose(p);
                          context.go('/home');
                        },
                      ),
                  ],
                ),
              ),
            ],
            if (perms != null) ...[
              SectionTitle(s.t('Tools', 'ឧបករណ៍')),
              Card(
                child: Column(
                  children: [
                    tool(Icons.auto_awesome, NexoraColors.accentPurple, s.modAi, '/assistant'),
                    if (perms.has(Persona.employee) && persona != Persona.employee)
                      tool(Icons.badge_outlined, const Color(0xFF0EA5E9), s.t('My Employee Portal', 'គេហទំព័របុគ្គលិករបស់ខ្ញុំ'), '/my-portal'),
                    tool(Icons.task_alt, NexoraColors.warning, s.tasksAndApprovals, '/tasks'),
                    if (perms.isManager) tool(Icons.fact_check_outlined, NexoraColors.accentPurple, s.t('Team approvals', 'អនុម័តក្រុម'), '/approvals'),
                    if (perms.canRead('sales_commerce')) ...[
                      tool(Icons.people_alt_outlined, const Color(0xFF2563EB), s.t('Customer Center', 'មជ្ឈមណ្ឌលអតិថិជន'), '/customers'),
                      tool(Icons.local_shipping_outlined, const Color(0xFF0284C7), s.t('Deliveries', 'ដឹកជញ្ជូន'), '/deliveries'),
                      tool(Icons.table_chart_outlined, const Color(0xFF0D9488), s.t('Stock List', 'បញ្ជីស្តុក'), '/stock'),
                      tool(Icons.inventory_2_outlined, const Color(0xFFF97316), s.t('Products', 'ផលិតផល'), '/products'),
                    ],
                    if (perms.canWrite('sales_commerce') && persona != Persona.sales) tool(Icons.point_of_sale, NexoraColors.primaryBlue, s.t('Sell', 'លក់'), '/sell'),
                    if (perms.canEditStock) tool(Icons.inventory_outlined, const Color(0xFF7C3AED), s.t('Stock work', 'ការងារស្តុក'), '/stock/work'),
                    if ((perms.isManager && perms.canRead('payroll_hr')) || perms.canWrite('payroll_hr')) ...[
                      tool(Icons.how_to_reg_outlined, const Color(0xFF059669), s.t('Team attendance', 'វត្តមានក្រុម'), '/hr/attendance'),
                      tool(Icons.badge_outlined, const Color(0xFF2563EB), s.t('Employees', 'បុគ្គលិក'), '/hr/employees'),
                    ],
                    if (perms.canRead('accounting_finance')) ...[
                      tool(Icons.account_balance_wallet_outlined, const Color(0xFF4F46E5), s.t('Smart Banking', 'ធនាគារ និងហិរញ្ញវត្ថុ'), '/banking'),
                      tool(Icons.store_mall_directory_outlined, const Color(0xFFD97706), s.t('Vendor Center', 'មជ្ឈមណ្ឌលអ្នកផ្គត់ផ្គង់'), '/procurement'),
                    ],
                    if (perms.canRead('accounting_finance') && persona != Persona.accountant) tool(Icons.account_balance_outlined, NexoraColors.success, s.modAccounting, '/finance'),
                    if (perms.canModule('forms')) tool(Icons.assignment_outlined, const Color(0xFF14B8A6), s.modForms, '/forms'),
                    if (perms.isManager) ...[
                      tool(Icons.bar_chart_rounded, const Color(0xFF0EA5E9), s.modReports, '/reports'),
                      tool(Icons.admin_panel_settings_outlined, NexoraColors.danger, s.modStaffControl, '/admin/staff'),
                    ],
                  ],
                ),
              ),
              const SizedBox(height: 12),
            ],
            Card(
              child: Column(
                children: [
                  ListTile(
                    leading: const Icon(Icons.translate_rounded, color: NexoraColors.primaryBlue),
                    title: Text(s.language, style: const TextStyle(fontWeight: FontWeight.w600)),
                    trailing: SegmentedButton<String>(
                      segments: const [
                        ButtonSegment(value: 'en', label: Text('EN')),
                        ButtonSegment(value: 'km', label: Text('ខ្មែរ')),
                      ],
                      selected: {locale.languageCode},
                      onSelectionChanged: (sel) {
                        ref.read(localeProvider.notifier).state = Locale(sel.first);
                      },
                    ),
                  ),
                  const Divider(height: 1, indent: 56),
                  SwitchListTile(
                    secondary: const Icon(Icons.dark_mode_rounded, color: NexoraColors.accentPurple),
                    title: Text(s.darkMode, style: const TextStyle(fontWeight: FontWeight.w600)),
                    value: themeMode == ThemeMode.dark,
                    onChanged: (v) {
                      ref.read(themeModeProvider.notifier).state = v ? ThemeMode.dark : ThemeMode.light;
                    },
                  ),
                  const Divider(height: 1, indent: 56),
                  SwitchListTile(
                    secondary: const Icon(Icons.fingerprint_rounded, color: NexoraColors.success),
                    title: Text(s.biometricUnlock, style: const TextStyle(fontWeight: FontWeight.w600)),
                    value: _biometric,
                    onChanged: (v) async {
                      await ref.read(secureStorageProvider).setBiometricEnabled(v);
                      setState(() => _biometric = v);
                    },
                  ),
                ],
              ),
            ),
            const SizedBox(height: 12),
            Card(
              child: Column(
                children: [
                  ListTile(
                    leading: const Icon(Icons.sync_rounded, color: NexoraColors.warning),
                    title: Text(s.offlineQueue, style: const TextStyle(fontWeight: FontWeight.w600)),
                    subtitle: Text(_queue.isEmpty
                        ? s.t('Nothing waiting', 'គ្មានអ្វីរង់ចាំ')
                        : s.t('${_queue.length} sale(s) waiting to send', 'ការលក់ ${_queue.length} កំពុងរង់ចាំផ្ញើ')),
                    trailing: FilledButton(
                      style: FilledButton.styleFrom(minimumSize: const Size(92, 40)),
                      onPressed: _queue.isEmpty || _syncing ? null : _syncOfflineQueue,
                      child: _syncing
                          ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
                          : Text(s.syncNow),
                    ),
                  ),
                  for (final item in _queue)
                    ListTile(
                      dense: true,
                      contentPadding: const EdgeInsets.only(left: 72, right: 8),
                      title: Text(item.title, maxLines: 1, overflow: TextOverflow.ellipsis),
                      subtitle: Text(fmtDateTime(item.createdAt)),
                      trailing: IconButton(
                        tooltip: s.t('Delete', 'លុប'),
                        icon: const Icon(Icons.delete_outline),
                        onPressed: _syncing ? null : () => _removeQueued(item),
                      ),
                    ),
                ],
              ),
            ),
            const SizedBox(height: 22),
            OutlinedButton.icon(
              style: OutlinedButton.styleFrom(
                foregroundColor: NexoraColors.danger,
                side: const BorderSide(color: NexoraColors.danger),
                minimumSize: const Size.fromHeight(50),
              ),
              onPressed: () => ref.read(authProvider.notifier).logout(),
              icon: const Icon(Icons.logout_rounded),
              label: Text(s.logout),
            ),
          ],
        ),
        ),
      ),
    );
  }

  static IconData _personaIcon(Persona p) => switch (p) {
        Persona.owner => Icons.storefront,
        Persona.sales => Icons.sell_outlined,
        Persona.accountant => Icons.account_balance_outlined,
        Persona.employee => Icons.badge_outlined,
      };
}

class _ProfileBadge extends StatelessWidget {
  final String text;
  const _ProfileBadge(this.text);

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 3),
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.18),
        borderRadius: BorderRadius.circular(20),
      ),
      child: Text(
        text,
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: const TextStyle(color: Colors.white, fontSize: 11, fontWeight: FontWeight.w700),
      ),
    );
  }
}
