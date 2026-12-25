import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../../core/l10n/app_strings.dart';
import '../../../core/network/api_client.dart';
import '../../../core/theme/app_theme.dart';
import '../../../core/widgets/pdf_view.dart';
import '../../../core/widgets/ui.dart';
import '../../auth/domain/auth_models.dart';
import '../../auth/presentation/auth_provider.dart';
import '../data/finance_api.dart';
import '../data/tax_mode.dart';
import '../../orders/presentation/order_detail_screen.dart';
import 'money_screens.dart';

// ───────────────────────── Finance home ─────────────────────────

class FinanceHomeScreen extends ConsumerWidget {
  const FinanceHomeScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final overview = ref.watch(accountingOverviewProvider);
    final now = ref.watch(pnlProvider(thisPeriod()));
    final prev = ref.watch(pnlProvider(previousPeriod()));
    final close = ref.watch(monthEndProvider(thisPeriod()));
    final taxMode = ref.watch(taxModeProvider).valueOrNull;

    Future<void> reload() async {
      ref.invalidate(pnlProvider(thisPeriod()));
      ref.invalidate(pnlProvider(previousPeriod()));
      ref.invalidate(monthEndProvider(thisPeriod()));
      ref.invalidate(taxModeProvider);
      final _ = await ref.refresh(accountingOverviewProvider.future);
    }

    return Scaffold(
      appBar: AppBar(
        title: Text(s.personaName(Persona.accountant)),
        actions: [
          IconButton(tooltip: s.modAi, onPressed: () => context.push('/assistant'), icon: const Icon(Icons.auto_awesome, color: NexoraColors.accentPurple)),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: reload,
        child: AsyncView(
          value: overview,
          onRetry: () => ref.invalidate(accountingOverviewProvider),
          builder: (data) {
            final k = data.obj('kpis');
            final p = now.valueOrNull;
            final pp = prev.valueOrNull;
            final health = close.valueOrNull?.obj('health');
            return CenteredPageBody(
              child: ListView(
                padding: const EdgeInsets.all(16),
              children: [
                HeroPanel(
                  colors: const [Color(0xFF064E3B), NexoraColors.success],
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(s.t('Cash & bank', 'សាច់ប្រាក់ និងធនាគារ'), style: const TextStyle(color: Colors.white70)),
                      const SizedBox(height: 4),
                      Text(fmtMoney(k.dbl('cashAndBankBalance')), style: const TextStyle(fontSize: 30, fontWeight: FontWeight.w800)),
                      const SizedBox(height: 12),
                      Wrap(spacing: 8, runSpacing: 6, children: [
                        HeroChip(k.flag('isTrialBalanceBalanced') ? s.t('Books balance', 'សៀវភៅស្មើគ្នា') : s.t('Books do not balance', 'សៀវភៅមិនស្មើ'),
                            icon: k.flag('isTrialBalanceBalanced') ? Icons.verified : Icons.warning_amber),
                        if (k.integer('unmatchedBankTransactions') > 0)
                          HeroChip('${k.integer('unmatchedBankTransactions')} ${s.t('bank lines to match', 'ប្រតិបត្តិការធនាគារត្រូវផ្គូផ្គង')}', icon: Icons.compare_arrows),
                      ]),
                    ],
                  ),
                ),
                const SizedBox(height: 12),
                StatGrid(children: [
                  StatCard(
                    label: s.t('Customers owe', 'អតិថិជនជំពាក់'),
                    value: fmtCompactMoney(k.dbl('accountsReceivable')),
                    hint: '${k.integer('arOverdueCount')} ${s.t('unpaid orders', 'ការបញ្ជាទិញមិនទាន់បង់')}',
                    icon: Icons.call_received,
                    color: NexoraColors.warning,
                    onTap: () => context.push('/finance/receivables'),
                  ),
                  StatCard(
                    label: s.t('We owe suppliers', 'យើងជំពាក់អ្នកផ្គត់ផ្គង់'),
                    value: fmtCompactMoney(k.dbl('accountsPayable')),
                    hint: '${k.integer('apOpenCount')} ${s.t('open bills', 'វិក្កយបត្របើក')}',
                    icon: Icons.call_made,
                    color: NexoraColors.danger,
                    onTap: () => context.push('/money/bills?view=UNPAID'),
                  ),
                  StatCard(
                    label: s.t('VAT payable', 'អាករត្រូវបង់'),
                    value: taxMode?.noVat == true ? s.t('No VAT', 'គ្មានអតប') : fmtCompactMoney(k.dbl('vatPayable')),
                    hint: taxMode == null ? null : taxModeLabel(s, taxMode.mode),
                    icon: Icons.account_balance,
                    color: NexoraColors.accentPurple,
                    onTap: () => showTaxModeSheet(context, ref),
                  ),
                  StatCard(label: s.t('Total assets', 'ទ្រព្យសកម្មសរុប'), value: fmtCompactMoney(k.dbl('totalAssets')), icon: Icons.business_center_outlined, color: NexoraColors.primaryBlue),
                ]),
                const _MoneyOutCard(),
                SectionTitle(s.t('Smart Banking & Treasury', 'ធនាគារ និងហិរញ្ញវត្ថុ')),
                ActionTile(
                  icon: Icons.account_balance_wallet_rounded,
                  color: const Color(0xFF4F46E5),
                  title: s.t('Smart Banking', 'ធនាគារ និងហិរញ្ញវត្ថុ'),
                  subtitle: s.t('Bank register, write checks, deposits, transfers & loans', 'បញ្ជីធនាគារ មូលប្បទានប័ត្រ ដាក់ប្រាក់ ផ្ទេរប្រាក់ និងកម្ចី'),
                  onTap: () => context.push('/banking'),
                ),
                SectionTitle(s.t('Profit this month', 'ប្រាក់ចំណេញខែនេះ'), trailing: Text(thisPeriod(), style: const TextStyle(color: NexoraColors.mutedText))),
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(14),
                    child: p == null
                        ? const Center(child: Padding(padding: EdgeInsets.all(12), child: CircularProgressIndicator()))
                        : Column(children: [
                            _CompareRow(label: s.t('Revenue', 'ចំណូល'), now: p.dbl('totalRevenue'), before: pp?.dbl('totalRevenue')),
                            _CompareRow(label: s.t('Gross profit', 'ប្រាក់ចំណេញដុល'), now: p.dbl('grossProfit'), before: pp?.dbl('grossProfit')),
                            _CompareRow(label: s.t('Expenses', 'ចំណាយ'), now: p.dbl('totalOperatingExpenses'), before: pp?.dbl('totalOperatingExpenses'), lowerIsBetter: true),
                            const Divider(),
                            _CompareRow(label: s.t('Net profit', 'ប្រាក់ចំណេញសុទ្ធ'), now: p.dbl('netIncome'), before: pp?.dbl('netIncome'), bold: true),
                            Padding(
                              padding: const EdgeInsets.only(top: 6),
                              child: Text(s.t('Compared with ${previousPeriod()}', 'ធៀបនឹង ${previousPeriod()}'), style: const TextStyle(fontSize: 12, color: NexoraColors.mutedText)),
                            ),
                          ]),
                  ),
                ),
                if (health != null) ...[
                  SectionTitle(s.t('Month-end', 'បិទខែ')),
                  ActionTile(
                    icon: Icons.health_and_safety_outlined,
                    color: _gradeColor(health.str('grade')),
                    title: '${s.t('Books health', 'សុខភាពសៀវភៅ')} ${health.integer('score')}/100 · ${health.str('grade')}',
                    subtitle: health.integer('blockers') > 0
                        ? s.t('${health.integer('blockers')} problems block closing', 'មានបញ្ហា ${health.integer('blockers')} រារាំងការបិទខែ')
                        : (s.isKm ? health.str('gradeLabelKm') : health.str('gradeLabel')),
                    onTap: () => context.push('/finance/close'),
                  ),
                ],
                SectionTitle(s.t('Tax (GDT)', 'ពន្ធ (អពដ)')),
                ActionTile(
                  key: const Key('finance-tax-mode'),
                  icon: Icons.receipt_long_outlined,
                  color: NexoraColors.accentPurple,
                  title: s.t('Does the company charge VAT?', 'តើក្រុមហ៊ុនគិតអតបដែរឬទេ?'),
                  subtitle: taxMode == null ? '…' : taxModeLabel(s, taxMode.mode),
                  onTap: () => showTaxModeSheet(context, ref),
                ),
                SectionTitle(s.t('Print reports', 'បោះពុម្ពរបាយការណ៍')),
                const ReportPrintCard(),
                const SizedBox(height: 16),
              ],
            ),
            );
          },
        ),
      ),
    );
  }
}

