import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:uuid/uuid.dart';
import '../../../core/l10n/app_strings.dart';
import '../../../core/network/api_client.dart';
import '../../../core/theme/app_theme.dart';
import '../../../core/widgets/pdf_view.dart';
import '../../../core/widgets/ui.dart';
import '../../auth/presentation/auth_provider.dart';
import '../../labels/label_print.dart';
import '../../products/data/products_api.dart';
import '../../products/presentation/product_widgets.dart';

/// Dine-in tables on the phone: which tables are free, which have a bill and what still has to be served; each
/// table's bill (serve, add, remove, take payment and print the receipt); and printing the table QR cards.

final tablesBoardProvider = FutureProvider.autoDispose<Map<String, dynamic>>((ref) => scopedApi(ref).getJson('/commerce/tables'));

final tableDetailProvider =
    FutureProvider.autoDispose.family<Map<String, dynamic>, String>((ref, id) => scopedApi(ref).getJson('/commerce/tables/$id'));

String _money(num v, String currency) => fmtMoney(v, currency);

/// Refreshes a provider every [seconds] while the screen is open, so new orders from customers appear by themselves.
mixin _AutoRefresh<T extends ConsumerStatefulWidget> on ConsumerState<T> {
  Timer? _timer;
  void startRefresh(VoidCallback refresh, {int seconds = 15}) {
    _timer = Timer.periodic(Duration(seconds: seconds), (_) {
      if (mounted) refresh();
    });
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }
}

// ───────────────────────── Tables board ─────────────────────────

class TablesScreen extends ConsumerStatefulWidget {
  const TablesScreen({super.key});

  @override
  ConsumerState<TablesScreen> createState() => _TablesScreenState();
}

class _TablesScreenState extends ConsumerState<TablesScreen> with _AutoRefresh {
  @override
  void initState() {
    super.initState();
    startRefresh(() => ref.invalidate(tablesBoardProvider));
  }

