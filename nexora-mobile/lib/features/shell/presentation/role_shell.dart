import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../../core/alerts/order_alerts.dart';
import '../../../core/l10n/app_strings.dart';
import '../../../core/theme/app_theme.dart';
import '../../auth/domain/auth_models.dart';
import '../../auth/presentation/auth_provider.dart';

class NavTab {
  final String path;
  final IconData icon;
  final IconData selectedIcon;
  final String label;
  const NavTab(this.path, this.icon, this.selectedIcon, this.label);
}

/// The bottom menu for each workspace.
List<NavTab> tabsFor(Persona persona, EffectivePermissions perms, AppStrings s) {
  final home = NavTab('/home', Icons.space_dashboard_outlined, Icons.space_dashboard, s.navHome);
  final more = NavTab('/more', Icons.menu, Icons.menu_open, s.navMore);
  final sales = perms.canRead('sales_commerce');
  switch (persona) {
    case Persona.owner:
      return [
        home,
        if (sales) NavTab('/inbox', Icons.forum_outlined, Icons.forum, s.navInbox),
        if (sales) NavTab('/orders', Icons.receipt_long_outlined, Icons.receipt_long, s.navOrders),
        NavTab('/approvals', Icons.fact_check_outlined, Icons.fact_check, s.navApprovals),
        more,
      ];
    case Persona.sales:
      return [
        home,
        NavTab('/inbox', Icons.forum_outlined, Icons.forum, s.navInbox),
        NavTab('/orders', Icons.receipt_long_outlined, Icons.receipt_long, s.navOrders),
        if (perms.canWrite('sales_commerce')) NavTab('/pos', Icons.point_of_sale_outlined, Icons.point_of_sale, s.navPos),
        more,
      ];
    case Persona.accountant:
      return [
        home,
        NavTab('/finance/receivables', Icons.request_quote_outlined, Icons.request_quote, s.navReceivables),
        NavTab('/finance/payments', Icons.payments_outlined, Icons.payments, s.navPayments),
        NavTab('/finance/close', Icons.event_available_outlined, Icons.event_available, s.navMonthEnd),
        more,
      ];
    case Persona.employee:
      return [
        home,
        NavTab('/me/attendance', Icons.schedule_outlined, Icons.schedule, s.navAttendance),
        NavTab('/me/leave', Icons.event_busy_outlined, Icons.event_busy, s.navLeave),
        NavTab('/me/payslips', Icons.account_balance_wallet_outlined, Icons.account_balance_wallet, s.navPayslips),
        more,
      ];
  }
}

/// Wraps every in-app screen. Shows the workspace's bottom menu on its tab screens; other screens opened from a tab
/// (e.g. Finance from the owner's home) show full screen with a back button.
class RoleShell extends ConsumerWidget {
  final Widget child;
  const RoleShell({super.key, required this.child});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final persona = ref.watch(activePersonaProvider);
    final perms = ref.watch(authProvider.select((a) => a.bootstrap?.permissions));
    if (persona == null || perms == null) return child;

    final tabs = tabsFor(persona, perms, s);
    // Keeps order alert sound active while the app is open (without cluttering menus with count badges).
    ref.watch(orderAlertsProvider);
    final path = GoRouterState.of(context).uri.path;
    final index = tabs.indexWhere((t) => t.path == path);
    // A screen pushed on top of a tab (e.g. Customers Owe opened from Finance) shows its back button.
    // If a screen cannot pop (e.g. a root tab or direct deep link), always keep the bottom menu visible so users can never get trapped.
    final canPop = GoRouter.of(context).canPop();
    final showNav = !canPop;

    // Tablets and landscape: clean AutoBooks left navigation rail (extended on wide tablets >= 1100px).
    final screenW = MediaQuery.sizeOf(context).width;
    if (showNav && screenW >= 700) {
      final extended = screenW >= 1100;
      return Scaffold(
        body: Row(
          children: [
            SafeArea(
              right: false,
              child: NavigationRail(
                extended: extended,
                selectedIndex: index >= 0 ? index : 0,
                onDestinationSelected: (i) => context.go(tabs[i].path),
                labelType: extended ? NavigationRailLabelType.none : NavigationRailLabelType.all,
                leading: Padding(
                  padding: const EdgeInsets.only(top: 10, bottom: 14),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Container(
                        width: 40,
                        height: 40,
                        decoration: BoxDecoration(
                          gradient: NexoraColors.blueVioletGradient,
                          borderRadius: BorderRadius.circular(13),
                        ),
                        child: const Icon(Icons.hub_rounded, color: Colors.white, size: 22),
                      ),
                      if (extended) ...[
                        const SizedBox(width: 10),
                        const Text('AutoBooks', style: TextStyle(fontSize: 17, fontWeight: FontWeight.w900)),
                      ],
                    ],
                  ),
                ),
                destinations: [
                  for (final t in tabs)
                    NavigationRailDestination(
                      icon: Icon(t.icon),
                      selectedIcon: Icon(t.selectedIcon),
                      label: Text(t.label),
                    ),
                ],
              ),
            ),
            const VerticalDivider(width: 1),
            Expanded(child: child),
          ],
        ),
      );
    }

    return Scaffold(
      body: child,
      bottomNavigationBar: showNav
          ? NavigationBar(
              selectedIndex: index >= 0 ? index : 0,
              onDestinationSelected: (i) => context.go(tabs[i].path),
              destinations: [
                for (final t in tabs)
                  NavigationDestination(
                    icon: Icon(t.icon),
                    selectedIcon: Icon(t.selectedIcon),
                    label: t.label,
                  ),
              ],
            )
          : null,
    );
  }
}