Color _gradeColor(String grade) => switch (grade) {
      'A' => NexoraColors.success,
      'B' => NexoraColors.primaryBlue,
      'C' => NexoraColors.warning,
      _ => NexoraColors.danger,
    };

class _CompareRow extends StatelessWidget {
  final String label;
  final double now;
  final double? before;
  final bool bold;
  final bool lowerIsBetter;
  const _CompareRow({required this.label, required this.now, this.before, this.bold = false, this.lowerIsBetter = false});

  @override
  Widget build(BuildContext context) {
    final b = before;
    final diff = b == null ? null : now - b;
    final good = diff == null || diff == 0 ? null : (lowerIsBetter ? diff < 0 : diff > 0);
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 5),
      child: Row(
        children: [
          Expanded(child: Text(label, style: TextStyle(fontWeight: bold ? FontWeight.w800 : FontWeight.w500))),
          Text(fmtMoney(now), style: TextStyle(fontWeight: bold ? FontWeight.w800 : FontWeight.w700)),
          if (diff != null && diff.abs() >= 0.01) ...[
            const SizedBox(width: 8),
            Icon(diff > 0 ? Icons.arrow_upward : Icons.arrow_downward, size: 14, color: good == true ? NexoraColors.success : NexoraColors.danger),
            Text(fmtCompactMoney(diff.abs()), style: TextStyle(fontSize: 12, color: good == true ? NexoraColors.success : NexoraColors.danger)),
          ],
        ],
      ),
    );
  }
}

// ───────────────────────── Receivables & payables ─────────────────────────

