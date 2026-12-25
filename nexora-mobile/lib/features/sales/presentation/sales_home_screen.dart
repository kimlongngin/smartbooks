import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../core/alerts/order_alerts.dart';
import 'package:go_router/go_router.dart';
import '../../../core/l10n/app_strings.dart';
import '../../../core/theme/app_theme.dart';
import '../../../core/widgets/ui.dart';
import '../../auth/domain/auth_models.dart';
import '../../auth/presentation/auth_provider.dart';
import '../../orders/presentation/orders_screen.dart';
import '../../quotations/quotations_screens.dart';
import '../../ai_sales/ai_sales_screen.dart';

/// { today, month, unpaid, inbox: {mine, unassigned, drafts}, recentOrders, canSell } — this seller's own numbers.
final salesHomeProvider = FutureProvider.autoDispose<Map<String, dynamic>>((ref) {
  return scopedApi(ref).getJson('/mobile/sales-home');
});

class SalesHomeScreen extends ConsumerWidget {
  const SalesHomeScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final async = ref.watch(salesHomeProvider);
    final boot = ref.watch(authProvider).bootstrap;
    final user = boot?.user;
    final canSell = boot?.permissions.canWrite('sales_commerce') ?? false;
    final hasEmployeePortal = boot?.permissions.has(Persona.employee) ?? false;
    return Scaffold(
      appBar: AppBar(
        title: Text(s.personaName(Persona.sales)),
        actions: [
          IconButton(tooltip: s.modAi, onPressed: () => context.push('/assistant'), icon: const Icon(Icons.auto_awesome, color: NexoraColors.accentPurple)),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: () => ref.refresh(salesHomeProvider.future),
        child: AsyncView(
          value: async,
          onRetry: () => ref.invalidate(salesHomeProvider),
          builder: (d) {
            final today = d.obj('today');
            final month = d.obj('month');
            final unpaid = d.obj('unpaid');
            final inbox = d.obj('inbox');
            final recent = d.list('recentOrders');
            final allowPos = canSell || d.flag('canSell');
            return CenteredPageBody(
              child: ListView(
                padding: const EdgeInsets.all(16),
                children: [
                  HeroPanel(
                    colors: const [NexoraColors.navy, NexoraColors.primaryBlue],
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text('${s.t('Hi', 'សួស្តី')} ${user?.name.split(' ').first ?? ''} · ${s.t('your sales today', 'ការលក់របស់អ្នកថ្ងៃនេះ')}',
                            style: const TextStyle(color: Colors.white70)),
                        const SizedBox(height: 4),
                        Text(fmtMoney(today.dbl('revenue')), style: const TextStyle(fontSize: 30, fontWeight: FontWeight.w800)),
                        const SizedBox(height: 12),
                        Wrap(spacing: 8, runSpacing: 6, children: [
                          HeroChip('${today.integer('orders')} ${s.t('orders today', 'ការបញ្ជាទិញថ្ងៃនេះ')}', icon: Icons.receipt_long),
                          HeroChip('${s.t('Month', 'ខែ')} ${fmtCompactMoney(month.dbl('revenue'))}', icon: Icons.calendar_month),
                        ]),
                        const SizedBox(height: 14),
                        Row(
                          children: [
                            if (allowPos) ...[
                              Expanded(
                                child: FilledButton.icon(
                                  style: FilledButton.styleFrom(backgroundColor: Colors.white, foregroundColor: NexoraColors.navy),
                                  onPressed: () => context.push('/sell'),
                                  icon: const Icon(Icons.point_of_sale),
                                  label: Text(s.t('POS Sale', 'លក់ POS'), maxLines: 1, overflow: TextOverflow.ellipsis),
                                ),
                              ),
                              const SizedBox(width: 10),
                            ],
                          Expanded(
                            child: OutlinedButton.icon(
                              style: OutlinedButton.styleFrom(
                                foregroundColor: Colors.white,
                                side: const BorderSide(color: Colors.white70),
                                minimumSize: const Size(0, 48),
                              ),
                              onPressed: () => context.push('/products'),
                              icon: const Icon(Icons.inventory_2_outlined),
                              label: Text(s.t('Products', 'ផលិតផល'), maxLines: 1, overflow: TextOverflow.ellipsis),
                            ),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
                SectionTitle(s.t('Needs you', 'ត្រូវការអ្នក')),
                StatGrid(children: [
                  StatCard(
                    label: s.t('My open chats', 'សាររបស់ខ្ញុំ'),
                    value: '${inbox.integer('mine')}',
                    icon: Icons.forum_outlined,
                    color: NexoraColors.primaryBlue,
                    onTap: () => context.go('/inbox'),
                  ),
                  StatCard(
                    label: s.t('Customers waiting', 'អតិថិជនរង់ចាំ'),
                    value: '${inbox.integer('unassigned')}',
                    icon: Icons.person_add_alt,
                    color: inbox.integer('unassigned') > 0 ? NexoraColors.warning : NexoraColors.success,
                    onTap: () => context.go('/inbox'),
                  ),
                  StatCard(
                    label: s.t('AI replies to check', 'ចម្លើយ AI ត្រូវពិនិត្យ'),
                    value: '${inbox.integer('drafts')}',
                    icon: Icons.auto_awesome,
                    color: NexoraColors.accentPurple,
                    onTap: () => context.go('/inbox'),
                  ),
                  StatCard(
                    label: s.t('Customers owe me', 'អតិថិជនជំពាក់'),
                    value: fmtCompactMoney(unpaid.dbl('balance')),
                    hint: '${unpaid.integer('count')} ${s.t('orders', 'ការបញ្ជាទិញ')}',
                    icon: Icons.request_quote_outlined,
                    color: unpaid.integer('count') > 0 ? NexoraColors.danger : NexoraColors.success,
                    onTap: () => context.go('/orders'),
                  ),
                ]),
                const SizedBox(height: 12),
                if (allowPos)
                  ActionTile(
                    key: const Key('sales-pos'),
                    icon: Icons.point_of_sale_rounded,
                    color: NexoraColors.primaryBlue,
                    title: s.t('POS Sale', 'លក់ POS'),
                    subtitle: s.t('Scan barcode, add to cart, print receipt & KHQR checkout', 'ស្កេនបាកូដ បន្ថែមចូលកន្ត្រក បោះពុម្ពវិក្កយបត្រ និងទូទាត់ KHQR'),
                    onTap: () => context.push('/sell'),
                  ),
                ActionTile(
                  key: const Key('sales-customers'),
                  icon: Icons.people_alt_rounded,
                  color: const Color(0xFF2563EB),
                  title: s.t('Customer Center', 'មជ្ឈមណ្ឌលអតិថិជន'),
                  subtitle: s.t('Customers, leads, balances & quick actions', 'អតិថិជន Lead សមតុល្យ និងសកម្មភាពរហ័ស'),
                  onTap: () => context.push('/customers'),
                ),
                Consumer(builder: (context, ref, _) {
                  // Customers who accepted a quotation and are waiting for the sale to be made.
                  final alerts = ref.watch(orderAlertsProvider);
                  final waiting = alerts.quotes > 0 ? alerts.quotes : ref.watch(quotationsProvider('WAITING')).valueOrNull?.obj('counts').integer('WAITING') ?? 0;
                  return ActionTile(
                    key: const Key('sales-quotations'),
                    icon: Icons.request_quote_outlined,
                    color: waiting > 0 ? NexoraColors.warning : NexoraColors.primaryBlue,
                    title: waiting > 0 ? s.t('Quotations · $waiting waiting for sale', 'សម្រង់តម្លៃ · $waiting រង់ចាំលក់') : s.t('Quotations', 'សម្រង់តម្លៃ'),
                    subtitle: s.t('Share quotes, make the sale when the customer accepts, take the deposit', 'ចែករំលែកសម្រង់តម្លៃ ធ្វើការលក់ពេលអតិថិជនយល់ព្រម ទទួលប្រាក់កក់'),
                    trailing: RedCount(waiting, child: const Icon(Icons.chevron_right)),
                    onTap: () => context.push('/quotations'),
                  );
                }),
                Consumer(builder: (context, ref, _) {
                  final ai = ref.watch(aiSalesProvider).valueOrNull;
                  final drafts = ai?.list('draftList').length ?? 0;
                  final on = ai?.obj('agent').flag('enabled') ?? false;
                  final aiOrders = ref.watch(orderAlertsProvider.select((a) => a.ai));
                  return ActionTile(
                    key: const Key('sales-ai'),
                    icon: Icons.smart_toy_outlined,
                    color: drafts > 0 ? NexoraColors.warning : NexoraColors.accentPurple,
                    title: drafts > 0 ? s.t('AI Sales · $drafts replies to approve', 'AI លក់ · $drafts ចម្លើយត្រូវអនុម័ត') : s.t('AI Sales', 'AI លក់'),
                    subtitle: on
                        ? s.t('Customer chat link & QR, Auto or Suggest per channel, 7-day report', 'តំណឆាត និង QR, ស្វ័យប្រវត្តិ ឬស្នើតាមឆានែល, របាយការណ៍ ៧ ថ្ងៃ')
                        : s.t('AI salesperson is off · tap to set up', 'AI បិទ · ចុចដើម្បីរៀបចំ'),
                    trailing: RedCount(aiOrders, child: const Icon(Icons.chevron_right)),
                    onTap: () => context.push('/ai-sales'),
                  );
                }),
                Consumer(builder: (context, ref, _) {
                  final waiting = ref.watch(orderAlertsProvider.select((a) => a.table));
                  return ActionTile(
                    key: const Key('sales-tables'),
                    icon: Icons.table_restaurant_outlined,
                    color: const Color(0xFF8B5CF6),
                    title: waiting > 0 ? s.t('Tables · $waiting waiting for food', 'តុ · $waiting រង់ចាំម្ហូប') : s.t('Tables', 'តុ'),
                    subtitle: s.t('Orders from table QR codes, serve and take payment', 'ការកម្ម៉ង់ពី QR តុ លើកម្ហូប និងទទួលប្រាក់'),
                    trailing: RedCount(waiting, child: const Icon(Icons.chevron_right)),
                    onTap: () => context.push('/tables'),
                  );
                }),
                ActionTile(
                  key: const Key('sales-stock-work'),
                  icon: Icons.qr_code_scanner,
                  color: const Color(0xFF16A34A),
                  title: s.t('Products & stock by scan', 'ផលិតផល និងស្តុកតាមការស្កេន'),
                  subtitle: s.t('Find by barcode or AI photo, receive goods, remove damaged, count shelves',
                      'រកតាមបាកូដ ឬរូបថត AI ទទួលទំនិញ ដកទំនិញខូច រាប់ធ្នើ'),
                  onTap: () => context.push('/stock/work'),
                ),
                if (hasEmployeePortal) ...[
                  const SizedBox(height: 12),
                  ActionTile(
                    icon: Icons.badge_outlined,
                    color: const Color(0xFF0EA5E9),
                    title: s.t('My Employee Portal', 'គេហទំព័របុគ្គលិករបស់ខ្ញុំ'),
                    subtitle: s.t('Check-in/out, leave requests & payslips', 'វត្តមាន សុំច្បាប់ និងបញ្ជីប្រាក់ខែ'),
                    onTap: () => context.push('/my-portal'),
                  ),
                ],
                SectionTitle(s.t('This month', 'ខែនេះ')),
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(14),
                    child: Column(children: [
                      InfoRow(s.t('Orders', 'ការបញ្ជាទិញ'), '${month.integer('orders')}'),
                      InfoRow(s.t('Sales', 'ការលក់'), fmtMoney(month.dbl('revenue')), bold: true),
                      InfoRow(s.t('Collected', 'បានប្រមូល'), fmtMoney(month.dbl('collected')), valueColor: NexoraColors.success),
                    ]),
                  ),
                ),
                if (recent.isNotEmpty) ...[
                  SectionTitle(s.t('My recent orders', 'ការបញ្ជាទិញថ្មីៗ'), trailing: TextButton(onPressed: () => context.go('/orders'), child: Text(s.t('All', 'ទាំងអស់')))),
                  for (final o in recent) OrderCard(order: o, onTap: () => context.push('/orders/${o.str('id')}')),
                ],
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