  Future<void> _addTables(bool canManage) async {
    final s = AppStrings.of(ref);
    final label = TextEditingController();
    final zone = TextEditingController();
    final count = TextEditingController(text: '1');
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(s.t('Add tables', 'បន្ថែមតុ')),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            TextField(
              key: const Key('table-add-label'),
              controller: label,
              autofocus: true,
              maxLength: 40,
              decoration: InputDecoration(labelText: s.t('Name (e.g. T-01)', 'ឈ្មោះ (ឧ. T-01)'), helperText: s.t('With a number of 2 or more, tables T-01, T-02… are made', 'បើចំនួន ២ ឡើង នឹងបង្កើត T-01, T-02…')),
            ),
            TextField(controller: zone, maxLength: 60, decoration: InputDecoration(labelText: s.t('Area (optional)', 'តំបន់ (មិនចាំបាច់)'))),
            TextField(
              key: const Key('table-add-count'),
              controller: count,
              keyboardType: TextInputType.number,
              inputFormatters: [FilteringTextInputFormatter.digitsOnly],
              decoration: InputDecoration(labelText: s.t('How many', 'ចំនួន')),
            ),
          ],
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(s.t('Cancel', 'បោះបង់'))),
          FilledButton(
            key: const Key('table-add-save'),
            style: FilledButton.styleFrom(minimumSize: const Size(96, 42)),
            onPressed: () => Navigator.pop(ctx, true),
            child: Text(s.t('Add', 'បន្ថែម')),
          ),
        ],
      ),
    );
    final name = label.text.trim();
    if (ok != true || name.isEmpty || !mounted) return;
    final n = (int.tryParse(count.text) ?? 1).clamp(1, 100);
    final area = zone.text.trim();
    List<Map<String, dynamic>> tables;
    if (n == 1) {
      tables = [
        {'label': name, 'zone': area.isEmpty ? null : area},
      ];
    } else {
      // "T-" + 8 → T-01 … T-08; a name ending in a number starts from it ("T-05" + 3 → T-05, T-06, T-07).
      final m = RegExp(r'^(.*?)(\d+)$').firstMatch(name);
      final prefix = m?.group(1) ?? name;
      final start = int.tryParse(m?.group(2) ?? '') ?? 1;
      final width = (m?.group(2)?.length ?? 2).clamp(2, 4);
      tables = [
        for (var i = start; i < start + n; i++) {'label': '$prefix${'$i'.padLeft(width, '0')}', 'zone': area.isEmpty ? null : area},
      ];
    }
    final done = await runAction(
      context,
      () => ref.read(apiClientProvider).postJson('/commerce/tables', data: {'tables': tables}),
      success: s.t('${tables.length} table(s) added. Print their QR cards next.', 'បានបន្ថែមតុ ${tables.length}។ បន្ទាប់មកបោះពុម្ព QR។'),
    );
    if (done) ref.invalidate(tablesBoardProvider);
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final async = ref.watch(tablesBoardProvider);
    final board = async.valueOrNull;
    final canManage = board?.flag('canManage') ?? false;
    return Scaffold(
      appBar: AppBar(
        title: Text(s.t('Tables', 'តុ')),
        actions: [
          IconButton(
            key: const Key('tables-print'),
            tooltip: s.t('Print table QR cards', 'បោះពុម្ព QR តុ'),
            onPressed: (board?.list('tables').isEmpty ?? true) ? null : () => printTableCards(context, ref),
            icon: const Icon(Icons.qr_code_2),
          ),
        ],
      ),
      floatingActionButton: canManage
          ? FloatingActionButton.extended(
              key: const Key('tables-add'),
              onPressed: () => _addTables(canManage),
              icon: const Icon(Icons.add),
              label: Text(s.t('Add tables', 'បន្ថែមតុ')),
            )
          : null,
      body: RefreshIndicator(
        onRefresh: () async {
          final _ = await ref.refresh(tablesBoardProvider.future);
        },
        child: AsyncView(
          value: async,
          onRetry: () => ref.invalidate(tablesBoardProvider),
          builder: (b) {
            final tables = b.list('tables');
            if (tables.isEmpty) {
              return ListView(children: [
                EmptyState(
                  icon: Icons.table_restaurant_outlined,
                  title: s.t('No tables yet', 'មិនទាន់មានតុ'),
                  message: canManage
                      ? s.t('Add your tables, print their QR cards and put one on each table. Customers scan it to see the menu and order.',
                          'បន្ថែមតុ បោះពុម្ព QR ហើយដាក់លើតុនីមួយៗ។ អតិថិជនស្កេនដើម្បីមើលម៉ឺនុយ និងកម្ម៉ង់។')
                      : s.t('Ask the owner to add the tables.', 'សូមស្នើម្ចាស់ឱ្យបន្ថែមតុ។'),
                ),
              ]);
            }
            final zones = <String, List<Map<String, dynamic>>>{};
            for (final t in tables) {
              zones.putIfAbsent(t.strOrNull('zone') ?? s.t('Tables', 'តុ'), () => []).add(t);
            }
            final baseUrl = b.str('baseUrl');
            final loopback = RegExp(r'//(localhost|127\.0\.0\.1)([:/]|$)').hasMatch(baseUrl);
            return ListView(
              padding: const EdgeInsets.fromLTRB(16, 12, 16, 96),
              children: [
                StatGrid(children: [
                  StatCard(
                    label: s.t('Open bills', 'វិក្កយបត្របើក'),
                    value: '${b.integer('openBills')}',
                    icon: Icons.receipt_long_outlined,
                    color: NexoraColors.primaryBlue,
                  ),
                  StatCard(
                    label: s.t('To serve', 'ត្រូវលើក'),
                    value: '${b.integer('unserved')}',
                    icon: Icons.room_service_outlined,
                    color: b.integer('unserved') > 0 ? NexoraColors.warning : NexoraColors.success,
                  ),
                ]),
                if (loopback)
                  Padding(
                    padding: const EdgeInsets.only(top: 10),
                    child: Card(
                      color: NexoraColors.warning.withValues(alpha: 0.12),
                      child: Padding(
                        padding: const EdgeInsets.all(12),
                        child: Text(
                          s.t('Table QR links point to $baseUrl, which customers’ phones cannot open. Set the web address (PUBLIC_WEB_URL) on the server before printing.',
                              'តំណ QR ចង្អុលទៅ $baseUrl ដែលទូរស័ព្ទអតិថិជនបើកមិនបាន។ សូមកំណត់ PUBLIC_WEB_URL មុនបោះពុម្ព។'),
                          style: const TextStyle(fontSize: 12.5),
                        ),
                      ),
                    ),
                  ),
                for (final z in zones.entries) ...[
                  SectionTitle(z.key),
                  AutoGrid(columns: 2, children: [for (final t in z.value) _TableTile(table: t)]),
                ],
              ],
            );
          },
        ),
      ),
    );
  }
}