class ReceivablesScreen extends ConsumerStatefulWidget {
  final bool payables;
  const ReceivablesScreen({super.key, this.payables = false});

  @override
  ConsumerState<ReceivablesScreen> createState() => _ReceivablesScreenState();
}

class _ReceivablesScreenState extends ConsumerState<ReceivablesScreen> {
  late bool _ap = widget.payables;
  String _bucket = '';

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final async = ref.watch(agingProvider);
    final canOpenOrders = ref.watch(authProvider).bootstrap?.permissions.canRead('sales_commerce') ?? false;
    final canRecordPayment = ref.watch(authProvider).bootstrap?.permissions.canWrite('sales_commerce') ?? false;
    const buckets = ['0-30', '31-60', '61-90', '90+'];

    final isAccountant = ref.watch(activePersonaProvider) == Persona.accountant;
    final showBack = context.canPop() || !isAccountant;

    return Scaffold(
      appBar: AppBar(
        leading: showBack
            ? BackButton(
                onPressed: () {
                  if (context.canPop()) {
                    context.pop();
                  } else {
                    context.go('/home');
                  }
                },
              )
            : null,
        title: Text(_ap ? s.t('Supplier bills', 'វិក្កយបត្រអ្នកផ្គត់ផ្គង់') : s.t('Customers owe', 'អតិថិជនជំពាក់')),
        bottom: PreferredSize(
          preferredSize: const Size.fromHeight(52),
          child: Padding(
            padding: const EdgeInsets.fromLTRB(12, 0, 12, 10),
            child: SizedBox(
              width: double.infinity,
              child: SegmentedButton<bool>(
                showSelectedIcon: false,
                segments: [
                  ButtonSegment(value: false, label: Text(s.t('Receivable', 'ត្រូវទទួល'))),
                  ButtonSegment(value: true, label: Text(s.t('Payable', 'ត្រូវបង់'))),
                ],
                selected: {_ap},
                onSelectionChanged: (v) => setState(() {
                  _ap = v.first;
                  _bucket = '';
                }),
              ),
            ),
          ),
        ),
      ),
      body: RefreshIndicator(
        onRefresh: () => ref.refresh(agingProvider.future),
        child: AsyncView(
          value: async,
          onRetry: () => ref.invalidate(agingProvider),
          builder: (data) {
            final all = data.list(_ap ? 'apItems' : 'arItems');
            final total = data.dbl(_ap ? 'apTotal' : 'arTotal');
            final byBucket = {for (final b in buckets) b: all.where((i) => i.str('bucket') == b).fold<double>(0, (t, i) => t + i.dbl('balance'))};
            final items = (_bucket.isEmpty ? all : all.where((i) => i.str('bucket') == _bucket).toList())
              ..sort((a, b) => b.dbl('balance').compareTo(a.dbl('balance')));
            return ListView(
              padding: const EdgeInsets.all(16),
              children: [
                Text(fmtMoney(total), style: const TextStyle(fontSize: 28, fontWeight: FontWeight.w800)),
                Text('${all.length} ${_ap ? s.t('open bills', 'វិក្កយបត្របើក') : s.t('unpaid orders', 'ការបញ្ជាទិញមិនទាន់បង់')}', style: const TextStyle(color: NexoraColors.mutedText)),
                const SizedBox(height: 12),
                Row(children: [
                  for (final b in buckets)
                    Expanded(
                      child: Padding(
                        padding: const EdgeInsets.only(right: 6),
                        child: InkWell(
                          borderRadius: BorderRadius.circular(12),
                          onTap: () => setState(() => _bucket = _bucket == b ? '' : b),
                          child: Container(
                            padding: const EdgeInsets.symmetric(vertical: 10, horizontal: 6),
                            decoration: BoxDecoration(
                              color: (_bucket == b ? _bucketColor(b) : NexoraColors.borderLight).withValues(alpha: _bucket == b ? 0.15 : 0.35),
                              borderRadius: BorderRadius.circular(12),
                              border: Border.all(color: _bucket == b ? _bucketColor(b) : Colors.transparent),
                            ),
                            child: Column(children: [
                              Text('$b ${s.t('days', 'ថ្ងៃ')}', style: TextStyle(fontSize: 11, color: _bucketColor(b), fontWeight: FontWeight.w700)),
                              const SizedBox(height: 2),
                              FittedBox(child: Text(fmtCompactMoney(byBucket[b] ?? 0), style: const TextStyle(fontWeight: FontWeight.w800))),
                            ]),
                          ),
                        ),
                      ),
                    ),
                ]),
                const SizedBox(height: 12),
                if (items.isEmpty)
                  EmptyState(icon: Icons.check_circle_outline, title: s.t('Nothing owed here', 'គ្មានការជំពាក់')),
                for (final i in items)
                  _ap
                      ? ActionTile(
                          icon: Icons.description_outlined,
                          color: _bucketColor(i.str('bucket')),
                          title: '${i.str('supplierName')} · ${fmtMoney(i.dbl('balance'))}',
                          subtitle: '${i.str('billNumber')} · ${s.t('due', 'ផុតកំណត់')} ${fmtDate(i.date('dueDate') ?? i.date('billDate'))} · ${i.str('bucket')} ${s.t('days', 'ថ្ងៃ')}',
                          onTap: () => context.push('/money/bills?view=UNPAID'),
                        )
                      : ActionTile(
                          icon: Icons.person_outline,
                          color: _bucketColor(i.str('bucket')),
                          title: '${i.str('customerName')} · ${fmtMoney(i.dbl('balance'))}',
                          subtitle: [
                            i.str('orderNumber'),
                            fmtDate(i.date('orderDate')),
                            if (i.strOrNull('customerPhone') != null) i.str('customerPhone'),
                            '${s.t('paid', 'បានបង់')} ${fmtMoney(i.dbl('paidAmount'))} / ${fmtMoney(i.dbl('grandTotal'))}',
                          ].join(' · '),
                          onTap: () => _openCustomerOweDetail(context, i, s, canOpenOrders, canRecordPayment),
                          trailing: canRecordPayment
                              ? IconButton(
                                  key: Key('ar-pay-${i.str('id')}'),
                                  tooltip: s.t('Record payment', 'កត់ត្រាការបង់ប្រាក់'),
                                  icon: const Icon(Icons.add_card, color: NexoraColors.success),
                                  onPressed: () async {
                                    final done = await showModalBottomSheet<bool>(
                                      context: context,
                                      isScrollControlled: true,
                                      showDragHandle: true,
                                      builder: (_) => OrderPaymentSheet(orderId: i.str('id'), balance: i.dbl('balance'), currency: i.strOrNull('currency') ?? 'USD'),
                                    );
                                    if (done == true) {
                                      ref.invalidate(agingProvider);
                                      ref.invalidate(accountingOverviewProvider);
                                    }
                                  },
                                )
                              : null,
                        ),
              ],
            );
          },
        ),
      ),
    );
  }

  Future<void> _openCustomerOweDetail(
    BuildContext context,
    Map<String, dynamic> item,
    AppStrings s,
    bool canOpenOrders,
    bool canRecordPayment,
  ) async {
    final currency = item.strOrNull('currency') ?? 'USD';
    final phone = item.strOrNull('customerPhone');
    final orderId = item.str('id');
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (ctx) => Padding(
        padding: EdgeInsets.fromLTRB(20, 4, 20, MediaQuery.of(ctx).viewInsets.bottom + 24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                CircleAvatar(
                  radius: 22,
                  backgroundColor: _bucketColor(item.str('bucket')).withValues(alpha: 0.14),
                  child: Icon(Icons.person_outline, color: _bucketColor(item.str('bucket'))),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(item.str('customerName'), style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w800)),
                      if (phone != null && phone.isNotEmpty)
                        Text(phone, style: const TextStyle(fontSize: 13, color: NexoraColors.mutedText)),
                    ],
                  ),
                ),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                  decoration: BoxDecoration(
                    color: _bucketColor(item.str('bucket')).withValues(alpha: 0.14),
                    borderRadius: BorderRadius.circular(99),
                  ),
                  child: Text(
                    '${item.str('bucket')} ${s.t('days', 'ថ្ងៃ')}',
                    style: TextStyle(fontSize: 12, fontWeight: FontWeight.w800, color: _bucketColor(item.str('bucket'))),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 16),
            Card(
              margin: EdgeInsets.zero,
              child: Padding(
                padding: const EdgeInsets.all(14),
                child: Column(
                  children: [
                    _detailRow(s.t('Order / Invoice', 'ការបញ្ជាទិញ / វិក្កយបត្រ'), item.str('orderNumber')),
                    const Divider(height: 16),
                    _detailRow(s.t('Order Date', 'កាលបរិច្ឆេទ'), fmtDate(item.date('orderDate'))),
                    const Divider(height: 16),
                    _detailRow(s.t('Grand Total', 'សរុបទាំងអស់'), fmtMoney(item.dbl('grandTotal'), currency)),
                    const Divider(height: 16),
                    _detailRow(s.t('Paid Amount', 'បានបង់'), fmtMoney(item.dbl('paidAmount'), currency), valueColor: NexoraColors.success),
                    const Divider(height: 16),
                    _detailRow(s.t('Balance Owed', 'នៅជំពាក់'), fmtMoney(item.dbl('balance'), currency), valueColor: NexoraColors.danger, bold: true),
                  ],
                ),
              ),
            ),
            const SizedBox(height: 16),
            Row(
              children: [
                if (canOpenOrders && orderId.isNotEmpty)
                  Expanded(
                    child: OutlinedButton.icon(
                      onPressed: () {
                        Navigator.pop(ctx);
                        context.push('/orders/$orderId');
                      },
                      icon: const Icon(Icons.receipt_long_outlined, size: 18),
                      label: Text(s.t('View Order', 'មើលការបញ្ជាទិញ')),
                    ),
                  ),
                if (canOpenOrders && orderId.isNotEmpty && canRecordPayment) const SizedBox(width: 10),
                if (canRecordPayment)
                  Expanded(
                    child: FilledButton.icon(
                      onPressed: () async {
                        Navigator.pop(ctx);
                        final done = await showModalBottomSheet<bool>(
                          context: context,
                          isScrollControlled: true,
                          showDragHandle: true,
                          builder: (_) => OrderPaymentSheet(orderId: orderId, balance: item.dbl('balance'), currency: currency),
                        );
                        if (done == true) {
                          ref.invalidate(agingProvider);
                          ref.invalidate(accountingOverviewProvider);
                        }
                      },
                      icon: const Icon(Icons.add_card, size: 18),
                      label: Text(s.t('Record Payment', 'កត់ត្រាការបង់')),
                    ),
                  ),
              ],
            ),
          ],
        ),
      ),
    );
  }

  Widget _detailRow(String label, String value, {Color? valueColor, bool bold = false}) => Row(
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          Text(label, style: const TextStyle(fontSize: 13, color: NexoraColors.mutedText)),
          Text(
            value,
            style: TextStyle(fontSize: bold ? 15 : 13.5, fontWeight: bold ? FontWeight.w800 : FontWeight.w600, color: valueColor),
          ),
        ],
      );

  static Color _bucketColor(String b) => switch (b) {
        '0-30' => NexoraColors.primaryBlue,
        '31-60' => NexoraColors.warning,
        '61-90' => const Color(0xFFEA580C),
        _ => NexoraColors.danger,
      };
}

