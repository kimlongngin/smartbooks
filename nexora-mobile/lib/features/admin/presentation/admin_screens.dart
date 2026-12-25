import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';
import '../../../core/l10n/app_strings.dart';
import '../../../core/theme/app_theme.dart';
import '../../../core/widgets/pdf_view.dart';
import '../../../core/widgets/ui.dart';
import '../../auth/presentation/auth_provider.dart';

double _toDouble(dynamic v) {
  if (v is num) return v.toDouble();
  if (v is String) return double.tryParse(v) ?? 0;
  return 0;
}

int _toInt(dynamic v) {
  if (v is num) return v.toInt();
  if (v is String) return int.tryParse(v) ?? 0;
  return 0;
}

final adminReportsBundleProvider = FutureProvider.autoDispose<Map<String, dynamic>>((ref) async {
  final api = scopedApi(ref);
  final results = await Future.wait([
    api.getJson('/mobile/reports').catchError((_) => <String, dynamic>{}),
    api.getJson('/accounting/reports/pnl').catchError((_) => <String, dynamic>{}),
    api.getJson('/accounting/reports/balance-sheet').catchError((_) => <String, dynamic>{}),
    api.getJson('/accounting/reports/trial-balance').catchError((_) => <String, dynamic>{}),
    api.getJson('/accounting/reports/aging').catchError((_) => <String, dynamic>{}),
    api.getJson('/procurement/overview').catchError((_) => <String, dynamic>{}),
  ]);
  return {
    'mobile': results[0],
    'pnl': results[1],
    'bs': results[2],
    'tb': results[3],
    'aging': results[4],
    'proc': results[5],
  };
});

/// Full bilingual (EN / ខ្មែរ) Phone + Tablet Reports Center mirroring the Web Reports suite:
/// Overview, Sales, Profit & Loss, Balance Sheet, A/R & A/P (Vendors), and Stock & HR.
class ExecutiveReportsScreen extends ConsumerStatefulWidget {
  const ExecutiveReportsScreen({super.key});

  @override
  ConsumerState<ExecutiveReportsScreen> createState() => _ExecutiveReportsScreenState();
}

class _ExecutiveReportsScreenState extends ConsumerState<ExecutiveReportsScreen> with SingleTickerProviderStateMixin {
  late final TabController _tabs = TabController(length: 6, vsync: this);

  @override
  void dispose() {
    _tabs.dispose();
    super.dispose();
  }

  String _acctName(Map<String, dynamic> a, bool isKm) {
    final km = a.strOrNull('nameKm');
    final en = a.str('name');
    return (isKm && km != null && km.isNotEmpty) ? km : en;
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final isKm = ref.watch(localeProvider).languageCode == 'km';
    final isTablet = MediaQuery.sizeOf(context).width >= 700;
    final bundleAsync = ref.watch(adminReportsBundleProvider);
    final money = NumberFormat.currency(symbol: '\$', decimalDigits: 2);

    return Scaffold(
      appBar: AppBar(
        title: Text(s.modReports, style: const TextStyle(fontWeight: FontWeight.w800)),
        actions: [
          IconButton(
            tooltip: s.t('Refresh', 'ផ្ទុកឡើងវិញ'),
            onPressed: () => ref.invalidate(adminReportsBundleProvider),
            icon: const Icon(Icons.refresh_rounded),
          ),
        ],
        bottom: TabBar(
          controller: _tabs,
          isScrollable: true,
          tabAlignment: TabAlignment.start,
          tabs: [
            Tab(text: s.t('Overview', 'ទិដ្ឋភាពរួម')),
            Tab(text: s.t('Sales', 'ការលក់')),
            Tab(text: s.t('P&L', 'ចំណេញ-ខាត')),
            Tab(text: s.t('Balance Sheet', 'តារាងតុល្យការ')),
            Tab(text: s.t('A/R & A/P', 'ជំពាក់ & ទិញ')),
            Tab(text: s.t('Stock & HR', 'ស្តុក & បុគ្គលិក')),
          ],
        ),
      ),
      body: RefreshIndicator(
        onRefresh: () async => ref.invalidate(adminReportsBundleProvider),
        child: bundleAsync.when(
          loading: () => const Center(child: CircularProgressIndicator()),
          error: (e, _) => ErrorState(error: e, onRetry: () => ref.invalidate(adminReportsBundleProvider)),
          data: (bundle) {
            final mobile = bundle.obj('mobile');
            final pnl = bundle.obj('pnl');
            final bs = bundle.obj('bs');
            final tb = bundle.obj('tb');
            final aging = bundle.obj('aging');
            final proc = bundle.obj('proc');

            return TabBarView(
              controller: _tabs,
              children: [
                _buildOverview(context, s, money, isTablet, mobile, pnl, aging, proc, tb),
                _buildSales(context, s, money, isTablet, mobile),
                _buildPnl(context, s, money, isKm, pnl),
                _buildBalanceSheet(context, s, money, isKm, bs),
                _buildArAp(context, s, money, isTablet, aging, proc),
                _buildStockHr(context, s, money, isTablet, mobile, tb),
              ],
            );
          },
        ),
      ),
    );
  }