class _TableTile extends ConsumerWidget {
  final Map<String, dynamic> table;
  const _TableTile({required this.table});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final bill = table.objOrNull('bill');
    final active = table.flag('isActive');
    final unserved = bill?.integer('unservedCount') ?? 0;
    final color = !active
        ? NexoraColors.mutedText
        : bill == null
            ? NexoraColors.success
            : unserved > 0
                ? NexoraColors.warning
                : NexoraColors.primaryBlue;
    return Card(
      key: Key('table-${table.str('label')}'),
      margin: EdgeInsets.zero,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16), side: BorderSide(color: color.withValues(alpha: 0.5), width: 1.4)),
      child: InkWell(
        borderRadius: BorderRadius.circular(16),
        onTap: () => context.push('/tables/${table.str('id')}'),
        child: Padding(
          padding: const EdgeInsets.all(12),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(children: [
                Expanded(
                  child: Text(table.str('label'), maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
                ),
                Icon(Icons.table_restaurant, size: 18, color: color),
              ]),
              const SizedBox(height: 6),
              if (!active)
                Text(s.t('Switched off', 'បានបិទ'), style: const TextStyle(color: NexoraColors.mutedText))
              else if (bill == null)
                Text(s.t('Free', 'ទំនេរ'), style: const TextStyle(color: NexoraColors.success, fontWeight: FontWeight.w700))
              else ...[
                FittedBox(
                  fit: BoxFit.scaleDown,
                  alignment: Alignment.centerLeft,
                  child: Text(_money(bill.dbl('total'), bill.str('currency', 'USD')), style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w800)),
                ),
                Text(
                  unserved > 0 ? '$unserved ${s.t('to serve', 'ត្រូវលើក')} · ${fmtAgo(bill.date('lastOrderAt'))}' : s.t('All served', 'លើករួច'),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 12, color: color, fontWeight: FontWeight.w700),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

// ───────────────────────── One table's bill ─────────────────────────

class TableBillScreen extends ConsumerStatefulWidget {
  final String id;
  const TableBillScreen({super.key, required this.id});

  @override
  ConsumerState<TableBillScreen> createState() => _TableBillScreenState();
}

class _TableBillScreenState extends ConsumerState<TableBillScreen> with _AutoRefresh {
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    startRefresh(() => ref.invalidate(tableDetailProvider(widget.id)));
  }

  Future<void> _act(Future<void> Function() fn, {String? success}) async {
    setState(() => _busy = true);
    await runAction(context, fn, success: success);
    if (!mounted) return;
    setState(() => _busy = false);
    ref.invalidate(tableDetailProvider(widget.id));
    ref.invalidate(tablesBoardProvider);
  }

  ApiClient get _api => ref.read(apiClientProvider);

  Future<void> _serve([List<String>? ids]) =>
      _act(() => _api.postJson('/commerce/tables/${widget.id}/serve', data: {'itemIds': ?ids}));

  Future<void> _remove(Map<String, dynamic> line) async {
    final s = AppStrings.of(ref);
    final ok = await confirmDialog(
      context,
      title: s.t('Remove ${line.integer('quantity')}× ${line.str('name')}?', 'ដក ${line.integer('quantity')}× ${line.str('name')}?'),
      confirmLabel: s.t('Remove', 'ដកចេញ'),
      cancelLabel: s.t('Keep', 'ទុក'),
      danger: true,
    );
    if (ok) await _act(() => _api.deleteJson('/commerce/tables/${widget.id}/items/${line.str('id')}'));
  }

  Future<void> _addItems() async {
    final picked = await Navigator.of(context).push<Map<String, int>>(MaterialPageRoute(builder: (_) => const _PickItemsScreen()));
    if (picked == null || picked.isEmpty || !mounted) return;
    final s = AppStrings.of(ref);
    await _act(
      () => _api.postJson('/commerce/tables/${widget.id}/items', data: {
        'items': [for (final e in picked.entries) {'productId': e.key, 'quantity': e.value}],
      }),
      success: s.t('Added to the bill', 'បានបន្ថែមក្នុងវិក្កយបត្រ'),
    );
  }

  Future<void> _cancelBill(Map<String, dynamic> bill) async {
    final s = AppStrings.of(ref);
    final reason = TextEditingController();
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(s.t('Cancel the whole bill?', 'លុបចោលវិក្កយបត្រទាំងមូល?')),
        content: TextField(
          controller: reason,
          autofocus: true,
          decoration: InputDecoration(labelText: s.t('Why? (nothing will be charged)', 'ហេតុអ្វី? (នឹងមិនគិតប្រាក់)')),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(s.t('Keep bill', 'ទុកវិក្កយបត្រ'))),
          FilledButton(
            style: FilledButton.styleFrom(minimumSize: const Size(96, 42), backgroundColor: NexoraColors.danger),
            onPressed: () => Navigator.pop(ctx, reason.text.trim().length >= 3),
            child: Text(s.t('Cancel bill', 'លុបចោល')),
          ),
        ],
      ),
    );
    if (ok == true) {
      await _act(() => _api.postJson('/commerce/orders/${bill.str('orderId')}/cancel', data: {'reason': reason.text.trim()}));
    }
  }

  Future<void> _close(Map<String, dynamic> table, Map<String, dynamic> bill) async {
    final result = await showModalBottomSheet<Map<String, dynamic>>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (_) => _CloseBillSheet(tableId: widget.id, bill: bill),
    );
    if (result == null || !mounted) return;
    ref.invalidate(tableDetailProvider(widget.id));
    ref.invalidate(tablesBoardProvider);
    final s = AppStrings.of(ref);
    final currency = result.str('currency', 'USD');
    final receipt = result.strOrNull('receiptDocumentId');
    await showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        icon: const Icon(Icons.check_circle, color: NexoraColors.success, size: 42),
        title: Text(s.t('Paid · ${table.str('label')} is free', 'បានបង់ · ${table.str('label')} ទំនេរ')),
        content: Column(mainAxisSize: MainAxisSize.min, children: [
          InfoRow(s.t('Bill', 'វិក្កយបត្រ'), _money(result.dbl('total'), currency), bold: true),
          if (result.dbl('change') > 0) InfoRow(s.t('Change to give', 'ប្រាក់អាប់'), _money(result.dbl('change'), currency), bold: true, valueColor: NexoraColors.success),
        ]),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: Text(s.t('Done', 'រួចរាល់'))),
          if (receipt != null)
            FilledButton.icon(
              key: const Key('table-print-receipt'),
              style: FilledButton.styleFrom(minimumSize: const Size(96, 42)),
              onPressed: () {
                Navigator.pop(ctx);
                openPdf(context, title: '${s.t('Receipt', 'បង្កាន់ដៃ')} ${result.str('orderNumber')}', path: '/documents/documents/$receipt/pdf', fileName: 'Receipt-${result.str('orderNumber')}');
              },
              icon: const Icon(Icons.print_outlined),
              label: Text(s.t('Print receipt', 'បោះពុម្ពបង្កាន់ដៃ')),
            ),
        ],
      ),
    );
  }

  Future<void> _manage(Map<String, dynamic> table, bool hasBill) async {
    final s = AppStrings.of(ref);
    final action = await showModalBottomSheet<String>(
      context: context,
      showDragHandle: true,
      builder: (ctx) => SafeArea(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          ListTile(
            leading: const Icon(Icons.qr_code_2),
            title: Text(s.t('Print this table’s QR card', 'បោះពុម្ព QR តុនេះ')),
            onTap: () => Navigator.pop(ctx, 'print'),
          ),
          ListTile(
            leading: const Icon(Icons.link),
            title: Text(s.t('Copy the menu link', 'ចម្លងតំណម៉ឺនុយ')),
            onTap: () => Navigator.pop(ctx, 'copy'),
          ),
          ListTile(
            leading: const Icon(Icons.autorenew),
            title: Text(s.t('Make a new QR code', 'បង្កើត QR ថ្មី')),
            subtitle: Text(s.t('The old printed QR stops working', 'QR ចាស់នឹងលែងដំណើរការ')),
            onTap: () => Navigator.pop(ctx, 'newCode'),
          ),
          if (!hasBill)
            ListTile(
              leading: Icon(table.flag('isActive') ? Icons.block : Icons.check_circle_outline),
              title: Text(table.flag('isActive') ? s.t('Switch the table off', 'បិទតុ') : s.t('Switch the table on', 'បើកតុ')),
              onTap: () => Navigator.pop(ctx, 'toggle'),
            ),
        ]),
      ),
    );
    if (action == null || !mounted) return;
    switch (action) {
      case 'print':
        await printTableCards(context, ref, tableIds: [widget.id]);
      case 'copy':
        await Clipboard.setData(ClipboardData(text: table.str('menuUrl')));
        if (mounted) showSnack(context, s.t('Menu link copied', 'បានចម្លងតំណ'));
      case 'newCode':
        final ok = await confirmDialog(context,
            title: s.t('Make a new QR for ${table.str('label')}?', 'បង្កើត QR ថ្មីសម្រាប់ ${table.str('label')}?'),
            message: s.t('The printed QR on the table stops working. Print the new one.', 'QR ដែលបានបោះពុម្ពនឹងលែងដំណើរការ។ សូមបោះពុម្ពថ្មី។'),
            confirmLabel: s.t('Make new QR', 'បង្កើតថ្មី'),
            cancelLabel: s.t('Cancel', 'បោះបង់'));
        if (ok) await _act(() => _api.patchJson('/commerce/tables/${widget.id}', data: {'newCode': true}), success: s.t('New QR made. Print it now.', 'បានបង្កើត QR ថ្មី។'));
      case 'toggle':
        await _act(() => _api.patchJson('/commerce/tables/${widget.id}', data: {'isActive': !table.flag('isActive')}));
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final async = ref.watch(tableDetailProvider(widget.id));
    final data = async.valueOrNull;
    final table = data?.obj('table') ?? const <String, dynamic>{};
    final bill = data?.objOrNull('bill');
    final canSell = ref.watch(authProvider.select((a) => a.bootstrap?.permissions.canWrite('sales_commerce') ?? false));
    return Scaffold(
      appBar: AppBar(
        title: Text('${s.t('Table', 'តុ')} ${table.str('label')}'),
        actions: [
          if (data != null)
            IconButton(
              key: const Key('table-menu'),
              tooltip: s.t('Table options', 'ជម្រើសតុ'),
              onPressed: () => _manage(table, bill != null),
              icon: const Icon(Icons.more_vert),
            ),
        ],
      ),
      floatingActionButton: canSell && table.flag('isActive')
          ? FloatingActionButton.extended(
              key: const Key('table-add-items'),
              onPressed: _busy ? null : _addItems,
              icon: const Icon(Icons.add_shopping_cart),
              label: Text(s.t('Add items', 'បន្ថែមមុខ')),
            )
          : null,
      bottomNavigationBar: bill == null || !canSell
          ? null
          : SafeArea(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(16, 8, 16, 12),
                child: FilledButton.icon(
                  key: const Key('table-close-bill'),
                  style: FilledButton.styleFrom(backgroundColor: NexoraColors.success, minimumSize: const Size.fromHeight(52)),
                  onPressed: _busy ? null : () => _close(table, bill),
                  icon: const Icon(Icons.payments_outlined),
                  label: Text('${s.t('Take payment', 'ទទួលប្រាក់')} · ${_money(bill.dbl('total'), bill.str('currency', 'USD'))}'),
                ),
              ),
            ),
      body: RefreshIndicator(
        onRefresh: () async {
          final _ = await ref.refresh(tableDetailProvider(widget.id).future);
        },
        child: AsyncView(
          value: async,
          onRetry: () => ref.invalidate(tableDetailProvider(widget.id)),
          builder: (d) {
            final b = d.objOrNull('bill');
            final closed = d.list('closedToday');
            if (b == null) {
              return ListView(children: [
                EmptyState(
                  icon: Icons.event_seat_outlined,
                  title: s.t('This table is free', 'តុនេះទំនេរ'),
                  message: s.t('When the customer scans the QR and orders, the bill shows here.', 'ពេលអតិថិជនស្កេន QR ហើយកម្ម៉ង់ វិក្កយបត្រនឹងបង្ហាញនៅទីនេះ។'),
                ),
                if (closed.isNotEmpty) ..._closedToday(s, closed),
              ]);
            }
            final currency = b.str('currency', 'USD');
            final unserved = b.integer('unservedCount');
            return ListView(
              padding: const EdgeInsets.fromLTRB(16, 12, 16, 120),
              children: [
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(14),
                    child: Column(children: [
                      InfoRow(s.t('Bill', 'វិក្កយបត្រ'), b.str('orderNumber')),
                      InfoRow(s.t('Opened', 'បើក'), fmtAgo(b.date('openedAt'))),
                      if (b.strOrNull('customerPhone') != null) InfoRow(s.t('Phone', 'ទូរស័ព្ទ'), b.str('customerPhone')),
                      InfoRow(s.t('Total', 'សរុប'), _money(b.dbl('total'), currency), bold: true),
                    ]),
                  ),
                ),
                if (b.strOrNull('notes') != null && b.str('notes').contains('Round'))
                  Card(
                    color: NexoraColors.warning.withValues(alpha: 0.1),
                    child: Padding(
                      padding: const EdgeInsets.all(12),
                      child: Text(b.str('notes').split('\n').where((l) => l.startsWith('Round')).join('\n'), style: const TextStyle(fontSize: 13)),
                    ),
                  ),
                if (unserved > 0)
                  Padding(
                    padding: const EdgeInsets.only(top: 6),
                    child: OutlinedButton.icon(
                      key: const Key('table-serve-all'),
                      onPressed: _busy ? null : () => _serve(),
                      icon: const Icon(Icons.room_service_outlined),
                      label: Text(s.t('Mark all $unserved served', 'លើករួចទាំង $unserved')),
                    ),
                  ),
                Padding(
                  padding: const EdgeInsets.only(top: 6),
                  child: FilledButton.tonalIcon(
                    key: const Key('table-kitchen-ticket'),
                    onPressed: () => printKitchenTicket(context, ref, orderId: b.str('orderId'), orderNumber: b.str('orderNumber')),
                    icon: const Icon(Icons.soup_kitchen_outlined),
                    label: Text(s.t('Kitchen ticket', 'សំបុត្រផ្ទះបាយ')),
                  ),
                ),
                for (final r in b.list('rounds')) ...[
                  SectionTitle(
                    '${s.t('Round', 'លើកទី')} ${r.integer('round')} · ${fmtTime(r.date('at'))}',
                    trailing: IconButton(
                      key: Key('round-kitchen-${r.integer('round')}'),
                      tooltip: s.t('Print for the kitchen', 'បោះពុម្ពទៅផ្ទះបាយ'),
                      onPressed: () => printKitchenTicket(context, ref, orderId: b.str('orderId'), orderNumber: b.str('orderNumber'), round: r.integer('round')),
                      icon: const Icon(Icons.print_outlined, size: 20),
                    ),
                  ),
                  Card(
                    child: Column(children: [
                      for (final line in r.list('items'))
                        ListTile(
                          key: Key('bill-line-${line.str('id')}'),
                          title: Text('${line.integer('quantity')}× ${line.str('name')}', style: const TextStyle(fontWeight: FontWeight.w700)),
                          subtitle: Text(_money(line.dbl('lineTotal'), currency)),
                          trailing: line.flag('served')
                              ? StatusPill(s.t('Served', 'លើករួច'), color: NexoraColors.success, icon: Icons.check)
                              : Row(mainAxisSize: MainAxisSize.min, children: [
                                  IconButton(
                                    tooltip: s.t('Remove', 'ដកចេញ'),
                                    onPressed: _busy || !canSell ? null : () => _remove(line),
                                    icon: const Icon(Icons.close, color: NexoraColors.mutedText),
                                  ),
                                  FilledButton.tonal(
                                    style: FilledButton.styleFrom(minimumSize: const Size(64, 36)),
                                    onPressed: _busy ? null : () => _serve([line.str('id')]),
                                    child: Text(s.t('Served', 'លើក')),
                                  ),
                                ]),
                        ),
                    ]),
                  ),
                ],
                if (canSell)
                  TextButton(
                    onPressed: _busy ? null : () => _cancelBill(b),
                    style: TextButton.styleFrom(foregroundColor: NexoraColors.danger),
                    child: Text(s.t('Cancel the whole bill', 'លុបចោលវិក្កយបត្រទាំងមូល')),
                  ),
                if (closed.isNotEmpty) ..._closedToday(s, closed),
              ],
            );
          },
        ),
      ),
    );
  }

  List<Widget> _closedToday(AppStrings s, List<Map<String, dynamic>> closed) => [
        SectionTitle(s.t('Earlier today', 'មុននេះថ្ងៃនេះ')),
        for (final o in closed)
          ActionTile(
            icon: o.str('status') == 'CANCELLED' ? Icons.cancel_outlined : Icons.receipt_outlined,
            color: o.str('status') == 'CANCELLED' ? NexoraColors.danger : NexoraColors.success,
            title: '${o.str('orderNumber')} · ${_money(o.dbl('grandTotal'), o.str('currency', 'USD'))}',
            subtitle: '${o.str('status') == 'CANCELLED' ? s.t('Cancelled', 'បានលុបចោល') : humanize(o.str('paymentStatus'))} · ${fmtTime(o.date('updatedAt'))}',
            onTap: () => context.push('/orders/${o.str('id')}'),
          ),
      ];
}