// ───────────────────────── Payments received ─────────────────────────

class PaymentsReceivedScreen extends ConsumerStatefulWidget {
  const PaymentsReceivedScreen({super.key});

  @override
  ConsumerState<PaymentsReceivedScreen> createState() => _PaymentsReceivedScreenState();
}

class _PaymentsReceivedScreenState extends ConsumerState<PaymentsReceivedScreen> {
  String _period = thisPeriod();

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final async = ref.watch(paymentsReceivedProvider(_period));
    final periods = {
      thisPeriod(): s.t('This month', 'ខែនេះ'),
      previousPeriod(): s.t('Last month', 'ខែមុន'),
      '': s.t('All', 'ទាំងអស់'),
    };
    return Scaffold(
      appBar: AppBar(title: Text(s.t('Payments received', 'ប្រាក់ទទួលបាន'))),
      body: RefreshIndicator(
        onRefresh: () => ref.refresh(paymentsReceivedProvider(_period).future),
        child: AsyncView(
          value: async,
          onRetry: () => ref.invalidate(paymentsReceivedProvider(_period)),
          builder: (data) {
            final items = data.list('items');
            final byMethod = data.obj('byMethod');
            return ListView(
              padding: const EdgeInsets.all(16),
              children: [
                Wrap(spacing: 6, children: [
                  for (final e in periods.entries) ChoiceChip(label: Text(e.value), selected: _period == e.key, onSelected: (_) => setState(() => _period = e.key)),
                ]),
                const SizedBox(height: 12),
                Text(fmtMoney(data.dbl('total')), style: const TextStyle(fontSize: 28, fontWeight: FontWeight.w800)),
                Text('${items.length} ${s.t('payments', 'ការទូទាត់')}', style: const TextStyle(color: NexoraColors.mutedText)),
                if (byMethod.isNotEmpty) ...[
                  const SizedBox(height: 10),
                  Wrap(spacing: 6, runSpacing: 6, children: [
                    for (final e in byMethod.entries) StatusPill('${humanize(e.key)} ${fmtMoney(toDouble(e.value))}', color: NexoraColors.success),
                  ]),
                ],
                const SizedBox(height: 12),
                if (items.isEmpty) EmptyState(icon: Icons.payments_outlined, title: s.t('No payments in this period', 'មិនមានការទូទាត់')),
                for (final p in items)
                  ActionTile(
                    icon: Icons.payments_outlined,
                    color: p.str('status') == 'REFUNDED' ? NexoraColors.danger : NexoraColors.success,
                    title: '${fmtMoney(p.dbl('amount'), p.str('currency', 'USD'))} · ${humanize(p.str('method'))}',
                    subtitle: [
                      p.obj('order').str('orderNumber'),
                      p.obj('order').str('customerName'),
                      fmtDateTime(p.date('createdAt')),
                      if (p.strOrNull('reference') != null) p.str('reference'),
                    ].where((e) => e.isNotEmpty).join(' · '),
                    trailing: p.str('status') == 'REFUNDED' ? StatusPill.forStatus('REFUNDED') : null,
                  ),
              ],
            );
          },
        ),
      ),
    );
  }
}

