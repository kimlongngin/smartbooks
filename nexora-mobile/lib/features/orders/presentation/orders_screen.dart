import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../../core/alerts/order_alerts.dart';
import '../../../core/l10n/app_strings.dart';
import '../../../core/theme/app_theme.dart';
import '../../../core/widgets/ui.dart';
import '../../auth/domain/auth_models.dart';
import '../../auth/presentation/auth_provider.dart';
import '../data/orders_api.dart';

/// Sales orders. Sellers start on their own orders; owners on the whole shop.
class OrdersScreen extends ConsumerStatefulWidget {
  const OrdersScreen({super.key});

  @override
  ConsumerState<OrdersScreen> createState() => _OrdersScreenState();
}

class _OrdersScreenState extends ConsumerState<OrdersScreen> {
  bool? _mine;
  String _status = '';
  String _q = '';
  Timer? _debounce;

  @override
  void dispose() {
    _debounce?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final persona = ref.watch(activePersonaProvider);
    final mine = _mine ?? persona == Persona.sales;
    final query = (mine: mine, status: _status, q: _q);
    final async = ref.watch(ordersListProvider(query));
    final canSell = ref.watch(authProvider).bootstrap?.permissions.canWrite('sales_commerce') ?? false;
    final alerts = ref.watch(orderAlertsProvider);
    final soundOn = ref.watch(orderSoundProvider);
    // A new order came in while this list is open: show it.
    ref.listen(orderAlertsProvider.select((a) => a.latest?['at']), (prev, next) {
      if (prev != null && next != prev) ref.invalidate(ordersListProvider);
    });

    final statuses = <String, String>{
      '': s.t('All', 'ទាំងអស់'),
      'PENDING': s.t('Pending', 'រង់ចាំ'),
      'CONFIRMED': s.t('Confirmed', 'បានបញ្ជាក់'),
      'SENT': s.t('Sent', 'បានផ្ញើ'),
      'RECEIVED': s.t('Received', 'បានទទួល'),
      'COMPLETED': s.t('Completed', 'បានបញ្ចប់'),
      'CANCELLED': s.t('Cancelled', 'បានលុបចោល'),
    };

    return Scaffold(
      appBar: AppBar(
        title: Text(s.navOrders),
        actions: [
          IconButton(
            key: const Key('orders-sound'),
            tooltip: soundOn ? s.t('New-order sound on', 'សំឡេងការបញ្ជាទិញថ្មី បើក') : s.t('New-order sound off', 'សំឡេងការបញ្ជាទិញថ្មី បិទ'),
            icon: Icon(soundOn ? Icons.volume_up_outlined : Icons.volume_off_outlined, color: soundOn ? NexoraColors.success : NexoraColors.mutedText),
            onPressed: () async {
              await ref.read(orderSoundProvider.notifier).set(!soundOn);
              if (!soundOn) unawaited(OrderAlertSound.play({'kind': 'ORDER'}));
              if (context.mounted) {
                showSnack(context, !soundOn ? s.t('New orders will ring and speak', 'ការបញ្ជាទិញថ្មីនឹងរោទ៍ និងនិយាយ') : s.t('New-order sound is off', 'បានបិទសំឡេង'));
              }
            },
          ),
          Padding(
            padding: const EdgeInsets.only(right: 8),
            child: FilterChip(
              label: Text(s.t('Mine', 'របស់ខ្ញុំ')),
              selected: mine,
              onSelected: (v) => setState(() => _mine = v),
            ),
          ),
        ],
        bottom: PreferredSize(
          preferredSize: const Size.fromHeight(104),
          child: Column(
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(12, 0, 12, 8),
                child: SizedBox(
                  height: 42,
                  child: TextField(
                    decoration: InputDecoration(
                      hintText: s.t('Order no., customer or phone', 'លេខបញ្ជាទិញ អតិថិជន ឬទូរស័ព្ទ'),
                      prefixIcon: const Icon(Icons.search, size: 20),
                      contentPadding: const EdgeInsets.symmetric(horizontal: 12),
                    ),
                    onChanged: (v) {
                      _debounce?.cancel();
                      _debounce = Timer(const Duration(milliseconds: 400), () {
                        if (mounted) setState(() => _q = v.trim());
                      });
                    },
                  ),
                ),
              ),
              SizedBox(
                height: 44,
                child: ListView(
                  scrollDirection: Axis.horizontal,
                  padding: const EdgeInsets.symmetric(horizontal: 12),
                  children: [
                    for (final e in statuses.entries)
                      Padding(
                        padding: const EdgeInsets.only(right: 6, bottom: 6),
                        child: ChoiceChip(
                          label: Text(e.value),
                          selected: _status == e.key,
                          onSelected: (_) => setState(() => _status = e.key),
                        ),
                      ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
      floatingActionButton: canSell
          ? FloatingActionButton.extended(
              onPressed: () => context.push('/sell'),
              icon: const Icon(Icons.add_shopping_cart),
              label: Text(s.t('New sale', 'លក់ថ្មី')),
            )
          : null,
      body: MarkOrdersSeen(
        area: 'ALL',
        child: Column(children: [
          if (alerts.orders > 0)
            _AlertBanner(
              key: const Key('orders-new-banner'),
              icon: Icons.fiber_new_outlined,
              text: alerts.ai > 0
                  ? s.t('${alerts.orders} new orders (${alerts.ai} from AI chat) · see all', 'ការបញ្ជាទិញថ្មី ${alerts.orders} (${alerts.ai} ពី AI) · មើលទាំងអស់')
                  : s.t('${alerts.orders} new orders from customers · see all', 'ការបញ្ជាទិញថ្មី ${alerts.orders} ពីអតិថិជន · មើលទាំងអស់'),
              onTap: () => setState(() {
                _mine = false;
                _status = '';
              }),
            ),
          if (alerts.table > 0)
            _AlertBanner(
              key: const Key('orders-table-banner'),
              icon: Icons.table_restaurant_outlined,
              text: s.t('${alerts.table} table(s) waiting for food', '${alerts.table} តុ រង់ចាំម្ហូប'),
              onTap: () => context.push('/tables'),
            ),
          Expanded(child: RefreshIndicator(
        onRefresh: () => ref.refresh(ordersListProvider(query).future),
        child: AsyncView(
          value: async,
          onRetry: () => ref.invalidate(ordersListProvider(query)),
          builder: (data) {
            final items = data.list('items');
            if (items.isEmpty) {
              return ListView(children: [
                EmptyState(
                  icon: Icons.receipt_long_outlined,
                  title: s.t('No orders here', 'មិនមានការបញ្ជាទិញ'),
                  message: mine ? s.t('Orders you sell will show here.', 'ការបញ្ជាទិញដែលអ្នកលក់នឹងបង្ហាញនៅទីនេះ។') : null,
                ),
              ]);
            }
            final owed = items.fold<double>(0, (sum, o) => sum + _balance(o));
            return ListView.builder(
              padding: const EdgeInsets.fromLTRB(12, 12, 12, 96),
              itemCount: items.length + 1,
              itemBuilder: (_, i) {
                if (i == 0) {
                  return Padding(
                    padding: const EdgeInsets.fromLTRB(4, 0, 4, 10),
                    child: Text(
                      '${items.length} ${s.t('orders', 'ការបញ្ជាទិញ')}${owed > 0 ? ' · ${s.t('owed', 'នៅជំពាក់')} ${fmtMoney(owed)}' : ''}',
                      style: const TextStyle(color: NexoraColors.mutedText, fontWeight: FontWeight.w600),
                    ),
                  );
                }
                final o = items[i - 1];
                return OrderCard(
                  order: o,
                  onTap: () async {
                    await context.push('/orders/${o.str('id')}');
                    if (mounted) ref.invalidate(ordersListProvider(query));
                  },
                );
              },
            );
          },
        ),
      )),
        ]),
      ),
    );
  }
}

class _AlertBanner extends StatelessWidget {
  final IconData icon;
  final String text;
  final VoidCallback onTap;
  const _AlertBanner({super.key, required this.icon, required this.text, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return Material(
      color: NexoraColors.danger,
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
          child: Row(children: [
            Icon(icon, color: Colors.white, size: 20),
            const SizedBox(width: 10),
            Expanded(child: Text(text, style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w700))),
            const Icon(Icons.chevron_right, color: Colors.white),
          ]),
        ),
      ),
    );
  }
}

double _balance(Map<String, dynamic> o) {
  if (o.str('status') == 'CANCELLED') return 0;
  final b = o.dbl('grandTotal') - o.dbl('paidAmount');
  return o.str('currency') == 'KHR' || b < 0.01 ? 0 : b;
}

class OrderCard extends ConsumerWidget {
  final Map<String, dynamic> order;
  final VoidCallback onTap;
  const OrderCard({super.key, required this.order, required this.onTap});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final currency = order.str('currency', 'USD');
    final status = order.str('status');
    final pay = order.str('paymentStatus');
    final balance = order.dbl('grandTotal') - order.dbl('paidAmount');
    final items = order.list('items');
    return Card(
      margin: const EdgeInsets.only(bottom: 8),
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
                  Expanded(
                    child: Text(order.str('orderNumber'), style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 15)),
                  ),
                  Text(fmtMoney(order.dbl('grandTotal'), currency), style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 15)),
                ],
              ),
              const SizedBox(height: 3),
              Text(
                '${order.str('customerName')} · ${fmtDateTime(order.date('orderDate'))}',
                style: const TextStyle(color: NexoraColors.mutedText, fontSize: 13),
              ),
              if (items.isNotEmpty) ...[
                const SizedBox(height: 4),
                Text(
                  items.map((it) => '${it.integer('quantity')}× ${it.str('productName')}').join(', '),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(fontSize: 13),
                ),
              ],
              const SizedBox(height: 8),
              Wrap(
                spacing: 6,
                runSpacing: 4,
                children: [
                  StatusPill.forStatus(status),
                  StatusPill.forStatus(pay),
                  if (status != 'CANCELLED' && balance > 0.009 && pay != 'UNPAID')
                    StatusPill('${s.t('Owes', 'ជំពាក់')} ${fmtMoney(balance, currency)}', color: NexoraColors.warning),
                  if (order.flag('stockHeld')) StatusPill(s.t('Stock held', 'ទុកស្តុក'), color: NexoraColors.accentPurple, icon: Icons.lock_clock),
                  if (order.strOrNull('sellerName') != null)
                    StatusPill(order.str('sellerName'), color: NexoraColors.mutedText, icon: Icons.person_outline),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}