class _CloseBillSheet extends ConsumerStatefulWidget {
  final String tableId;
  final Map<String, dynamic> bill;
  const _CloseBillSheet({required this.tableId, required this.bill});

  @override
  ConsumerState<_CloseBillSheet> createState() => _CloseBillSheetState();
}

class _CloseBillSheetState extends ConsumerState<_CloseBillSheet> {
  String _method = 'CASH';
  final _cash = TextEditingController();
  final _ref = TextEditingController();
  bool _busy = false;
  String? _error;
  // One key for this sheet: tapping twice or retrying after a network error never charges twice.
  final _key = 'phone-${const Uuid().v4()}';

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final total = widget.bill.dbl('total');
    final currency = widget.bill.str('currency', 'USD');
    final cash = double.tryParse(_cash.text.replaceAll(',', ''));
    final short = _method == 'CASH' && cash != null && cash + 0.001 < total;
    final change = _method == 'CASH' && cash != null && cash > total ? cash - total : 0.0;
    return SafeArea(
      child: Padding(
        padding: EdgeInsets.fromLTRB(20, 0, 20, 20 + MediaQuery.of(context).viewInsets.bottom),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(s.t('Take payment', 'ទទួលប្រាក់'), style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
            const SizedBox(height: 4),
            Text(_money(total, currency), style: const TextStyle(fontSize: 28, fontWeight: FontWeight.w800)),
            const SizedBox(height: 12),
            Wrap(spacing: 8, runSpacing: 8, children: [
              for (final m in const ['CASH', 'KHQR', 'BANK_TRANSFER', 'CARD'])
                ChoiceChip(
                  key: Key('pay-$m'),
                  label: Text(switch (m) {
                    'CASH' => s.t('Cash', 'សាច់ប្រាក់'),
                    'BANK_TRANSFER' => s.t('Bank', 'ធនាគារ'),
                    'CARD' => s.t('Card', 'កាត'),
                    _ => 'KHQR',
                  }),
                  selected: _method == m,
                  onSelected: (_) => setState(() => _method = m),
                ),
            ]),
            const SizedBox(height: 12),
            if (_method == 'CASH')
              TextField(
                key: const Key('pay-cash-received'),
                controller: _cash,
                keyboardType: const TextInputType.numberWithOptions(decimal: true),
                onChanged: (_) => setState(() {}),
                decoration: InputDecoration(
                  labelText: s.t('Cash received (optional)', 'ប្រាក់ទទួល (មិនចាំបាច់)'),
                  errorText: short ? s.t('Less than the bill', 'តិចជាងវិក្កយបត្រ') : null,
                  helperText: change > 0 ? '${s.t('Change', 'ប្រាក់អាប់')}: ${_money(change, currency)}' : null,
                ),
              )
            else
              TextField(controller: _ref, maxLength: 120, decoration: InputDecoration(labelText: s.t('Reference (optional)', 'លេខយោង (មិនចាំបាច់)'))),
            if (_error != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_error!, style: const TextStyle(color: NexoraColors.danger))),
            const SizedBox(height: 14),
            SizedBox(
              width: double.infinity,
              child: FilledButton.icon(
                key: const Key('pay-confirm'),
                style: FilledButton.styleFrom(backgroundColor: NexoraColors.success, minimumSize: const Size.fromHeight(52)),
                onPressed: _busy || short
                    ? null
                    : () async {
                        setState(() {
                          _busy = true;
                          _error = null;
                        });
                        try {
                          final res = await ref.read(apiClientProvider).postJson('/commerce/tables/${widget.tableId}/close', data: {
                            'method': _method,
                            'tendered': _method == 'CASH' ? cash : null,
                            'reference': _ref.text.trim().isEmpty ? null : _ref.text.trim(),
                            'idempotencyKey': _key,
                          });
                          if (context.mounted) Navigator.pop(context, res);
                        } catch (e) {
                          if (mounted) setState(() => _error = e.toString());
                        } finally {
                          if (mounted) setState(() => _busy = false);
                        }
                      },
                icon: _busy
                    ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                    : const Icon(Icons.check),
                label: Text(s.t('Paid — close the bill', 'បានបង់ — បិទវិក្កយបត្រ')),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// Pick menu items to add to a table's bill (when the customer asks staff instead of scanning).
class _PickItemsScreen extends ConsumerStatefulWidget {
  const _PickItemsScreen();

  @override
  ConsumerState<_PickItemsScreen> createState() => _PickItemsScreenState();
}

class _PickItemsScreenState extends ConsumerState<_PickItemsScreen> {
  final Map<String, int> _qty = {};
  final Map<String, Product> _products = {};

  void _add(Product p) => setState(() {
        _products[p.id] = p;
        _qty[p.id] = (_qty[p.id] ?? 0) + 1;
      });

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final count = _qty.values.fold<int>(0, (a, b) => a + b);
    final total = _qty.entries.fold<double>(0, (a, e) => a + (_products[e.key]?.price ?? 0) * e.value);
    return Scaffold(
      appBar: AppBar(
        title: Text(s.t('Add to the bill', 'បន្ថែមក្នុងវិក្កយបត្រ')),
        actions: [
          if (count > 0)
            TextButton(onPressed: () => setState(_qty.clear), child: Text(s.t('Clear', 'សម្អាត'))),
        ],
      ),
      body: ProductCatalogView(
        onTap: _add,
        onAdd: _add,
        inCart: (id) => _qty[id] ?? 0,
        bottomPadding: 96,
      ),
      bottomNavigationBar: count == 0
          ? null
          : SafeArea(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(16, 8, 16, 12),
                child: FilledButton.icon(
                  key: const Key('pick-items-done'),
                  style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(52)),
                  onPressed: () => Navigator.pop(context, Map<String, int>.from(_qty)),
                  icon: const Icon(Icons.check),
                  label: Text('${s.t('Add', 'បន្ថែម')} $count · ${fmtMoney(total)}'),
                ),
              ),
            ),
    );
  }
}