// ───────────────────────── Month-end ─────────────────────────

class MonthEndScreen extends ConsumerStatefulWidget {
  const MonthEndScreen({super.key});

  @override
  ConsumerState<MonthEndScreen> createState() => _MonthEndScreenState();
}

class _MonthEndScreenState extends ConsumerState<MonthEndScreen> {
  String _period = thisPeriod();
  bool _running = false;

  bool get _isAdmin => ref.read(authProvider).bootstrap?.permissions.isManager ?? false;

  Future<void> _run(int blockers) async {
    final s = AppStrings.of(ref);
    setState(() => _running = true);
    try {
      final res = await ref.read(apiClientProvider).postJson('/accounting/close/$_period/run', data: {'lock': true});
      if (!mounted) return;
      ref.invalidate(monthEndProvider(_period));
      final actions = res.list('actions');
      await showDialog<void>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text(res.flag('locked') ? s.t('$_period is closed', 'បានបិទ $_period') : s.t('Done — month still open', 'រួចរាល់ — ខែនៅបើក')),
          content: SingleChildScrollView(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
              Text('${s.t('Health', 'សុខភាព')} ${res.integer('scoreBefore')} → ${res.obj('state').obj('health').integer('score')}/100',
                  style: const TextStyle(fontWeight: FontWeight.w700)),
              if (res.strOrNull('lockSkippedReason') != null) Padding(padding: const EdgeInsets.only(top: 6), child: Text(res.str('lockSkippedReason'))),
              const SizedBox(height: 8),
              for (final a in actions.where((a) => a.str('result') != 'NOTHING_TO_DO'))
                Padding(
                  padding: const EdgeInsets.only(bottom: 6),
                  child: Text('• ${a.str('title')}: ${((a['messages'] as List?) ?? const []).map((m) => m.toString()).join(' ')}'.trim()),
                ),
            ]),
          ),
          actions: [FilledButton(onPressed: () => Navigator.pop(ctx), child: Text(s.t('OK', 'យល់ព្រម')))],
        ),
      );
    } catch (e) {
      if (mounted) showSnack(context, e.toString(), error: true);
    } finally {
      if (mounted) setState(() => _running = false);
    }
  }

  /// What tapping an open problem does: open the screen that fixes it, or run its fix.
  Future<void> _checkAction(Map<String, dynamic> c, bool open) async {
    final s = AppStrings.of(ref);
    final code = c.str('code');
    switch (code) {
      case 'BILLS_DRAFT':
        context.push('/money/bills?view=WAITING');
        return;
      case 'BILLS_OVERDUE':
        context.push('/money/bills?view=UNPAID');
        return;
      case 'AR_OVERDUE':
        context.go('/finance/receivables');
        return;
    }
    if (!open || !_isAdmin || c['fix'] == null) {
      final items = c.list('items');
      if (items.isEmpty) return;
      await showModalBottomSheet<void>(
        context: context,
        showDragHandle: true,
        builder: (ctx) => ListView(padding: const EdgeInsets.fromLTRB(16, 0, 16, 24), shrinkWrap: true, children: [
          Text(s.isKm ? c.str('titleKm') : c.str('title'), style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 16)),
          const SizedBox(height: 8),
          for (final i in items.take(30))
            ListTile(
              contentPadding: EdgeInsets.zero,
              title: Text(i.str('label')),
              subtitle: i.strOrNull('detail') != null ? Text(i.str('detail')) : null,
              trailing: i['amount'] != null ? Text(fmtMoney(i.dbl('amount'))) : null,
            ),
        ]),
      );
      return;
    }
    if (code == 'TAX_PAYMENT') {
      showSnack(context, s.t('Record the tax payment on the web (needs the bank reference and filing number).', 'កត់ត្រាការបង់ពន្ធលើវេប។'));
      return;
    }
    final label = c.strOrNull('fixLabel') ?? s.t('Fix', 'កែ');
    final ok = await confirmDialog(
      context,
      title: label,
      message: c.str('fix') == 'REVIEW'
          ? s.t('This changes amounts already in the books. Continue?', 'វានឹងកែចំនួនដែលមានក្នុងសៀវភៅរួច។ បន្ត?')
          : (s.isKm ? c.str('summaryKm') : c.str('summary')),
      confirmLabel: label,
    );
    if (!ok || !mounted) return;
    final done = await runAction(context, () async {
      final res = await ref.read(apiClientProvider).postJson('/accounting/close/$_period/fix', data: {'code': code});
      final msgs = ((res['messages'] as List?) ?? const []).map((m) => m.toString()).toList();
      if (mounted && msgs.isNotEmpty) showSnack(context, msgs.join(' '));
    });
    if (done) ref.invalidate(monthEndProvider(_period));
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final async = ref.watch(monthEndProvider(_period));
    return Scaffold(
      appBar: AppBar(
        title: Text(s.t('Month-end close', 'បិទបញ្ជីខែ')),
        actions: [
          IconButton(onPressed: () => setState(() => _period = previousPeriod(_period)), icon: const Icon(Icons.chevron_left)),
          Center(child: Text(_period, style: const TextStyle(fontWeight: FontWeight.w700))),
          IconButton(
            onPressed: _period == thisPeriod() ? null : () => setState(() => _period = _nextPeriod(_period)),
            icon: const Icon(Icons.chevron_right),
          ),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: () => ref.refresh(monthEndProvider(_period).future),
        child: AsyncView(
          value: async,
          onRetry: () => ref.invalidate(monthEndProvider(_period)),
          builder: (data) {
            final h = data.obj('health');
            final period = data.obj('period');
            final checks = data.list('checks');
            final pnl = data.obj('pnl');
            final tax = data.obj('tax');
            final color = _gradeColor(h.str('grade'));
            return ListView(
              padding: const EdgeInsets.all(16),
              children: [
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(16),
                    child: Row(children: [
                      SizedBox(
                        width: 76,
                        height: 76,
                        child: Stack(alignment: Alignment.center, children: [
                          CircularProgressIndicator(value: h.integer('score') / 100, strokeWidth: 8, color: color, backgroundColor: color.withValues(alpha: 0.12)),
                          Text(h.str('grade'), style: TextStyle(fontSize: 26, fontWeight: FontWeight.w800, color: color)),
                        ]),
                      ),
                      const SizedBox(width: 16),
                      Expanded(
                        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                          Text('${h.integer('score')}/100', style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w800)),
                          Text(s.isKm ? h.str('gradeLabelKm') : h.str('gradeLabel'), style: const TextStyle(color: NexoraColors.mutedText)),
                          const SizedBox(height: 6),
                          Wrap(spacing: 6, runSpacing: 4, children: [
                            StatusPill.forStatus(period.str('status'), label: period.str('status') == 'CLOSED' ? s.t('Closed', 'បានបិទ') : s.t('Open', 'បើក')),
                            if (h.integer('blockers') > 0) StatusPill('${h.integer('blockers')} ${s.t('blockers', 'ឧបសគ្គ')}', color: NexoraColors.danger),
                          ]),
                        ]),
                      ),
                    ]),
                  ),
                ),
                SectionTitle(s.t('Checks', 'ការត្រួតពិនិត្យ')),
                for (final c in checks)
                  Card(
                    margin: const EdgeInsets.only(bottom: 8),
                    child: ListTile(
                      leading: Icon(
                        switch (c.str('status')) { 'PASS' => Icons.check_circle, 'WARN' => Icons.error_outline, _ => Icons.cancel },
                        color: statusColor(c.str('status')),
                      ),
                      title: Text(s.isKm && c.strOrNull('titleKm') != null ? c.str('titleKm') : c.str('title'), style: const TextStyle(fontWeight: FontWeight.w700)),
                      subtitle: Text(s.isKm && c.strOrNull('summaryKm') != null ? c.str('summaryKm') : c.str('summary')),
                      trailing: c.flag('blocking') && c.str('status') == 'FAIL' ? StatusPill(s.t('Blocks', 'រារាំង'), color: NexoraColors.danger) : null,
                      onTap: c.str('status') == 'PASS' ? null : () => _checkAction(c, period.str('status') == 'OPEN' || period.str('status').isEmpty),
                    ),
                  ),
                SectionTitle(s.t('Result', 'លទ្ធផល')),
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(14),
                    child: Column(children: [
                      InfoRow(s.t('Revenue', 'ចំណូល'), fmtMoney(pnl.dbl('totalRevenue'))),
                      InfoRow(s.t('Gross profit', 'ប្រាក់ចំណេញដុល'), fmtMoney(pnl.dbl('grossProfit'))),
                      InfoRow(s.t('Expenses', 'ចំណាយ'), fmtMoney(pnl.dbl('totalOperatingExpenses'))),
                      InfoRow(s.t('Profit before tax', 'ប្រាក់ចំណេញមុនពន្ធ'), fmtMoney(pnl.dbl('profitBeforeTax')), bold: true),
                      if (tax.isNotEmpty) InfoRow(s.t('Estimated tax', 'ពន្ធប៉ាន់ស្មាន'), fmtMoney(tax.dbl('estimatedTotalTaxUsd'))),
                      if (tax.strOrNull('returnStatus') != null) InfoRow(s.t('Tax return', 'លិខិតប្រកាសពន្ធ'), humanize(tax.str('returnStatus'))),
                    ]),
                  ),
                ),
                const SizedBox(height: 12),
                if (period.str('status') != 'CLOSED' && period.str('status') != 'LOCKED' && _isAdmin) ...[
                  FilledButton.icon(
                    key: const Key('month-end-run'),
                    onPressed: _running ? null : () => _run(h.integer('blockers')),
                    icon: _running
                        ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                        : const Icon(Icons.auto_fix_high),
                    label: Text(_running
                        ? s.t('Working…', 'កំពុងធ្វើ…')
                        : period.flag('ended')
                            ? s.t('Fix automatically & close $_period', 'កែស្វ័យប្រវត្តិ និងបិទ $_period')
                            : s.t('Fix automatically (month not ended yet)', 'កែស្វ័យប្រវត្តិ (ខែមិនទាន់ចប់)')),
                  ),
                  const SizedBox(height: 6),
                  Text(
                    s.t('Posts missing sales and payments, prepares the tax return, then locks the month when nothing blocks it. Tap a problem above for its fix.',
                        'កត់ត្រាការលក់ និងការបង់ដែលខ្វះ រៀបចំលិខិតប្រកាសពន្ធ ហើយចាក់សោខែនៅពេលគ្មានឧបសគ្គ។ ចុចលើបញ្ហាខាងលើដើម្បីកែ។'),
                    style: const TextStyle(fontSize: 12, color: NexoraColors.mutedText),
                  ),
                ] else if (!_isAdmin)
                  Text(s.t('An owner or admin closes the month.', 'ម្ចាស់ ឬអ្នកគ្រប់គ្រងជាអ្នកបិទខែ។'), style: const TextStyle(fontSize: 12, color: NexoraColors.mutedText)),
                const SizedBox(height: 16),
              ],
            );
          },
        ),
      ),
    );
  }

  static String _nextPeriod(String key) {
    final d = DateTime(int.parse(key.substring(0, 4)), int.parse(key.substring(5, 7)) + 1);
    return periodKeyOf(d);
  }
}