  Widget _buildOverview(
    BuildContext context,
    AppStrings s,
    NumberFormat money,
    bool isTablet,
    Map<String, dynamic> mobile,
    Map<String, dynamic> pnl,
    Map<String, dynamic> aging,
    Map<String, dynamic> proc,
    Map<String, dynamic> tb,
  ) {
    final sales = mobile.obj('sales');
    final inv = mobile.obj('inventory');
    final wf = mobile.obj('workflow');
    final procKpis = proc.obj('kpis');

    final cards = [
      _KpiCard(
        label: s.t('Total Revenue', 'ចំណូលសរុប'),
        value: money.format(_toDouble(sales['totalRevenue'])),
        hint: '${_toInt(sales['orderCount'])} ${s.t('orders', 'ការបញ្ជាទិញ')}',
        icon: Icons.trending_up_rounded,
        color: NexoraColors.primaryBlue,
        onTap: () => _tabs.animateTo(1),
      ),
      _KpiCard(
        label: s.t('Net Profit (P&L)', 'ចំណេញសុទ្ធ (P&L)'),
        value: money.format(pnl.dbl('netIncome')),
        hint: '${s.t('Margin', 'អត្រា')} ${pnl.dbl('netMarginPct').toStringAsFixed(1)}%',
        icon: Icons.bar_chart_rounded,
        color: pnl.dbl('netIncome') >= 0 ? NexoraColors.success : NexoraColors.danger,
        onTap: () => _tabs.animateTo(2),
      ),
      _KpiCard(
        label: s.t('Customers Owe (A/R)', 'អតិថិជនជំពាក់ (A/R)'),
        value: money.format(aging.dbl('arTotal')),
        hint: '${aging.list('arItems').length} ${s.t('unpaid', 'មិនទាន់បង់')}',
        icon: Icons.call_received_rounded,
        color: NexoraColors.warning,
        onTap: () => context.push('/finance/receivables'),
      ),
      _KpiCard(
        label: s.t('We Owe (A/P)', 'យើងជំពាក់ (A/P)'),
        value: money.format(aging.dbl('apTotal') > 0 ? aging.dbl('apTotal') : procKpis.dbl('outstandingAp')),
        hint: '${procKpis.integer('vendorsCount')} ${s.t('vendors', 'អ្នកផ្គត់ផ្គង់')}',
        icon: Icons.call_made_rounded,
        color: const Color(0xFFD97706),
        onTap: () => context.push('/finance/receivables?tab=ap'),
      ),
      _KpiCard(
        label: s.t('Stock Valuation', 'តម្លៃស្តុក'),
        value: money.format(_toDouble(inv['stockValue'])),
        hint: '${_toInt(inv['lowStockCount'])} ${s.t('low stock', 'ជិតអស់')}',
        icon: Icons.inventory_2_rounded,
        color: const Color(0xFF0D9488),
        onTap: () => _tabs.animateTo(5),
      ),
      _KpiCard(
        label: s.t('Staff Present Today', 'បុគ្គលិកមកធ្វើការថ្ងៃនេះ'),
        value: '${_toInt(wf['presentToday'])} / ${_toInt(wf['totalEmployees'])}',
        hint: '${_toInt(wf['pendingLeaves'])} ${s.t('pending leaves', 'ច្បាប់រង់ចាំ')}',
        icon: Icons.groups_rounded,
        color: NexoraColors.accentPurple,
        onTap: () => context.push('/hr/attendance'),
      ),
    ];

    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        AutoGrid(columns: isTablet ? 3 : 2, spacing: 10, children: cards),
        const SizedBox(height: 18),
        SectionTitle(s.t('Quick Report Shortcuts', 'ផ្លូវកាត់របាយការណ៍')),
        Card(
          child: Column(
            children: [
              _ShortcutTile(
                icon: Icons.bar_chart_rounded,
                color: NexoraColors.success,
                title: s.t('Profit & Loss + PDF', 'របាយការណ៍ចំណេញ-ខាត + PDF'),
                subtitle: s.t('Revenue, COGS, operating expenses & net income', 'ចំណូល ថ្លៃដើម ចំណាយ និងចំណេញសុទ្ធ'),
                onTap: () => _tabs.animateTo(2),
              ),
              const Divider(height: 1, indent: 56),
              _ShortcutTile(
                icon: Icons.account_balance_rounded,
                color: NexoraColors.primaryBlue,
                title: s.t('Balance Sheet & Trial Balance', 'តារាងតុល្យការ & តុល្យការសាកល្បង'),
                subtitle: tb.flag('isBalanced')
                    ? s.t('Books balanced ✓', 'សៀវភៅគណនេយ្យមានតុល្យភាព ✓')
                    : s.t('Review assets, liabilities & equity', 'ពិនិត្យទ្រព្យ បំណុល និងដើមទុន'),
                onTap: () => _tabs.animateTo(3),
              ),
              const Divider(height: 1, indent: 56),
              _ShortcutTile(
                icon: Icons.bolt_rounded,
                color: NexoraColors.accentPurple,
                title: s.t('Month-End Close & Tax', 'បិទបញ្ជីប្រចាំខែ & ពន្ធ'),
                subtitle: s.t('Books health, VAT & tax obligations', 'សុខភាពសៀវភៅ VAT និងពន្ធ'),
                onTap: () => context.push('/finance/close'),
              ),
              const Divider(height: 1, indent: 56),
              _ShortcutTile(
                icon: Icons.payments_rounded,
                color: const Color(0xFF0284C7),
                title: s.t('Payroll Summary', 'សង្ខេបប្រាក់ខែ'),
                subtitle: s.t('Monthly staff salaries & tax runs', 'ប្រាក់ខែបុគ្គលិកប្រចាំខែ'),
                onTap: () => context.push('/payroll'),
              ),
              const Divider(height: 1, indent: 56),
              _ShortcutTile(
                icon: Icons.account_balance_wallet_rounded,
                color: const Color(0xFF4F46E5),
                title: s.t('Smart Banking & Treasury', 'ធនាគារ និងហិរញ្ញវត្ថុ'),
                subtitle: s.t('Bank register, checks, deposits & transfers', 'បញ្ជីធនាគារ មូលប្បទានប័ត្រ ដាក់ប្រាក់ និងផ្ទេរប្រាក់'),
                onTap: () => context.push('/banking'),
              ),
              const Divider(height: 1, indent: 56),
              _ShortcutTile(
                icon: Icons.store_mall_directory_rounded,
                color: const Color(0xFFD97706),
                title: s.t('Vendor Center & Procurement', 'មជ្ឈមណ្ឌលអ្នកផ្គត់ផ្គង់ & ការទិញ'),
                subtitle: s.t('Vendors, POs, Goods Receipts & Bills', 'អ្នកផ្គត់ផ្គង់ PO ទទួលទំនិញ និងវិក្កយបត្រ'),
                onTap: () => context.push('/procurement'),
              ),
              const Divider(height: 1, indent: 56),
              _ShortcutTile(
                icon: Icons.auto_awesome,
                color: const Color(0xFF6366F1),
                title: s.t('Ask AI About Any Report', 'សួរ AI អំពីរបាយការណ៍ណាមួយ'),
                subtitle: s.t('Voice & chat in Khmer, English or Chinese', 'សំឡេង & ឆាត ខ្មែរ អង់គ្លេស ឬចិន'),
                onTap: () => context.push('/assistant'),
              ),
            ],
          ),
        ),
      ],
    );
  }

  Widget _buildSales(BuildContext context, AppStrings s, NumberFormat money, bool isTablet, Map<String, dynamic> mobile) {
    final sales = mobile.obj('sales');
    final channels = mobile.obj('sales').list('byChannel');
    final totalRev = _toDouble(sales['totalRevenue']);

    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              children: [
                _ReportRow(s.t('Total Revenue', 'ចំណូលសរុប'), money.format(totalRev), bold: true),
                _ReportRow(s.t('Today Revenue', 'ចំណូលថ្ងៃនេះ'), money.format(_toDouble(sales['todayRevenue']))),
                _ReportRow(s.t('Collected Paid', 'ប្រាក់ប្រមូលបាន'), money.format(_toDouble(sales['totalPaid'])), color: NexoraColors.success),
                _ReportRow(s.t('Unpaid Receivables', 'មិនទាន់ប្រមូល (A/R)'), money.format(_toDouble(sales['unpaidBalance'])), color: NexoraColors.warning),
                _ReportRow(
                  s.t('Orders / Avg Order', 'ការបញ្ជាទិញ / មធ្យម'),
                  '${_toInt(sales['orderCount'])} · ${money.format(_toDouble(sales['avgOrderValue']))}',
                ),
              ],
            ),
          ),
        ),
        const SizedBox(height: 14),
        Row(
          children: [
            Expanded(
              child: FilledButton.icon(
                onPressed: () => context.push('/customers'),
                icon: const Icon(Icons.people_alt_outlined, size: 18),
                label: Text(s.t('Customer Center', 'មជ្ឈមណ្ឌលអតិថិជន')),
              ),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: OutlinedButton.icon(
                onPressed: () => context.push('/deliveries'),
                icon: const Icon(Icons.local_shipping_outlined, size: 18),
                label: Text(s.t('Deliveries', 'ដឹកជញ្ជូន')),
              ),
            ),
          ],
        ),
        if (channels.isNotEmpty) ...[
          const SizedBox(height: 18),
          SectionTitle(s.t('Revenue by Channel', 'ចំណូលតាមឆានែល')),
          Card(
            child: Column(
              children: [
                for (final c in channels)
                  ListTile(
                    dense: true,
                    title: Text(c.strOrNull('channel') ?? 'POS', style: const TextStyle(fontWeight: FontWeight.w700)),
                    subtitle: LinearProgressIndicator(
                      value: totalRev > 0 ? (_toDouble(c['revenue']) / totalRev).clamp(0.0, 1.0) : 0,
                      minHeight: 5,
                      borderRadius: BorderRadius.circular(99),
                    ),
                    trailing: Column(
                      mainAxisAlignment: MainAxisAlignment.center,
                      crossAxisAlignment: CrossAxisAlignment.end,
                      children: [
                        Text(money.format(_toDouble(c['revenue'])), style: const TextStyle(fontWeight: FontWeight.w800, color: NexoraColors.primaryBlue)),
                        Text('${_toInt(c['orders'])} ${s.t('orders', 'បញ្ជាទិញ')}', style: const TextStyle(fontSize: 11, color: NexoraColors.mutedText)),
                      ],
                    ),
                  ),
              ],
            ),
          ),
        ],
      ],
    );
  }

  Widget _buildPnl(BuildContext context, AppStrings s, NumberFormat money, bool isKm, Map<String, dynamic> pnl) {
    final revenues = pnl.list('revenues');
    final cogs = pnl.list('cogs');
    final expenses = pnl.list('operatingExpenses');
    final net = pnl.dbl('netIncome');

    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              children: [
                _ReportRow(s.t('Total Revenue', 'ចំណូលសរុប'), money.format(pnl.dbl('totalRevenue')), bold: true, color: NexoraColors.primaryBlue),
                _ReportRow(s.t('Cost of Goods Sold (COGS)', 'ថ្លៃដើមទំនិញលក់'), money.format(pnl.dbl('totalCogs'))),
                const Divider(),
                _ReportRow(
                  '${s.t('Gross Profit', 'ចំណេញដុល')} (${pnl.dbl('grossMarginPct').toStringAsFixed(1)}%)',
                  money.format(pnl.dbl('grossProfit')),
                  bold: true,
                ),
                _ReportRow(s.t('Operating Expenses', 'ចំណាយប្រតិបត្តិការ'), money.format(pnl.dbl('totalOperatingExpenses')), color: NexoraColors.warning),
                const Divider(),
                _ReportRow(
                  '${s.t('Net Income', 'ចំណេញសុទ្ធ')} (${pnl.dbl('netMarginPct').toStringAsFixed(1)}%)',
                  money.format(net),
                  bold: true,
                  color: net >= 0 ? NexoraColors.success : NexoraColors.danger,
                ),
              ],
            ),
          ),
        ),
        const SizedBox(height: 10),
        OutlinedButton.icon(
          onPressed: () => openPdf(context, path: '/accounting/reports/pnl/pdf', title: s.t('Profit & Loss', 'ចំណេញ-ខាត')),
          icon: const Icon(Icons.picture_as_pdf_outlined, size: 18),
          label: Text(s.t('Open / Print P&L PDF', 'បើក / បោះពុម្ព PDF ចំណេញ-ខាត')),
        ),
        if (revenues.isNotEmpty) ...[
          SectionTitle(s.t('Revenue Accounts', 'គណនីចំណូល')),
          _accountListCard(revenues, money, isKm),
        ],
        if (cogs.isNotEmpty) ...[
          SectionTitle(s.t('COGS Accounts', 'គណនីថ្លៃដើម')),
          _accountListCard(cogs, money, isKm),
        ],
        if (expenses.isNotEmpty) ...[
          SectionTitle(s.t('Operating Expenses', 'ចំណាយប្រតិបត្តិការ')),
          _accountListCard(expenses, money, isKm),
        ],
      ],
    );
  }

  Widget _buildBalanceSheet(BuildContext context, AppStrings s, NumberFormat money, bool isKm, Map<String, dynamic> bs) {
    final assets = bs.list('assets');
    final liabilities = bs.list('liabilities');
    final equity = bs.list('equity');
    final balanced = bs.flag('isBalanced');

    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              children: [
                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Text(s.t('Balance Sheet Status', 'ស្ថានភាពតារាងតុល្យការ'), style: const TextStyle(fontWeight: FontWeight.w700)),
                    StatusPill(
                      balanced ? s.t('Balanced ✓', 'មានតុល្យភាព ✓') : s.t('Check Entries', 'ពិនិត្យកំណត់ត្រា'),
                      color: balanced ? NexoraColors.success : NexoraColors.warning,
                    ),
                  ],
                ),
                const Divider(height: 20),
                _ReportRow(s.t('Total Assets', 'ទ្រព្យសកម្មសរុប'), money.format(bs.dbl('totalAssets')), bold: true, color: NexoraColors.primaryBlue),
                _ReportRow(s.t('Total Liabilities', 'បំណុលសរុប'), money.format(bs.dbl('totalLiabilities')), color: NexoraColors.warning),
                _ReportRow(s.t('Total Equity', 'ដើមទុនសរុប'), money.format(bs.dbl('totalEquity'))),
                _ReportRow(s.t('Current Period Net Income', 'ចំណេញសុទ្ធគ្រានេះ'), money.format(bs.dbl('currentPeriodNetIncome')), color: NexoraColors.success),
              ],
            ),
          ),
        ),
        const SizedBox(height: 10),
        OutlinedButton.icon(
          onPressed: () => openPdf(context, path: '/accounting/reports/balance-sheet/pdf', title: s.t('Balance Sheet', 'តារាងតុល្យការ')),
          icon: const Icon(Icons.picture_as_pdf_outlined, size: 18),
          label: Text(s.t('Open / Print Balance Sheet PDF', 'បើក / បោះពុម្ព PDF តារាងតុល្យការ')),
        ),
        if (assets.isNotEmpty) ...[
          SectionTitle(s.t('Assets', 'ទ្រព្យសកម្ម')),
          _accountListCard(assets, money, isKm),
        ],
        if (liabilities.isNotEmpty) ...[
          SectionTitle(s.t('Liabilities', 'បំណុល')),
          _accountListCard(liabilities, money, isKm),
        ],
        if (equity.isNotEmpty) ...[
          SectionTitle(s.t('Equity', 'ដើមទុន')),
          _accountListCard(equity, money, isKm),
        ],
      ],
    );
  }

  Widget _buildArAp(
    BuildContext context,
    AppStrings s,
    NumberFormat money,
    bool isTablet,
    Map<String, dynamic> aging,
    Map<String, dynamic> proc,
  ) {
    final arItems = aging.list('arItems');
    final apItems = aging.list('apItems');
    final procKpis = proc.obj('kpis');
    final spendByVendor = proc.list('spendByVendor');

    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        AutoGrid(
          columns: 2,
          spacing: 10,
          children: [
            _KpiCard(
              label: s.t('Customers Owe (A/R)', 'អតិថិជនជំពាក់ (A/R)'),
              value: money.format(aging.dbl('arTotal')),
              hint: '${arItems.length} ${s.t('open orders', 'មិនទាន់បង់')}',
              icon: Icons.call_received_rounded,
              color: NexoraColors.warning,
              onTap: () => context.push('/finance/receivables'),
            ),
            _KpiCard(
              label: s.t('We Owe Vendors (A/P)', 'យើងជំពាក់អ្នកផ្គត់ផ្គង់ (A/P)'),
              value: money.format(aging.dbl('apTotal') > 0 ? aging.dbl('apTotal') : procKpis.dbl('outstandingAp')),
              hint: '${apItems.length} ${s.t('open bills', 'វិក្កយបត្របើក')}',
              icon: Icons.call_made_rounded,
              color: const Color(0xFFD97706),
              onTap: () => context.push('/finance/receivables?tab=ap'),
            ),
          ],
        ),
        const SizedBox(height: 12),
        Row(
          children: [
            Expanded(
              child: FilledButton.icon(
                onPressed: () => context.push('/finance/receivables'),
                icon: const Icon(Icons.account_balance_wallet_outlined, size: 18),
                label: Text(s.t('Open A/R Aging', 'បើក A/R')),
              ),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: OutlinedButton.icon(
                onPressed: () => context.push('/procurement'),
                icon: const Icon(Icons.store_mall_directory_outlined, size: 18),
                label: Text(s.t('Vendor Center', 'អ្នកផ្គត់ផ្គង់')),
              ),
            ),
          ],
        ),
        if (arItems.isNotEmpty) ...[
          SectionTitle(s.t('Top Unpaid Customer Orders', 'អតិថិជនជំពាក់ច្រើនជាងគេ')),
          Card(
            child: Column(
              children: [
                for (final a in arItems.take(8))
                  ListTile(
                    dense: true,
                    onTap: () => context.push('/orders/${a.str('id')}'),
                    title: Text(a.str('customerName'), style: const TextStyle(fontWeight: FontWeight.w700)),
                    subtitle: Text('${a.str('orderNumber')} · ${a.str('bucket')} ${s.t('days', 'ថ្ងៃ')}'),
                    trailing: Text(money.format(a.dbl('balance')), style: const TextStyle(fontWeight: FontWeight.w800, color: NexoraColors.danger)),
                  ),
              ],
            ),
          ),
        ],
        if (spendByVendor.isNotEmpty) ...[
          SectionTitle(s.t('Spending by Vendor', 'ការទិញតាមអ្នកផ្គត់ផ្គង់')),
          Card(
            child: Column(
              children: [
                for (final v in spendByVendor.take(8))
                  ListTile(
                    dense: true,
                    onTap: () => context.push('/procurement'),
                    title: Text(v.str('name'), style: const TextStyle(fontWeight: FontWeight.w700)),
                    subtitle: v.dbl('owed') > 0.009
                        ? Text('${s.t('Owe', 'ជំពាក់')}: ${money.format(v.dbl('owed'))}', style: const TextStyle(color: NexoraColors.warning))
                        : Text(s.t('Paid up', 'បង់រួច')),
                    trailing: Text(money.format(v.dbl('total')), style: const TextStyle(fontWeight: FontWeight.w800)),
                  ),
              ],
            ),
          ),
        ],
      ],
    );
  }

  Widget _buildStockHr(
    BuildContext context,
    AppStrings s,
    NumberFormat money,
    bool isTablet,
    Map<String, dynamic> mobile,
    Map<String, dynamic> tb,
  ) {
    final inv = mobile.obj('inventory');
    final wf = mobile.obj('workflow');
    final lowItems = inv.list('lowStockItems');

    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        SectionTitle(s.t('Inventory Valuation & Alerts', 'តម្លៃស្តុក & ការជូនដំណឹង')),
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              children: [
                _ReportRow(s.t('Estimated Stock Value', 'តម្លៃស្តុកប៉ាន់ស្មាន'), money.format(_toDouble(inv['stockValue'])), bold: true),
                _ReportRow(s.t('Total Products', 'ផលិតផលសរុប'), '${_toInt(inv['totalProducts'])}'),
                _ReportRow(s.t('Low Stock (≤5)', 'ស្តុកជិតអស់ (≤5)'), '${_toInt(inv['lowStockCount'])}', color: NexoraColors.danger),
              ],
            ),
          ),
        ),
        if (lowItems.isNotEmpty) ...[
          const SizedBox(height: 8),
          for (final item in lowItems)
            Card(
              margin: const EdgeInsets.only(bottom: 6),
              child: ListTile(
                dense: true,
                onTap: () => context.push('/stock'),
                leading: const Icon(Icons.warning_amber_rounded, color: NexoraColors.danger),
                title: Text(item.str('name'), style: const TextStyle(fontWeight: FontWeight.w700)),
                subtitle: Text('SKU: ${item.strOrNull('sku') ?? '-'}'),
                trailing: Chip(label: Text('${s.t('Qty', 'ចំនួន')}: ${_toInt(item['stockQty'])}')),
              ),
            ),
        ],
        const SizedBox(height: 10),
        SectionTitle(s.t('Workforce & Payroll', 'បុគ្គលិក & ប្រាក់ខែ')),
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              children: [
                _ReportRow(s.t('Staff Present Today', 'បុគ្គលិកមកថ្ងៃនេះ'), '${_toInt(wf['presentToday'])} / ${_toInt(wf['totalEmployees'])}'),
                _ReportRow(s.t('Pending Leave Approvals', 'សំណើច្បាប់រង់ចាំ'), '${_toInt(wf['pendingLeaves'])}', color: NexoraColors.accentPurple),
                _ReportRow(s.t('Tasks (Open / Done)', 'ការងារ (បើក / រួច)'), '${_toInt(wf['openTasks'])} / ${_toInt(wf['doneTasks'])}'),
                const Divider(),
                _ReportRow(s.t('Trial Balance Debits', 'តុល្យការសាកល្បង (Debit)'), money.format(tb.dbl('totalDebits'))),
                _ReportRow(s.t('Trial Balance Credits', 'តុល្យការសាកល្បង (Credit)'), money.format(tb.dbl('totalCredits'))),
              ],
            ),
          ),
        ),
      ],
    );
  }

  Widget _accountListCard(List<Map<String, dynamic>> accounts, NumberFormat money, bool isKm) {
    return Card(
      child: Column(
        children: [
          for (final a in accounts)
            ListTile(
              dense: true,
              title: Text('${a.str('code')} · ${_acctName(a, isKm)}', style: const TextStyle(fontWeight: FontWeight.w600)),
              trailing: Text(money.format(a.dbl('balance')), style: const TextStyle(fontWeight: FontWeight.w800)),
            ),
        ],
      ),
    );
  }
}

