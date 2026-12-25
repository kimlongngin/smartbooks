import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';
import '../../../core/l10n/app_strings.dart';
import '../../../core/theme/app_theme.dart';
import '../../../core/widgets/nexora_widgets.dart';
import '../../../core/widgets/ui.dart';
import '../../auth/domain/auth_models.dart';
import '../../auth/presentation/auth_provider.dart';
import '../../finance/presentation/finance_screens.dart';
import '../../hr/presentation/hr_screens.dart';
import '../../sales/presentation/sales_home_screen.dart';
import '../domain/dashboard_models.dart';

/// Home for the active workspace: owner, sales, accountant or employee.
class HomeScreen extends ConsumerWidget {
  const HomeScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return switch (ref.watch(activePersonaProvider)) {
      Persona.sales => const SalesHomeScreen(),
      Persona.accountant => const FinanceHomeScreen(),
      Persona.employee => const EssHomeScreen(),
      _ => const OwnerHomeScreen(),
    };
  }
}

class OwnerHomeScreen extends ConsumerWidget {
  const OwnerHomeScreen({super.key});

  String _greeting(AppStrings s) {
    final hour = DateTime.now().hour;
    if (hour < 12) return s.t('Good morning', 'អរុណសួស្តី');
    if (hour < 17) return s.t('Good afternoon', 'ទិវាសួស្តី');
    return s.t('Good evening', 'សាយ័ណ្ហសួស្តី');
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final auth = ref.watch(authProvider);
    final boot = auth.bootstrap;
    final dashAsync = ref.watch(dashboardProvider);
    final money = NumberFormat.currency(symbol: '\$', decimalDigits: 2);

    if (boot == null) {
      return const Scaffold(body: Center(child: CircularProgressIndicator()));
    }

    final perms = boot.permissions;
    final firstName = boot.user.name.split(' ').first;
    final canSell = perms.canWrite('sales_commerce');
    final sales = perms.canRead('sales_commerce');
    final finance = perms.canRead('accounting_finance');

    return Scaffold(
      appBar: AppBar(
        toolbarHeight: 68,
        title: Row(
          children: [
            Container(
              width: 42,
              height: 42,
              decoration: BoxDecoration(
                gradient: NexoraColors.blueVioletGradient,
                borderRadius: BorderRadius.circular(13),
              ),
              alignment: Alignment.center,
              child: Text(
                firstName.isNotEmpty ? firstName[0].toUpperCase() : 'N',
                style: const TextStyle(
                  color: Colors.white,
                  fontWeight: FontWeight.w800,
                  fontSize: 17,
                ),
              ),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    '${_greeting(s)}, $firstName',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(
                      fontSize: 16,
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                  Row(
                    children: [
                      Flexible(
                        child: Text(
                          boot.activeCompany?.name ?? s.appTitle,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            fontSize: 12,
                            color: NexoraColors.mutedText,
                          ),
                        ),
                      ),
                      const SizedBox(width: 6),
                      Container(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 7,
                          vertical: 2,
                        ),
                        decoration: BoxDecoration(
                          color: NexoraColors.primaryBlue.withValues(
                            alpha: 0.12,
                          ),
                          borderRadius: BorderRadius.circular(20),
                        ),
                        child: Text(
                          perms.role,
                          style: const TextStyle(
                            fontSize: 10,
                            fontWeight: FontWeight.w700,
                            color: NexoraColors.primaryBlue,
                          ),
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ],
        ),
        actions: [
          IconButton(
            tooltip: s.modAi,
            onPressed: () => context.push('/assistant'),
            icon: Container(
              padding: const EdgeInsets.all(8),
              decoration: BoxDecoration(
                color: NexoraColors.accentPurple.withValues(alpha: 0.12),
                borderRadius: BorderRadius.circular(12),
              ),
              child: const Icon(
                Icons.auto_awesome,
                color: NexoraColors.accentPurple,
                size: 20,
              ),
            ),
          ),
          const SizedBox(width: 6),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: () async {
          final _ = await ref.refresh(dashboardProvider.future);
        },
        child: dashAsync.when(
          loading: () => const Center(child: CircularProgressIndicator()),
          error: (e, _) => ErrorState(
            error: e,
            onRetry: () => ref.invalidate(dashboardProvider),
          ),
          data: (dash) {
            final m = dash.manager;
            return CenteredPageBody(
              child: ListView(
                padding: const EdgeInsets.fromLTRB(16, 6, 16, 28),
              children: [
                if (m != null) ...[
                  _ManagerHeroCard(
                    todayRevenue: money.format(m.todayRevenue),
                    totalRevenue: money.format(m.totalRevenue),
                    todayOrders: m.todayOrders,
                    planName: boot.planName,
                    s: s,
                  ),
                  const SizedBox(height: 14),
                  // One-tap quick actions
                  SizedBox(
                    height: 46,
                    child: ListView(
                      scrollDirection: Axis.horizontal,
                      children: [
                        if (canSell) ...[
                          NexoraQuickActionChip(
                            icon: Icons.point_of_sale_rounded,
                            label: s.t('New sale', 'លក់ថ្មី'),
                            color: NexoraColors.primaryBlue,
                            onTap: () => context.push('/sell'),
                          ),
                          const SizedBox(width: 8),
                        ],
                        if (sales) ...[
                          NexoraQuickActionChip(
                            icon: Icons.people_alt_rounded,
                            label: s.t('Customers', 'អតិថិជន'),
                            color: const Color(0xFF2563EB),
                            onTap: () => context.push('/customers'),
                          ),
                          const SizedBox(width: 8),
                          NexoraQuickActionChip(
                            icon: Icons.request_quote_rounded,
                            label: s.t('Quotations', 'សម្រង់តម្លៃ'),
                            color: NexoraColors.primaryBlue,
                            onTap: () => context.push('/quotations'),
                          ),
                          const SizedBox(width: 8),
                          NexoraQuickActionChip(
                            icon: Icons.smart_toy_rounded,
                            label: s.t('AI Sales', 'AI លក់'),
                            color: NexoraColors.accentPurple,
                            onTap: () => context.push('/ai-sales'),
                          ),
                          const SizedBox(width: 8),
                          NexoraQuickActionChip(
                            icon: Icons.table_restaurant_rounded,
                            label: s.t('Tables', 'តុ'),
                            color: const Color(0xFF8B5CF6),
                            onTap: () => context.push('/tables'),
                          ),
                          const SizedBox(width: 8),
                          NexoraQuickActionChip(
                            icon: Icons.local_shipping_rounded,
                            label: s.t('Deliveries', 'ដឹកជញ្ជូន'),
                            color: const Color(0xFF0284C7),
                            onTap: () => context.push('/deliveries'),
                          ),
                          const SizedBox(width: 8),
                          NexoraQuickActionChip(
                            icon: Icons.table_chart_rounded,
                            label: s.t('Stock List', 'បញ្ជីស្តុក'),
                            color: const Color(0xFF0D9488),
                            onTap: () => context.push('/stock'),
                          ),
                          const SizedBox(width: 8),
                          NexoraQuickActionChip(
                            icon: Icons.inventory_2_outlined,
                            label: s.t('Products', 'ផលិតផល'),
                            color: const Color(0xFFF97316),
                            onTap: () => context.push('/products'),
                          ),
                          const SizedBox(width: 8),
                        ],
                        if (finance) ...[
                          NexoraQuickActionChip(
                            icon: Icons.account_balance_rounded,
                            label: s.t('Banking', 'ធនាគារ'),
                            color: const Color(0xFF4F46E5),
                            onTap: () => context.push('/banking'),
                          ),
                          const SizedBox(width: 8),
                          NexoraQuickActionChip(
                            icon: Icons.store_mall_directory_rounded,
                            label: s.t('Vendors', 'អ្នកផ្គត់ផ្គង់'),
                            color: const Color(0xFFD97706),
                            onTap: () => context.push('/procurement'),
                          ),
                          const SizedBox(width: 8),
                        ],
                        NexoraQuickActionChip(
                          icon: Icons.bar_chart_rounded,
                          label: s.modReports,
                          color: const Color(0xFF0EA5E9),
                          onTap: () => context.push('/reports'),
                        ),
                        const SizedBox(width: 8),
                        NexoraQuickActionChip(
                          icon: Icons.auto_awesome,
                          label: s.modAi,
                          color: NexoraColors.accentPurple,
                          onTap: () => context.push('/assistant'),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 18),
                  AutoGrid(
                    columns: gridColumns(context),
                    spacing: 12,
                    children: [
                      _KpiTile(
                        label: s.unpaidInvoices,
                        value: money.format(m.unpaidBalance),
                        icon: Icons.receipt_long_rounded,
                        color: NexoraColors.warning,
                        onTap: finance
                            ? () => context.push('/finance/receivables')
                            : (sales ? () => context.go('/orders') : null),
                      ),
                      _KpiTile(
                        label: s.lowStock,
                        value: '${m.lowStockCount}',
                        icon: Icons.inventory_2_rounded,
                        color: m.lowStockCount > 0
                            ? NexoraColors.danger
                            : NexoraColors.success,
                        onTap: () =>
                            context.push(sales ? '/stock' : '/reports'),
                      ),
                      _KpiTile(
                        label: s.openChats,
                        value: '${m.openChats}',
                        icon: Icons.forum_rounded,
                        color: NexoraColors.primaryBlue,
                        onTap: sales ? () => context.go('/inbox') : null,
                      ),
                      _KpiTile(
                        label: s.pendingApprovals,
                        value: '${m.pendingApprovals}',
                        icon: Icons.fact_check_rounded,
                        color: m.pendingApprovals > 0
                            ? NexoraColors.accentPurple
                            : NexoraColors.success,
                        onTap: () => context.go('/approvals'),
                      ),
                    ],
                  ),
                  const SizedBox(height: 22),
                ],
                NexoraSectionHeader(title: s.quickModules),
                const SizedBox(height: 12),
                AutoGrid(
                  columns: gridColumns(context),
                  spacing: 12,
                  children: [
                    _ModuleCard(
                      title: s.modReports,
                      subtitle: s.t(
                        'Sales, P&L & stock',
                        'ការលក់ ចំណេញ និងស្តុក',
                      ),
                      icon: Icons.bar_chart_rounded,
                      color: const Color(0xFF0EA5E9),
                      onTap: () => context.push('/reports'),
                    ),
                    _ModuleCard(
                      title: s.modStaffControl,
                      subtitle: s.t('Roles & access', 'សិទ្ធិបុគ្គលិក'),
                      icon: Icons.admin_panel_settings_rounded,
                      color: const Color(0xFFDC2626),
                      onTap: () => context.push('/admin/staff'),
                    ),
                    if (canSell)
                      _ModuleCard(
                        title: s.t('Sell', 'លក់'),
                        subtitle: s.t('Quick checkout', 'លក់ទំនិញរហ័ស'),
                        icon: Icons.point_of_sale_rounded,
                        color: NexoraColors.primaryBlue,
                        onTap: () => context.push('/sell'),
                      ),
                    if (sales)
                      _ModuleCard(
                        title: s.t('Customer Center', 'មជ្ឈមណ្ឌលអតិថិជន'),
                        subtitle: s.t('Customers, leads & AR', 'អតិថិជន Lead និងជំពាក់'),
                        icon: Icons.people_alt_rounded,
                        color: const Color(0xFF2563EB),
                        onTap: () => context.push('/customers'),
                      ),
                    if (finance)
                      _ModuleCard(
                        title: s.t('Vendor Center', 'មជ្ឈមណ្ឌលអ្នកផ្គត់ផ្គង់'),
                        subtitle: s.t('Vendors, POs & bills', 'អ្នកផ្គត់ផ្គង់ ការទិញ និងវិក្កយបត្រ'),
                        icon: Icons.store_mall_directory_rounded,
                        color: const Color(0xFFD97706),
                        onTap: () => context.push('/procurement'),
                      ),
                    if (sales)
                      _ModuleCard(
                        title: s.t('Deliveries', 'ដឹកជញ្ជូន'),
                        subtitle: s.t('Send, track & confirm', 'ផ្ញើ តាមដាន និងបញ្ជាក់'),
                        icon: Icons.local_shipping_rounded,
                        color: const Color(0xFF0284C7),
                        onTap: () => context.push('/deliveries'),
                      ),
                    if (sales)
                      _ModuleCard(
                        title: s.t('Stock List', 'បញ្ជីស្តុក'),
                        subtitle: s.t(
                          'Live stock table',
                          'តារាងស្តុកទំនិញ',
                        ),
                        icon: Icons.table_chart_rounded,
                        color: const Color(0xFF0D9488),
                        onTap: () => context.push('/stock'),
                      ),
                    if (sales)
                      _ModuleCard(
                        title: s.t('Stock work', 'ការងារស្តុក'),
                        subtitle: s.t('Scan in, remove, count, expiry', 'ស្កេនចូល ដក រាប់ ផុតកំណត់'),
                        icon: Icons.qr_code_scanner_rounded,
                        color: const Color(0xFF16A34A),
                        onTap: () => context.push('/stock/work'),
                      ),
                    if (sales)
                      _ModuleCard(
                        title: s.t('Quotations', 'សម្រង់តម្លៃ'),
                        subtitle: s.t('Quote → sale → deposit', 'សម្រង់ → លក់ → ប្រាក់កក់'),
                        icon: Icons.request_quote_rounded,
                        color: NexoraColors.primaryBlue,
                        onTap: () => context.push('/quotations'),
                      ),
                    if (sales)
                      _ModuleCard(
                        title: s.t('AI Sales', 'AI លក់'),
                        subtitle: s.t('Chat link, drafts, channels', 'តំណឆាត ព្រាង ឆានែល'),
                        icon: Icons.smart_toy_rounded,
                        color: NexoraColors.accentPurple,
                        onTap: () => context.push('/ai-sales'),
                      ),
                    if (sales)
                      _ModuleCard(
                        title: s.t('Tables', 'តុ'),
                        subtitle: s.t('QR orders & bills', 'កម្ម៉ង់តាម QR និងវិក្កយបត្រ'),
                        icon: Icons.table_restaurant_rounded,
                        color: const Color(0xFF8B5CF6),
                        onTap: () => context.push('/tables'),
                      ),
                    _ModuleCard(
                      title: s.t('QR attendance', 'វត្តមាន QR'),
                      subtitle: s.t('Door QR for check-in', 'QR មាត់ទ្វារសម្រាប់ចុះវត្តមាន'),
                      icon: Icons.qr_code_scanner_rounded,
                      color: const Color(0xFF0891B2),
                      onTap: () => context.push('/attendance/stations'),
                    ),
                    if (sales)
                      _ModuleCard(
                        title: s.t('Products', 'ផលិតផល'),
                        subtitle: s.t(
                          'Photos, prices & stock',
                          'រូបភាព តម្លៃ និងស្តុក',
                        ),
                        icon: Icons.inventory_2_rounded,
                        color: const Color(0xFFF97316),
                        onTap: () => context.push('/products'),
                      ),
                    if (finance)
                      _ModuleCard(
                        title: s.t('Smart Banking', 'ធនាគារ'),
                        subtitle: s.t(
                          'Accounts, checks & transfers',
                          'គណនី មូលប្បទានប័ត្រ និងផ្ទេរប្រាក់',
                        ),
                        icon: Icons.account_balance_wallet_rounded,
                        color: const Color(0xFF4F46E5),
                        onTap: () => context.push('/banking'),
                      ),
                    if (finance)
                      _ModuleCard(
                        title: s.modAccounting,
                        subtitle: s.t(
                          'Cash, P&L & invoices',
                          'សាច់ប្រាក់ ចំណេញ និងវិក្កយបត្រ',
                        ),
                        icon: Icons.account_balance_rounded,
                        color: NexoraColors.success,
                        onTap: () => context.push('/finance'),
                      ),
                    if (finance)
                      _ModuleCard(
                        title: s.t('Expenses', 'ចំណាយ'),
                        subtitle: s.t('Receipt photo, approve & pay bills', 'ថតវិក្កយបត្រ អនុម័ត និងបង់'),
                        icon: Icons.document_scanner_rounded,
                        color: const Color(0xFFDC2626),
                        onTap: () => context.push('/money/bills?view=WAITING'),
                      ),
                    if (perms.canRead('payroll_hr'))
                      _ModuleCard(
                        title: s.t('Payroll', 'បញ្ជីប្រាក់ខែ'),
                        subtitle: s.t('Approve & pay salaries', 'អនុម័ត និងបង់ប្រាក់ខែ'),
                        icon: Icons.payments_rounded,
                        color: NexoraColors.accentPurple,
                        onTap: () => context.push('/payroll'),
                      ),
                    if ((perms.isManager && perms.canRead('payroll_hr')) || perms.canWrite('payroll_hr'))
                      _ModuleCard(
                        title: s.t('Employees', 'បុគ្គលិក'),
                        subtitle: s.t('Profiles, call, add staff', 'ប្រវត្តិរូប ហៅ បន្ថែមបុគ្គលិក'),
                        icon: Icons.badge_rounded,
                        color: const Color(0xFF2563EB),
                        onTap: () => context.push('/hr/employees'),
                      ),
                    if ((perms.isManager && perms.canRead('payroll_hr')) || perms.canWrite('payroll_hr'))
                      _ModuleCard(
                        title: s.t('Attendance today', 'វត្តមានថ្ងៃនេះ'),
                        subtitle: s.t('Mark staff, corrections, OT', 'កត់វត្តមាន ការកែ ថែមម៉ោង'),
                        icon: Icons.how_to_reg_rounded,
                        color: const Color(0xFF059669),
                        onTap: () => context.push('/hr/attendance'),
                      ),
                    if (perms.isManager)
                      _ModuleCard(
                        title: s.t("Who's off", 'អ្នកណាឈប់'),
                        subtitle: s.t('Leave calendar & staff claims', 'ប្រតិទិនច្បាប់ និងការទាមទារ'),
                        icon: Icons.calendar_month_rounded,
                        color: const Color(0xFF0EA5E9),
                        onTap: () => context.push('/team/leave'),
                      ),
                    _ModuleCard(
                      title: s.navTasks,
                      subtitle: s.t('Tasks & approvals', 'ការងារ និងការអនុម័ត'),
                      icon: Icons.task_alt_rounded,
                      color: NexoraColors.warning,
                      onTap: () => context.push('/tasks'),
                    ),
                    if (perms.canModule('forms'))
                      _ModuleCard(
                        title: s.modForms,
                        subtitle: s.t('Fill in & submit', 'បំពេញ និងដាក់ស្នើ'),
                        icon: Icons.assignment_rounded,
                        color: const Color(0xFF14B8A6),
                        onTap: () => context.push('/forms'),
                      ),
                    _ModuleCard(
                      title: s.modAi,
                      subtitle: s.t(
                        'Ask in EN / ខ្មែរ',
                        'សួរ AI ខ្មែរ/អង់គ្លេស',
                      ),
                      icon: Icons.auto_awesome,
                      color: const Color(0xFF6366F1),
                      onTap: () => context.push('/assistant'),
                    ),
                  ],
                ),
              ],
            ),
            );
          },
        ),
      ),
    );
  }
}

class _ManagerHeroCard extends StatelessWidget {
  final String todayRevenue;
  final String totalRevenue;
  final int todayOrders;
  final String planName;
  final AppStrings s;

  const _ManagerHeroCard({
    required this.todayRevenue,
    required this.totalRevenue,
    required this.todayOrders,
    required this.planName,
    required this.s,
  });

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(22),
      decoration: BoxDecoration(
        gradient: NexoraColors.brandGradient,
        borderRadius: BorderRadius.circular(24),
        boxShadow: [
          BoxShadow(
            color: NexoraColors.primaryBlue.withValues(alpha: 0.25),
            blurRadius: 20,
            offset: const Offset(0, 10),
          ),
        ],
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Expanded(
                child: Text(
                  s.todayRevenue,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    color: Colors.white.withValues(alpha: 0.8),
                    fontSize: 13,
                    fontWeight: FontWeight.w500,
                  ),
                ),
              ),
              const SizedBox(width: 8),
              Container(
                constraints: const BoxConstraints(maxWidth: 150),
                padding: const EdgeInsets.symmetric(
                  horizontal: 10,
                  vertical: 4,
                ),
                decoration: BoxDecoration(
                  color: Colors.white.withValues(alpha: 0.16),
                  borderRadius: BorderRadius.circular(20),
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Container(
                      width: 7,
                      height: 7,
                      decoration: const BoxDecoration(
                        color: Color(0xFF34D399),
                        shape: BoxShape.circle,
                      ),
                    ),
                    const SizedBox(width: 6),
                    Flexible(
                      child: Text(
                        planName,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(
                          color: Colors.white,
                          fontSize: 11,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
          const SizedBox(height: 8),
          FittedBox(
            fit: BoxFit.scaleDown,
            alignment: Alignment.centerLeft,
            child: Text(
              todayRevenue,
              style: const TextStyle(
                color: Colors.white,
                fontSize: 34,
                fontWeight: FontWeight.w800,
                letterSpacing: -0.8,
              ),
            ),
          ),
          const SizedBox(height: 16),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              _HeroPill(
                icon: Icons.shopping_bag_outlined,
                label: '${s.salesOrders}: $todayOrders',
              ),
              _HeroPill(
                icon: Icons.trending_up_rounded,
                label: '${s.totalRevenue}: $totalRevenue',
              ),
            ],
          ),
        ],
      ),
    );
  }
}

class _HeroPill extends StatelessWidget {
  final IconData icon;
  final String label;
  const _HeroPill({required this.icon, required this.label});

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 6),
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.16),
        borderRadius: BorderRadius.circular(20),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 14, color: Colors.white),
          const SizedBox(width: 5),
          Flexible(
            child: Text(
              label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(
                color: Colors.white,
                fontSize: 12,
                fontWeight: FontWeight.w600,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _KpiTile extends StatelessWidget {
  final String label;
  final String value;
  final IconData icon;
  final Color color;
  final VoidCallback? onTap;

  const _KpiTile({
    required this.label,
    required this.value,
    required this.icon,
    required this.color,
    this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    return Card(
      child: InkWell(
        borderRadius: BorderRadius.circular(18),
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.all(15),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Row(
                children: [
                  Container(
                    padding: const EdgeInsets.all(7),
                    decoration: BoxDecoration(
                      color: color.withValues(alpha: 0.12),
                      borderRadius: BorderRadius.circular(10),
                    ),
                    child: Icon(icon, color: color, size: 17),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      label,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        fontSize: 12,
                        fontWeight: FontWeight.w600,
                        color: NexoraColors.mutedText,
                      ),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 10),
              FittedBox(
                fit: BoxFit.scaleDown,
                alignment: Alignment.centerLeft,
                child: Text(
                  value,
                  style: const TextStyle(
                    fontSize: 22,
                    fontWeight: FontWeight.w800,
                    letterSpacing: -0.4,
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _ModuleCard extends StatelessWidget {
  final String title;
  final String subtitle;
  final IconData icon;
  final Color color;
  final VoidCallback onTap;

  const _ModuleCard({
    required this.title,
    required this.subtitle,
    required this.icon,
    required this.color,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    return Card(
      child: InkWell(
        borderRadius: BorderRadius.circular(18),
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.all(14),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Container(
                    padding: const EdgeInsets.all(9),
                    decoration: BoxDecoration(
                      color: color.withValues(alpha: 0.12),
                      borderRadius: BorderRadius.circular(12),
                    ),
                    child: Icon(icon, color: color, size: 22),
                  ),
                  Icon(
                    Icons.arrow_forward_ios_rounded,
                    size: 13,
                    color: NexoraColors.mutedText.withValues(alpha: 0.6),
                  ),
                ],
              ),
              const SizedBox(height: 12),
              Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    title,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(
                      fontSize: 14,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                  Text(
                    subtitle,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(
                      fontSize: 11.5,
                      color: NexoraColors.mutedText,
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}