/// Financial statements as PDF, to print or share (same reports as the web).
class ReportPrintCard extends ConsumerWidget {
  const ReportPrintCard({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final month = thisPeriod();
    final last = previousPeriod();
    final reports = [
      (Icons.trending_up, s.t('Profit & loss · $month', 'ចំណេញ និងខាត · $month'), 'pnl', <String, dynamic>{'period': month}),
      (Icons.trending_up, s.t('Profit & loss · $last', 'ចំណេញ និងខាត · $last'), 'pnl', <String, dynamic>{'period': last}),
      (Icons.account_balance_outlined, s.t('Balance sheet (today)', 'តារាងតុល្យការ (ថ្ងៃនេះ)'), 'balance-sheet', <String, dynamic>{}),
      (Icons.table_rows_outlined, s.t('Trial balance', 'តារាងតុល្យភាពសាកល្បង'), 'trial-balance', <String, dynamic>{}),
    ];
    return Card(
      child: Column(
        children: [
          for (final r in reports)
            ListTile(
              leading: Icon(r.$1, color: NexoraColors.success),
              title: Text(r.$2),
              trailing: const Icon(Icons.print_outlined),
              onTap: () => openPdf(
                context,
                title: r.$2,
                path: '/accounting/reports/${r.$3}/pdf',
                query: r.$4,
                fileName: 'AutoBooks-${r.$3}-${r.$4['period'] ?? 'today'}',
              ),
            ),
        ],
      ),
    );
  }
}

/// Money going out: record an expense from a receipt photo, bills to approve and pay, payroll and staff claims.
class _MoneyOutCard extends ConsumerWidget {
  const _MoneyOutCard();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final p = ref.watch(authProvider).bootstrap?.permissions;
    final c = ref.watch(billsProvider('WAITING')).valueOrNull?.obj('counts');
    final waiting = c?.integer('waiting') ?? 0;
    final unpaid = c?.integer('unpaid') ?? 0;
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      SectionTitle(s.t('Money out', 'លុយចេញ')),
      Row(children: [
        Expanded(
          child: FilledButton.icon(
            key: const Key('finance-add-expense'),
            style: FilledButton.styleFrom(padding: const EdgeInsets.symmetric(vertical: 14)),
            onPressed: () async {
              final saved = await context.push<bool>('/money/expense');
              if (saved == true) {
                ref.invalidate(billsProvider('WAITING'));
                ref.invalidate(accountingOverviewProvider);
              }
            },
            icon: const Icon(Icons.document_scanner_outlined),
            label: Text(s.t('Add expense', 'បន្ថែមចំណាយ')),
          ),
        ),
        const SizedBox(width: 8),
        Expanded(
          child: OutlinedButton.icon(
            style: OutlinedButton.styleFrom(padding: const EdgeInsets.symmetric(vertical: 14)),
            onPressed: () => context.push('/money/bills?view=${waiting > 0 ? 'WAITING' : 'UNPAID'}'),
            icon: const Icon(Icons.receipt_long_outlined),
            label: Text(s.t('Bills', 'វិក្កយបត្រ')),
          ),
        ),
      ]),
      const SizedBox(height: 8),
      if (waiting > 0)
        ActionTile(
          icon: Icons.hourglass_top,
          color: NexoraColors.warning,
          title: s.t('$waiting expenses waiting approval', 'ចំណាយ $waiting រង់ចាំអនុម័ត'),
          subtitle: fmtMoney(c!.dbl('waitingAmount')),
          onTap: () => context.push('/money/bills?view=WAITING'),
        ),
      if (unpaid > 0)
        ActionTile(
          icon: Icons.call_made,
          color: (c?.integer('overdue') ?? 0) > 0 ? NexoraColors.danger : NexoraColors.primaryBlue,
          title: s.t('$unpaid bills to pay · ${fmtMoney(c!.dbl('unpaidAmount'))}', 'វិក្កយបត្រ $unpaid ត្រូវបង់ · ${fmtMoney(c.dbl('unpaidAmount'))}'),
          subtitle: (c.integer('overdue')) > 0 ? s.t('${c.integer('overdue')} overdue', '${c.integer('overdue')} ហួសកំណត់') : null,
          onTap: () => context.push('/money/bills?view=UNPAID'),
        ),
      if (p != null && p.canRead('payroll_hr'))
        ActionTile(
          icon: Icons.payments_outlined,
          color: NexoraColors.accentPurple,
          title: s.t('Payroll', 'បញ្ជីប្រាក់ខែ'),
          subtitle: s.t('Check, approve and pay salaries', 'ពិនិត្យ អនុម័ត និងបង់ប្រាក់ខែ'),
          onTap: () => context.push('/payroll'),
        ),
      if (p != null && p.isManager)
        ActionTile(
          icon: Icons.receipt_outlined,
          color: NexoraColors.primaryBlue,
          title: s.t('Staff expense claims', 'ការទាមទារចំណាយបុគ្គលិក'),
          onTap: () => context.push('/team/claims'),
        ),
    ]);
  }
}