class SplashScreen extends StatelessWidget {
  const SplashScreen({super.key});

  @override
  Widget build(BuildContext context) {
    return const Scaffold(
      body: Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(Icons.hub_rounded, size: 56, color: NexoraColors.primaryBlue),
            SizedBox(height: 16),
            Text('AutoBooks', style: TextStyle(fontSize: 22, fontWeight: FontWeight.w800)),
            SizedBox(height: 24),
            CircularProgressIndicator(),
          ],
        ),
      ),
    );
  }
}

/// Signed in, but the server could not be reached. The session is kept so the user can simply retry.
class OfflineScreen extends ConsumerWidget {
  const OfflineScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final error = ref.watch(authProvider.select((a) => a.error));
    return Scaffold(
      body: SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(28),
          child: Column(
            mainAxisAlignment: MainAxisAlignment.center,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const Icon(Icons.wifi_off_rounded, size: 56, color: NexoraColors.mutedText),
              const SizedBox(height: 16),
              Text(s.t('Cannot reach AutoBooks', 'មិនអាចភ្ជាប់ទៅ AutoBooks'), textAlign: TextAlign.center, style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w800)),
              const SizedBox(height: 8),
              Text(
                error ?? s.t('Check your internet connection.', 'សូមពិនិត្យអ៊ីនធឺណិត។'),
                textAlign: TextAlign.center,
                style: const TextStyle(color: NexoraColors.mutedText),
              ),
              const SizedBox(height: 8),
              Text(s.t('You are still signed in.', 'អ្នកនៅតែបានចូល។'), textAlign: TextAlign.center, style: const TextStyle(color: NexoraColors.mutedText)),
              const SizedBox(height: 24),
              FilledButton.icon(
                onPressed: () => ref.read(authProvider.notifier).restoreSession(askBiometric: false),
                icon: const Icon(Icons.refresh),
                label: Text(s.t('Try again', 'ព្យាយាមម្ដងទៀត')),
              ),
              const SizedBox(height: 8),
              TextButton(onPressed: () => ref.read(authProvider.notifier).logout(), child: Text(s.logout)),
            ],
          ),
        ),
      ),
    );
  }
}

/// Signed in to a company where this person has no workspace yet (no module access and no employee profile).
class NoAccessScreen extends ConsumerWidget {
  const NoAccessScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final boot = ref.watch(authProvider).bootstrap;
    return Scaffold(
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.all(28),
          children: [
            const SizedBox(height: 60),
            const Icon(Icons.lock_person_outlined, size: 56, color: NexoraColors.mutedText),
            const SizedBox(height: 16),
            Text(s.t('No access yet', 'មិនទាន់មានសិទ្ធិ'), textAlign: TextAlign.center, style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w800)),
            const SizedBox(height: 8),
            Text(
              s.t('Your account in ${boot?.activeCompany?.name ?? 'this company'} has no modules yet. Ask your admin to give you Sales, Accounting or link your employee profile.',
                  'គណនីរបស់អ្នកមិនទាន់មានសិទ្ធិ។ សូមស្នើអ្នកគ្រប់គ្រង។'),
              textAlign: TextAlign.center,
              style: const TextStyle(color: NexoraColors.mutedText),
            ),
            const SizedBox(height: 24),
            FilledButton.icon(
              onPressed: () => ref.read(authProvider.notifier).refreshBootstrap(),
              icon: const Icon(Icons.refresh),
              label: Text(s.t('Check again', 'ពិនិត្យម្ដងទៀត')),
            ),
            if (boot != null && boot.companies.length > 1) ...[
              const SizedBox(height: 16),
              Text(s.switchCompany, style: const TextStyle(fontWeight: FontWeight.w700)),
              for (final c in boot.companies.where((c) => c.id != boot.activeCompanyId))
                ListTile(title: Text(c.name), subtitle: Text(c.role), onTap: () => ref.read(authProvider.notifier).switchCompany(c.id)),
            ],
            const SizedBox(height: 8),
            TextButton(onPressed: () => ref.read(authProvider.notifier).logout(), child: Text(s.logout)),
          ],
        ),
      ),
    );
  }
}