class _KpiCard extends StatelessWidget {
  final String label;
  final String value;
  final String hint;
  final IconData icon;
  final Color color;
  final VoidCallback onTap;

  const _KpiCard({
    required this.label,
    required this.value,
    required this.hint,
    required this.icon,
    required this.color,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    return Card(
      margin: EdgeInsets.zero,
      child: InkWell(
        borderRadius: BorderRadius.circular(16),
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.all(14),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Container(
                    padding: const EdgeInsets.all(6),
                    decoration: BoxDecoration(color: color.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(8)),
                    child: Icon(icon, size: 16, color: color),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(label, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 11.5, color: NexoraColors.mutedText, fontWeight: FontWeight.w600)),
                  ),
                ],
              ),
              const SizedBox(height: 10),
              FittedBox(
                fit: BoxFit.scaleDown,
                alignment: Alignment.centerLeft,
                child: Text(value, style: TextStyle(fontSize: 19, fontWeight: FontWeight.w800, color: color)),
              ),
              const SizedBox(height: 2),
              Text(hint, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 11, color: NexoraColors.mutedText)),
            ],
          ),
        ),
      ),
    );
  }
}

class _ShortcutTile extends StatelessWidget {
  final IconData icon;
  final Color color;
  final String title;
  final String subtitle;
  final VoidCallback onTap;

  const _ShortcutTile({required this.icon, required this.color, required this.title, required this.subtitle, required this.onTap});

  @override
  Widget build(BuildContext context) => ListTile(
        leading: Icon(icon, color: color),
        title: Text(title, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 14)),
        subtitle: Text(subtitle, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 12)),
        trailing: const Icon(Icons.chevron_right, size: 18),
        onTap: onTap,
      );
}

class _ReportRow extends StatelessWidget {
  final String label;
  final String value;
  final bool bold;
  final Color? color;

  const _ReportRow(this.label, this.value, {this.bold = false, this.color});

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 6),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          Flexible(
            child: Text(
              label,
              style: TextStyle(fontWeight: bold ? FontWeight.w700 : FontWeight.w500),
            ),
          ),
          const SizedBox(width: 12),
          Text(
            value,
            style: TextStyle(
              fontWeight: bold ? FontWeight.w800 : FontWeight.w600,
              color: color,
            ),
          ),
        ],
      ),
    );
  }
}
