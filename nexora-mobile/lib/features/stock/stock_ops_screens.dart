import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:uuid/uuid.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/network/api_client.dart';
import '../../core/theme/app_theme.dart';
import '../../core/widgets/ui.dart';
import '../auth/presentation/auth_provider.dart';
import '../products/data/products_api.dart';
import '../products/data/scan_api.dart';
import '../products/presentation/product_widgets.dart';
import '../products/presentation/scan_flows.dart';
import '../scan/code_scanner.dart';

/// Stock work on the phone or tablet, by scanning: receive goods (stock in, with expiry and batch read from the
/// label), remove stock (damaged, expired, returned to supplier, lost), and count shelves. Every change goes through
/// the same server endpoints as the web, so stock ledgers, costs and approvals stay the same.

final stockOpsProvider = FutureProvider.autoDispose<Map<String, dynamic>>((ref) => scopedApi(ref).getJson('/mobile/stock-ops/overview'));

/// The warehouse the person is working in (kept while the app is open).
final stockWarehouseProvider = StateProvider<String?>((ref) => null);

List<String> _warehouseNames(Map<String, dynamic>? data) {
  final names = (data?.list('warehouses') ?? const []).map((w) => w.str('name')).where((n) => n.isNotEmpty).toList();
  return names.isEmpty ? const ['Main Warehouse'] : names;
}

String _currentWarehouse(WidgetRef ref, Map<String, dynamic>? data) {
  final names = _warehouseNames(data);
  final picked = ref.watch(stockWarehouseProvider);
  return picked != null && names.contains(picked) ? picked : names.first;
}

/// Label dates → yyyy-MM-dd. Day comes first (as in Cambodia) unless the first number cannot be a day.
/// Month-only dates (12/2027) mean the last day of that month. Null when it cannot be read.
String? normalizeExpiry(String? raw) {
  if (raw == null) return null;
  final t = raw.trim();
  final nums = RegExp(r'\d+').allMatches(t).map((m) => m.group(0)!).toList();
  int year(String y) => y.length == 2 ? 2000 + int.parse(y) : int.parse(y);
  DateTime? d;
  try {
    if (nums.length >= 3) {
      if (nums[0].length == 4) {
        d = DateTime(int.parse(nums[0]), int.parse(nums[1]), int.parse(nums[2]));
      } else {
        var day = int.parse(nums[0]);
        var month = int.parse(nums[1]);
        if (month > 12 && day <= 12) (day, month) = (month, day);
        d = DateTime(year(nums[2]), month, day);
      }
    } else if (nums.length == 2) {
      final a = nums[0], b = nums[1];
      if (a.length == 4) {
        d = DateTime(int.parse(a), int.parse(b) + 1, 0);
      } else {
        d = DateTime(year(b), int.parse(a) + 1, 0);
      }
    }
  } catch (_) {
    return null;
  }
  if (d == null || d.year < 2000 || d.year > 2100) return null;
  return isoDay(d);
}

class StockLine {
  final Product product;
  final ProductVariant? variant;
  int qty;
  double? unitCost;
  String? batch;
  String? expiry; // yyyy-MM-dd
  StockLine(this.product, {this.variant, this.qty = 1});
  String label(bool km) => '${product.displayName(km)}${variant == null ? '' : ' (${variant!.label})'}';
}

/// Adds products to a list from the camera (many in a row), a barcode gun, an AI photo or a search.
mixin _ScanToList<T extends ConsumerStatefulWidget> on ConsumerState<T> {
  final List<StockLine> lines = [];
  String get scanContext;
  AppStrings get s => AppStrings.of(ref);

  void addProduct(Product p, {ProductVariant? variant, int qty = 1}) {
    final i = lines.indexWhere((l) => l.product.id == p.id && l.variant?.code == variant?.code);
    setState(() {
      if (i >= 0) {
        lines[i].qty += qty;
        final l = lines.removeAt(i);
        lines.insert(0, l);
      } else {
        lines.insert(0, StockLine(p, variant: variant, qty: qty));
      }
    });
  }

  Future<void> loadInitial(String? productId) async {
    if (productId == null) return;
    try {
      final res = await ref.read(apiClientProvider).getJson('/mobile/products/$productId');
      if (mounted) addProduct(Product.fromJson(res.obj('product')));
    } catch (_) {}
  }

  Future<void> scanIn() async {
    ScanLookup? needsHelp;
    await scanMany(
      context,
      title: s.t('Scan items', 'ស្កេនទំនិញ'),
      onCode: (code) async {
        final r = await lookupCode(ref, code.value, format: code.format, context: scanContext);
        if (!r.found) {
          needsHelp = r;
          return ScanFeedback(s.t('Code ${r.code}: choose or add it', 'កូដ ${r.code}៖ ជ្រើស ឬបន្ថែម'), tone: ScanTone.warn, close: true);
        }
        if (!r.product!.trackInventory) {
          return ScanFeedback(s.t('${r.product!.name} does not track stock', '${r.product!.name} មិនរាប់ស្តុក'), tone: ScanTone.error);
        }
        addProduct(r.product!, variant: r.variant);
        final total = lines.where((l) => l.product.id == r.product!.id).fold(0, (n, l) => n + l.qty);
        return ScanFeedback('+1 ${r.label(s.isKm)} → $total');
      },
    );
    final pending = needsHelp;
    if (pending != null && mounted) {
      final p = await resolveLookup(context, ref, pending);
      if (p != null && mounted) addProduct(p);
    }
  }

  Future<void> gunCode(String code) async {
    try {
      final r = await lookupCode(ref, code, context: scanContext);
      if (!mounted) return;
      final p = r.found ? r.product : await resolveLookup(context, ref, r);
      if (p != null && mounted) {
        HapticFeedback.selectionClick();
        addProduct(p, variant: r.found ? r.variant : null);
      }
    } on ApiException catch (e) {
      if (mounted) showSnack(context, e.message, error: true);
    }
  }

  Future<void> photoIn() async {
    final p = await findByPhoto(context, ref);
    if (p != null && mounted) addProduct(p);
  }

  Future<void> searchIn() async {
    final p = await pickProduct(context);
    if (p != null && mounted) addProduct(p);
  }

  Widget addButtons() {
    return Row(
      children: [
        Expanded(
          flex: 3,
          child: FilledButton.icon(
            key: const Key('stock-scan'),
            style: FilledButton.styleFrom(minimumSize: const Size(0, 50)),
            onPressed: scanIn,
            icon: const Icon(Icons.qr_code_scanner),
            label: Text(s.t('Scan', 'ស្កេន')),
          ),
        ),
        const SizedBox(width: 8),
        Expanded(
          flex: 2,
          child: OutlinedButton.icon(
            key: const Key('stock-photo'),
            style: OutlinedButton.styleFrom(minimumSize: const Size(0, 50)),
            onPressed: photoIn,
            icon: const Icon(Icons.center_focus_strong_outlined, color: NexoraColors.accentPurple),
            label: const Text('AI'),
          ),
        ),
        const SizedBox(width: 8),
        IconButton.outlined(
          tooltip: s.t('Search', 'ស្វែងរក'),
          onPressed: searchIn,
          icon: const Icon(Icons.search),
        ),
      ],
    );
  }

  Widget qtyStepper(StockLine l) {
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        IconButton(
          visualDensity: VisualDensity.compact,
          onPressed: () => setState(() {
            if (l.qty > 1) {
              l.qty--;
            } else {
              lines.remove(l);
            }
          }),
          icon: Icon(l.qty > 1 ? Icons.remove_circle_outline : Icons.delete_outline),
        ),
        InkWell(
          onTap: () => _typeQty(l),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 6),
            child: Text('${l.qty}', style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
          ),
        ),
        IconButton(
          visualDensity: VisualDensity.compact,
          onPressed: () => setState(() => l.qty++),
          icon: const Icon(Icons.add_circle_outline),
        ),
      ],
    );
  }

  Future<void> _typeQty(StockLine l) async {
    final c = TextEditingController(text: '${l.qty}');
    final v = await showDialog<int>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(l.label(s.isKm)),
        content: TextField(
          controller: c,
          autofocus: true,
          keyboardType: TextInputType.number,
          decoration: InputDecoration(labelText: s.t('Quantity', 'ចំនួន'), border: const OutlineInputBorder()),
          onSubmitted: (t) => Navigator.pop(ctx, int.tryParse(t)),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: Text(s.t('Cancel', 'បោះបង់'))),
          FilledButton(onPressed: () => Navigator.pop(ctx, int.tryParse(c.text)), child: Text(s.t('OK', 'យល់ព្រម'))),
        ],
      ),
    );
    if (v != null && v > 0 && mounted) setState(() => l.qty = v);
  }
}

Widget _warehousePicker(BuildContext context, WidgetRef ref, Map<String, dynamic>? data, AppStrings s) {
  final names = _warehouseNames(data);
  final current = _currentWarehouse(ref, data);
  return DropdownButtonFormField<String>(
    initialValue: current,
    isExpanded: true,
    decoration: InputDecoration(
      labelText: s.t('Warehouse / shop', 'ឃ្លាំង / ហាង'),
      prefixIcon: const Icon(Icons.warehouse_outlined),
      border: const OutlineInputBorder(),
      isDense: true,
    ),
    items: [for (final n in names) DropdownMenuItem(value: n, child: Text(n))],
    onChanged: (v) => ref.read(stockWarehouseProvider.notifier).state = v,
  );
}

// ───────────────────────── Hub ─────────────────────────

class StockOpsScreen extends ConsumerWidget {
  const StockOpsScreen({super.key});

  Future<void> _startCount(BuildContext context, WidgetRef ref, String warehouse) async {
    final s = AppStrings.of(ref);
    try {
      final res = await ref.read(apiClientProvider).postJson('/commerce/inventory/count-sessions', data: {'warehouse': warehouse});
      ref.invalidate(stockOpsProvider);
      if (context.mounted) context.push('/stock/count/${res.obj('session').str('id')}');
    } on ApiException catch (e) {
      if (context.mounted) showSnack(context, e.message, error: true);
    } catch (e) {
      if (context.mounted) showSnack(context, s.t('Could not start the count.', 'មិនអាចចាប់ផ្តើមរាប់បាន។'), error: true);
    }
  }

  Future<void> _find(BuildContext context, WidgetRef ref) async {
    final s = AppStrings.of(ref);
    final c = await scanCode(context, title: s.t('Find a product', 'រកផលិតផល'));
    if (c == null || !context.mounted) return;
    try {
      final r = await lookupCode(ref, c.value, format: c.format, context: 'CATALOG');
      if (!context.mounted) return;
      final p = await resolveLookup(context, ref, r);
      if (p != null && context.mounted) context.push('/products/${p.id}');
    } on ApiException catch (e) {
      if (context.mounted) showSnack(context, e.message, error: true);
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final async = ref.watch(stockOpsProvider);
    final data = async.valueOrNull;
    final canWrite = data?.flag('canWrite') ?? false;
    final wide = MediaQuery.sizeOf(context).width >= 720;
    return Scaffold(
      appBar: AppBar(
        title: Text(s.t('Stock work', 'ការងារស្តុក')),
        actions: [
          IconButton(
            tooltip: s.t('Stock table', 'តារាងស្តុក'),
            onPressed: () => context.push('/stock'),
            icon: const Icon(Icons.table_chart_outlined),
          ),
        ],
      ),
      body: AsyncView<Map<String, dynamic>>(
        value: async,
        onRetry: () => ref.invalidate(stockOpsProvider),
        builder: (d) {
          final wh = _currentWarehouse(ref, d);
          final actions = [
            if (canWrite)
              _BigAction(
                key: const Key('stock-receive'),
                icon: Icons.add_box_rounded,
                color: NexoraColors.success,
                title: s.t('Receive stock', 'ទទួលស្តុក'),
                subtitle: s.t('Scan goods in. AI reads expiry and batch.', 'ស្កេនទំនិញចូល។ AI អានថ្ងៃផុតកំណត់ និងឡូត៍។'),
                onTap: () => context.push('/stock/receive'),
              ),
            if (canWrite)
              _BigAction(
                key: const Key('stock-remove'),
                icon: Icons.indeterminate_check_box_rounded,
                color: NexoraColors.danger,
                title: s.t('Remove stock', 'ដកស្តុក'),
                subtitle: s.t('Damaged, expired, back to supplier, lost', 'ខូច ផុតកំណត់ ប្រគល់អ្នកផ្គត់ផ្គង់ បាត់'),
                onTap: () => context.push('/stock/remove'),
              ),
            if (canWrite)
              _BigAction(
                key: const Key('stock-count'),
                icon: Icons.fact_check_rounded,
                color: NexoraColors.primaryBlue,
                title: s.t('Count stock', 'រាប់ស្តុក'),
                subtitle: s.t('Scan each item on the shelf', 'ស្កេនទំនិញនីមួយៗនៅលើធ្នើ'),
                onTap: () => _startCount(context, ref, wh),
              ),
            _BigAction(
              key: const Key('stock-find'),
              icon: Icons.qr_code_scanner_rounded,
              color: NexoraColors.accentPurple,
              title: s.t('Find a product', 'រកផលិតផល'),
              subtitle: s.t('Scan a barcode, or use an AI photo', 'ស្កេនបាកូដ ឬប្រើរូបថត AI'),
              onTap: () => _find(context, ref),
              trailing: IconButton(
                tooltip: s.t('Find by photo (AI)', 'រកតាមរូបថត (AI)'),
                onPressed: () async {
                  final p = await findByPhoto(context, ref);
                  if (p != null && context.mounted) context.push('/products/${p.id}');
                },
                icon: const Icon(Icons.center_focus_strong_outlined, color: NexoraColors.accentPurple),
              ),
            ),
          ];
          final expiring = d.list('expiring');
          final counts = d.list('counts');
          final receipts = d.list('receipts');
          final removals = d.list('removals');
          return RefreshIndicator(
            onRefresh: () async {
              final _ = await ref.refresh(stockOpsProvider.future);
            },
            child: ListView(
              padding: const EdgeInsets.fromLTRB(16, 12, 16, 32),
              children: [
                _warehousePicker(context, ref, d, s),
                const SizedBox(height: 12),
                AutoGrid(columns: wide ? 4 : 2, children: actions),
                if (!canWrite)
                  Padding(
                    padding: const EdgeInsets.only(top: 12),
                    child: Text(s.t('You can look up products. Ask a manager for stock rights to receive, remove or count.',
                        'អ្នកអាចរកមើលផលិតផល។ សូមសុំសិទ្ធិស្តុកពីអ្នកគ្រប់គ្រងដើម្បីទទួល ដក ឬរាប់។'),
                        style: const TextStyle(color: NexoraColors.mutedText)),
                  ),
                if (expiring.isNotEmpty) ...[
                  SectionTitle(s.t('Expiry watch (from receipts)', 'តាមដានថ្ងៃផុតកំណត់')),
                  for (final e in expiring)
                    ActionTile(
                      icon: e.flag('expired') ? Icons.warning_amber_rounded : Icons.event_outlined,
                      color: e.flag('expired') ? NexoraColors.danger : NexoraColors.warning,
                      title: e.str('productName'),
                      subtitle: [
                        '${e.flag('expired') ? s.t('Expired', 'ផុតកំណត់') : s.t('Expires', 'ផុតកំណត់')} ${fmtDate(e.date('expiryDate'))}',
                        if (e.strOrNull('batchNumber') != null) '${s.t('Batch', 'ឡូត៍')} ${e.str('batchNumber')}',
                        '${e.integer('quantity')} · ${e.str('receiptNumber')}',
                      ].join(' · '),
                      onTap: () => context.push('/products/${e.str('productId')}'),
                    ),
                ],
                if (counts.isNotEmpty) ...[
                  SectionTitle(s.t('Stock counts', 'ការរាប់ស្តុក')),
                  for (final c in counts.take(5))
                    ActionTile(
                      icon: Icons.fact_check_outlined,
                      color: c.str('status') == 'APPROVED' ? NexoraColors.success : NexoraColors.primaryBlue,
                      title: '${c.str('sessionNumber')} · ${c.str('warehouse')}',
                      subtitle: '${c.integer('lines')} ${s.t('products', 'ផលិតផល')} · ${c.str('createdByName')} · ${fmtDateTime(c.date('createdAt'))}',
                      trailing: StatusPill.forStatus(c.str('status')),
                      onTap: () => context.push('/stock/count/${c.str('id')}'),
                    ),
                ],
                if (receipts.isNotEmpty) ...[
                  SectionTitle(s.t('Recent stock in', 'ស្តុកចូលថ្មីៗ')),
                  for (final r in receipts.take(5))
                    ActionTile(
                      icon: Icons.add_box_outlined,
                      color: NexoraColors.success,
                      title: '${r.str('receiptNumber')} · +${r.integer('units')}',
                      subtitle: [
                        if (r.strOrNull('supplierName') != null) r.str('supplierName'),
                        (r['firstItems'] is List ? (r['firstItems'] as List).join(', ') : ''),
                        fmtDateTime(r.date('createdAt')),
                      ].where((x) => x.isNotEmpty).join(' · '),
                    ),
                ],
                if (removals.isNotEmpty) ...[
                  SectionTitle(s.t('Recent removals & fixes', 'ការដក និងកែតម្រូវថ្មីៗ')),
                  for (final m in removals.take(6))
                    ActionTile(
                      icon: m.integer('quantityDelta') < 0 ? Icons.remove_circle_outline : Icons.add_circle_outline,
                      color: m.integer('quantityDelta') < 0 ? NexoraColors.danger : NexoraColors.success,
                      title: '${m.str('productName')} · ${m.integer('quantityDelta') > 0 ? '+' : ''}${m.integer('quantityDelta')} ${m.str('unit')}',
                      subtitle: [humanize(m.str('movementType')), if (m.strOrNull('reason') != null) m.str('reason'), fmtDateTime(m.date('createdAt'))].join(' · '),
                    ),
                ],
              ],
            ),
          );
        },
      ),
    );
  }
}

class _BigAction extends StatelessWidget {
  final IconData icon;
  final Color color;
  final String title;
  final String subtitle;
  final VoidCallback onTap;
  final Widget? trailing;
  const _BigAction({super.key, required this.icon, required this.color, required this.title, required this.subtitle, required this.onTap, this.trailing});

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
                    padding: const EdgeInsets.all(10),
                    decoration: BoxDecoration(color: color.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(12)),
                    child: Icon(icon, color: color, size: 26),
                  ),
                  const Spacer(),
                  ?trailing,
                ],
              ),
              const SizedBox(height: 10),
              Text(title, style: const TextStyle(fontSize: 15.5, fontWeight: FontWeight.w800)),
              const SizedBox(height: 2),
              Text(subtitle, style: const TextStyle(fontSize: 12, color: NexoraColors.mutedText)),
            ],
          ),
        ),
      ),
    );
  }
}

// ───────────────────────── Receive (stock in) ─────────────────────────

class ReceiveStockScreen extends ConsumerStatefulWidget {
  final String? productId;
  const ReceiveStockScreen({super.key, this.productId});

  @override
  ConsumerState<ReceiveStockScreen> createState() => _ReceiveStockScreenState();
}

class _ReceiveStockScreenState extends ConsumerState<ReceiveStockScreen> with _ScanToList {
  final _supplier = TextEditingController();
  final _ref = TextEditingController();
  // One key per receipt: a double tap or a retry after a lost connection adds the stock once.
  String _key = 'mob_gr_${const Uuid().v4()}';
  bool _saving = false;

  @override
  String get scanContext => 'RECEIVE';

  @override
  void initState() {
    super.initState();
    loadInitial(widget.productId);
  }

  @override
  void dispose() {
    _supplier.dispose();
    _ref.dispose();
    super.dispose();
  }

  Future<void> _readLabel(StockLine l) async {
    final p = await takeProductPhoto(context, ref, purpose: 'LABEL');
    if (p == null || !mounted) return;
    final exp = normalizeExpiry(p.field('expiryDate'));
    setState(() {
      if (exp != null) l.expiry = exp;
      if (p.field('batchNumber') != null) l.batch = p.field('batchNumber');
    });
    showSnack(
      context,
      exp == null && p.field('batchNumber') == null
          ? s.t('No expiry date or batch found on the label. Enter them by hand.', 'រកមិនឃើញថ្ងៃផុតកំណត់ ឬឡូត៍ទេ។ សូមបញ្ចូលដោយដៃ។')
          : s.t('Read from label: ${[if (exp != null) 'exp $exp', if (l.batch != null) 'batch ${l.batch}'].join(', ')}',
              'អានពីស្លាក៖ ${[if (exp != null) 'ផុតកំណត់ $exp', if (l.batch != null) 'ឡូត៍ ${l.batch}'].join(', ')}'),
      error: exp == null && p.field('batchNumber') == null,
    );
  }

  Future<void> _editLine(StockLine l) async {
    final batch = TextEditingController(text: l.batch ?? '');
    final cost = TextEditingController(text: l.unitCost?.toString() ?? '');
    String? expiry = l.expiry;
    final ok = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setSheet) => Padding(
          padding: EdgeInsets.fromLTRB(16, 0, 16, 16 + MediaQuery.viewInsetsOf(ctx).bottom),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(l.label(s.isKm), style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w800)),
              const SizedBox(height: 12),
              TextField(
                controller: cost,
                keyboardType: const TextInputType.numberWithOptions(decimal: true),
                decoration: InputDecoration(labelText: s.t('Cost per unit (optional)', 'ថ្លៃដើមក្នុងមួយឯកតា'), border: const OutlineInputBorder()),
              ),
              const SizedBox(height: 10),
              TextField(
                controller: batch,
                decoration: InputDecoration(labelText: s.t('Batch / lot', 'ឡូត៍'), border: const OutlineInputBorder()),
              ),
              const SizedBox(height: 10),
              OutlinedButton.icon(
                style: OutlinedButton.styleFrom(minimumSize: const Size(0, 48)),
                onPressed: () async {
                  final now = DateTime.now();
                  final d = await showDatePicker(
                    context: ctx,
                    initialDate: DateTime.tryParse(expiry ?? '') ?? now.add(const Duration(days: 180)),
                    firstDate: now.subtract(const Duration(days: 365)),
                    lastDate: DateTime(now.year + 15),
                  );
                  if (d != null) setSheet(() => expiry = isoDay(d));
                },
                icon: const Icon(Icons.event_outlined),
                label: Text(expiry == null ? s.t('Expiry date', 'ថ្ងៃផុតកំណត់') : '${s.t('Expires', 'ផុតកំណត់')} $expiry'),
              ),
              const SizedBox(height: 14),
              FilledButton(
                style: FilledButton.styleFrom(minimumSize: const Size(0, 48)),
                onPressed: () => Navigator.pop(ctx, true),
                child: Text(s.t('Save', 'រក្សាទុក')),
              ),
            ],
          ),
        ),
      ),
    );
    if (ok == true && mounted) {
      setState(() {
        l.batch = batch.text.trim().isEmpty ? null : batch.text.trim();
        l.unitCost = double.tryParse(cost.text.trim());
        l.expiry = expiry;
      });
    }
  }

  Future<void> _confirm(String warehouse) async {
    if (lines.isEmpty || _saving) return;
    setState(() => _saving = true);
    try {
      final res = await ref.read(apiClientProvider).postJson('/commerce/inventory/goods-receipts', data: {
        'idempotencyKey': _key,
        'warehouse': warehouse,
        'supplierName': _supplier.text.trim().isEmpty ? null : _supplier.text.trim(),
        'purchaseOrderRef': _ref.text.trim().isEmpty ? null : _ref.text.trim(),
        'lines': [
          for (final l in lines)
            {
              'productId': l.product.id,
              'quantity': l.qty,
              'unitCost': ?l.unitCost,
              'batchNumber': ?l.batch,
              'expiryDate': ?l.expiry,
            },
        ],
      });
      if (!mounted) return;
      final r = res.obj('receipt');
      final units = lines.fold(0, (n, l) => n + l.qty);
      ref.invalidate(stockOpsProvider);
      setState(() {
        lines.clear();
        _key = 'mob_gr_${const Uuid().v4()}';
      });
      await showDialog<void>(
        context: context,
        builder: (ctx) => AlertDialog(
          icon: const Icon(Icons.check_circle, color: NexoraColors.success, size: 48),
          title: Text(s.t('Stock received', 'បានទទួលស្តុក')),
          content: Text('${r.str('receiptNumber')} · +$units · $warehouse'),
          actions: [FilledButton(onPressed: () => Navigator.pop(ctx), child: Text(s.t('OK', 'យល់ព្រម')))],
        ),
      );
    } on ApiException catch (e) {
      if (mounted) showSnack(context, e.message, error: true);
    } catch (e) {
      if (mounted) showSnack(context, e.toString(), error: true);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final data = ref.watch(stockOpsProvider).valueOrNull;
    final wh = _currentWarehouse(ref, data);
    final units = lines.fold(0, (n, l) => n + l.qty);
    return Scaffold(
      appBar: AppBar(title: Text(s.t('Receive stock', 'ទទួលស្តុក'))),
      body: HardwareScanListener(
        onCode: gunCode,
        child: ListView(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 120),
          children: [
            _warehousePicker(context, ref, data, s),
            const SizedBox(height: 10),
            Row(
              children: [
                Expanded(
                  child: TextField(
                    controller: _supplier,
                    decoration: InputDecoration(labelText: s.t('Supplier', 'អ្នកផ្គត់ផ្គង់'), border: const OutlineInputBorder(), isDense: true),
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: TextField(
                    controller: _ref,
                    decoration: InputDecoration(labelText: s.t('Invoice / PO no.', 'លេខវិក្កយបត្រ'), border: const OutlineInputBorder(), isDense: true),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 12),
            addButtons(),
            if (lines.isEmpty)
              EmptyState(
                icon: Icons.inventory_2_outlined,
                title: s.t('Scan the goods you received', 'ស្កេនទំនិញដែលបានទទួល'),
                message: s.t('Each scan adds one. Tap a line for cost, batch and expiry; the camera button reads them from the label.',
                    'ស្កេនម្តង បន្ថែមមួយ។ ចុចលើជួរ ដើម្បីបញ្ចូលថ្លៃដើម ឡូត៍ និងថ្ងៃផុតកំណត់។ ប៊ូតុងកាមេរ៉ាអានវាពីស្លាក។'),
              ),
            for (final l in lines)
              Card(
                margin: const EdgeInsets.only(top: 10),
                child: Column(
                  children: [
                    ListTile(
                      onTap: () => _editLine(l),
                      leading: ProductImage(l.product.imageUrl, width: 44, height: 44, radius: 8, iconSize: 20),
                      title: Text(l.label(s.isKm), maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w700)),
                      subtitle: Text([
                        '${s.t('now', 'ឥឡូវ')} ${l.product.stockQty}',
                        if (l.unitCost != null) '${s.t('cost', 'ថ្លៃដើម')} ${fmtMoney(l.unitCost!, l.product.currency)}',
                        if (l.batch != null) '${s.t('batch', 'ឡូត៍')} ${l.batch}',
                        if (l.expiry != null) '${s.t('exp', 'ផុត')} ${l.expiry}',
                      ].join(' · ')),
                      trailing: qtyStepper(l),
                    ),
                    Padding(
                      padding: const EdgeInsets.fromLTRB(8, 0, 8, 6),
                      child: Row(
                        children: [
                          TextButton.icon(
                            onPressed: () => _readLabel(l),
                            icon: const Icon(Icons.document_scanner_outlined, size: 18),
                            label: Text(s.t('Read expiry from label', 'អានថ្ងៃផុតកំណត់ពីស្លាក')),
                          ),
                          const Spacer(),
                          TextButton(onPressed: () => _editLine(l), child: Text(s.t('Details', 'លម្អិត'))),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
          ],
        ),
      ),
      bottomNavigationBar: lines.isEmpty
          ? null
          : SafeArea(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(16, 8, 16, 12),
                child: FilledButton.icon(
                  key: const Key('receive-confirm'),
                  style: FilledButton.styleFrom(minimumSize: const Size(0, 54), backgroundColor: NexoraColors.success),
                  onPressed: _saving ? null : () => _confirm(wh),
                  icon: _saving
                      ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                      : const Icon(Icons.check),
                  label: Text(s.t('Add $units to stock · ${lines.length} products', 'បញ្ចូល $units ទៅស្តុក · ${lines.length} មុខ')),
                ),
              ),
            ),
    );
  }
}

// ───────────────────────── Remove (stock out) ─────────────────────────

class _RemoveReason {
  final String code;
  final String movementType;
  final int sign;
  final String en;
  final String km;
  final IconData icon;
  const _RemoveReason(this.code, this.movementType, this.sign, this.en, this.km, this.icon);
}

const _reasons = [
  _RemoveReason('DAMAGED', 'DAMAGED', -1, 'Damaged', 'ខូច', Icons.broken_image_outlined),
  _RemoveReason('EXPIRED', 'DAMAGED', -1, 'Expired', 'ផុតកំណត់', Icons.event_busy_outlined),
  _RemoveReason('SUPPLIER', 'SUPPLIER_RETURN', -1, 'Back to supplier', 'ប្រគល់អ្នកផ្គត់ផ្គង់', Icons.local_shipping_outlined),
  _RemoveReason('LOST', 'ADJUSTMENT', -1, 'Lost / stolen', 'បាត់', Icons.report_gmailerrorred_outlined),
  _RemoveReason('OWN_USE', 'ADJUSTMENT', -1, 'Shop use / sample', 'ប្រើក្នុងហាង / គំរូ', Icons.storefront_outlined),
  _RemoveReason('CUSTOMER_RETURN', 'RETURN', 1, 'Customer return (add back)', 'អតិថិជនប្រគល់វិញ (បញ្ចូលវិញ)', Icons.assignment_return_outlined),
];

class RemoveStockScreen extends ConsumerStatefulWidget {
  final String? productId;
  const RemoveStockScreen({super.key, this.productId});

  @override
  ConsumerState<RemoveStockScreen> createState() => _RemoveStockScreenState();
}

class _RemoveStockScreenState extends ConsumerState<RemoveStockScreen> with _ScanToList {
  final _note = TextEditingController();
  _RemoveReason _reason = _reasons.first;
  String _batch = 'mob_out_${const Uuid().v4()}';
  bool _saving = false;

  @override
  String get scanContext => 'COUNT';

  @override
  void initState() {
    super.initState();
    loadInitial(widget.productId);
  }

  @override
  void dispose() {
    _note.dispose();
    super.dispose();
  }

  Future<void> _confirm(String warehouse) async {
    if (lines.isEmpty || _saving) return;
    final units = lines.fold(0, (n, l) => n + l.qty);
    final ok = await confirmDialog(
      context,
      title: _reason.sign < 0
          ? s.t('Remove $units from stock?', 'ដក $units ចេញពីស្តុក?')
          : s.t('Add $units back to stock?', 'បញ្ចូល $units ទៅស្តុកវិញ?'),
      message: '${s.t(_reason.en, _reason.km)} · $warehouse',
      confirmLabel: s.t('Confirm', 'បញ្ជាក់'),
      cancelLabel: s.t('Cancel', 'បោះបង់'),
      danger: _reason.sign < 0,
    );
    if (!ok || !mounted) return;
    setState(() => _saving = true);
    final api = ref.read(apiClientProvider);
    final done = <StockLine>[];
    try {
      for (final l in lines) {
        final note = _note.text.trim();
        await api.postJson('/commerce/inventory/movements', data: {
          'productId': l.product.id,
          'movementType': _reason.movementType,
          'quantityDelta': _reason.sign * l.qty,
          'warehouse': warehouse,
          'reason': '${_reason.en}${note.isEmpty ? '' : ': $note'}',
          'referenceType': 'MOBILE_STOCK_OUT',
          'referenceId': _batch,
          // Same batch + product = the same movement, so a retry never removes twice.
          'idempotencyKey': '$_batch:${l.product.id}:${l.variant?.code ?? ''}',
          if (l.variant != null) 'notes': 'Option: ${l.variant!.label}',
        });
        done.add(l);
      }
      if (!mounted) return;
      ref.invalidate(stockOpsProvider);
      setState(() {
        lines.clear();
        _note.clear();
        _batch = 'mob_out_${const Uuid().v4()}';
      });
      showSnack(context, _reason.sign < 0 ? s.t('Removed $units from stock', 'បានដក $units ពីស្តុក') : s.t('Added $units back', 'បានបញ្ចូល $units វិញ'));
    } on ApiException catch (e) {
      if (!mounted) return;
      // Lines already saved leave the list; the one that failed stays to fix (e.g. not that many in this warehouse).
      setState(() => lines.removeWhere(done.contains));
      showSnack(context, e.message, error: true);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final data = ref.watch(stockOpsProvider).valueOrNull;
    final wh = _currentWarehouse(ref, data);
    final units = lines.fold(0, (n, l) => n + l.qty);
    final out = _reason.sign < 0;
    return Scaffold(
      appBar: AppBar(title: Text(s.t('Remove stock', 'ដកស្តុក'))),
      body: HardwareScanListener(
        onCode: gunCode,
        child: ListView(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 120),
          children: [
            _warehousePicker(context, ref, data, s),
            const SizedBox(height: 12),
            Text(s.t('Why?', 'មូលហេតុ?'), style: const TextStyle(fontWeight: FontWeight.w800)),
            const SizedBox(height: 6),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                for (final r in _reasons)
                  ChoiceChip(
                    key: Key('reason-${r.code}'),
                    avatar: Icon(r.icon, size: 18),
                    label: Text(s.t(r.en, r.km)),
                    selected: _reason == r,
                    onSelected: (_) => setState(() => _reason = r),
                  ),
              ],
            ),
            const SizedBox(height: 10),
            TextField(
              controller: _note,
              decoration: InputDecoration(labelText: s.t('Note (optional)', 'កំណត់ចំណាំ'), border: const OutlineInputBorder(), isDense: true),
            ),
            const SizedBox(height: 12),
            addButtons(),
            if (lines.isEmpty)
              EmptyState(
                icon: Icons.qr_code_scanner,
                title: s.t('Scan the items to take out', 'ស្កេនទំនិញដែលត្រូវដកចេញ'),
                message: s.t('Each scan adds one.', 'ស្កេនម្តង បន្ថែមមួយ។'),
              ),
            for (final l in lines)
              Card(
                margin: const EdgeInsets.only(top: 10),
                child: ListTile(
                  leading: ProductImage(l.product.imageUrl, width: 44, height: 44, radius: 8, iconSize: 20),
                  title: Text(l.label(s.isKm), maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w700)),
                  subtitle: Text('${s.t('on hand', 'មាន')} ${l.product.stockQty} → ${l.product.stockQty + _reason.sign * l.qty}'),
                  trailing: qtyStepper(l),
                ),
              ),
          ],
        ),
      ),
      bottomNavigationBar: lines.isEmpty
          ? null
          : SafeArea(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(16, 8, 16, 12),
                child: FilledButton.icon(
                  key: const Key('remove-confirm'),
                  style: FilledButton.styleFrom(minimumSize: const Size(0, 54), backgroundColor: out ? NexoraColors.danger : NexoraColors.success),
                  onPressed: _saving ? null : () => _confirm(wh),
                  icon: _saving
                      ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                      : Icon(out ? Icons.remove_circle_outline : Icons.add_circle_outline),
                  label: Text(out ? s.t('Remove $units · ${s.t(_reason.en, _reason.km)}', 'ដក $units · ${_reason.km}') : s.t('Add back $units', 'បញ្ចូលវិញ $units')),
                ),
              ),
            ),
    );
  }
}

// ───────────────────────── Count ─────────────────────────

final _countProvider = FutureProvider.autoDispose.family<Map<String, dynamic>, String>(
  (ref, id) => scopedApi(ref).getJson('/mobile/stock-ops/counts/$id'),
);

class StockCountScreen extends ConsumerStatefulWidget {
  final String id;
  const StockCountScreen({super.key, required this.id});

  @override
  ConsumerState<StockCountScreen> createState() => _StockCountScreenState();
}

class _StockCountScreenState extends ConsumerState<StockCountScreen> {
  bool _busy = false;
  AppStrings get s => AppStrings.of(ref);

  Future<void> _addLine(String productId, {int? setTo}) async {
    await ref.read(apiClientProvider).postJson(
      '/commerce/inventory/count-sessions/${widget.id}/lines',
      data: setTo == null ? {'productId': productId, 'incrementBy': 1} : {'productId': productId, 'countedQty': setTo},
    );
  }

  Future<ScanFeedback> _count(ScannedCode code, List<ScanLookup> needsHelp) async {
    final r = await lookupCode(ref, code.value, format: code.format, context: 'COUNT');
    if (!r.found) {
      needsHelp.add(r);
      return ScanFeedback(s.t('Code ${r.code}: choose or add it', 'កូដ ${r.code}៖ ជ្រើស ឬបន្ថែម'), tone: ScanTone.warn, close: true);
    }
    try {
      await _addLine(r.product!.id);
    } on ApiException catch (e) {
      return ScanFeedback(e.message, tone: ScanTone.error);
    }
    return ScanFeedback('+1 ${r.label(s.isKm)}');
  }

  Future<void> _scan() async {
    final needsHelp = <ScanLookup>[];
    await scanMany(context, title: s.t('Scan to count', 'ស្កេនដើម្បីរាប់'), onCode: (c) => _count(c, needsHelp));
    if (needsHelp.isNotEmpty && mounted) {
      final p = await resolveLookup(context, ref, needsHelp.first);
      if (p != null) await _safe(() => _addLine(p.id));
    }
    ref.invalidate(_countProvider(widget.id));
  }

  Future<void> _gun(String code) async {
    try {
      final r = await lookupCode(ref, code, context: 'COUNT');
      if (!mounted) return;
      final p = r.found ? r.product : await resolveLookup(context, ref, r);
      if (p != null) await _addLine(p.id);
      HapticFeedback.selectionClick();
    } on ApiException catch (e) {
      if (mounted) showSnack(context, e.message, error: true);
    }
    ref.invalidate(_countProvider(widget.id));
  }

  Future<void> _safe(Future<void> Function() run) async {
    try {
      await run();
    } on ApiException catch (e) {
      if (mounted) showSnack(context, e.message, error: true);
    }
  }

  Future<void> _setExact(Map<String, dynamic> line) async {
    final c = TextEditingController(text: '${line.integer('countedQty')}');
    final v = await showDialog<int>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(line.str('productName')),
        content: TextField(
          controller: c,
          autofocus: true,
          keyboardType: TextInputType.number,
          decoration: InputDecoration(labelText: s.t('Counted on the shelf', 'ចំនួនរាប់បាននៅលើធ្នើ'), border: const OutlineInputBorder()),
          onSubmitted: (t) => Navigator.pop(ctx, int.tryParse(t)),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: Text(s.t('Cancel', 'បោះបង់'))),
          FilledButton(onPressed: () => Navigator.pop(ctx, int.tryParse(c.text)), child: Text(s.t('Save', 'រក្សាទុក'))),
        ],
      ),
    );
    if (v == null || v < 0) return;
    await _safe(() => _addLine(line.str('productId'), setTo: v));
    ref.invalidate(_countProvider(widget.id));
  }

  Future<void> _step(String path, String success) async {
    setState(() => _busy = true);
    await _safe(() async {
      await ref.read(apiClientProvider).postJson('/commerce/inventory/count-sessions/${widget.id}/$path');
      if (mounted) showSnack(context, success);
    });
    ref.invalidate(_countProvider(widget.id));
    ref.invalidate(stockOpsProvider);
    if (mounted) setState(() => _busy = false);
  }

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(_countProvider(widget.id));
    return Scaffold(
      appBar: AppBar(title: Text(s.t('Stock count', 'រាប់ស្តុក'))),
      body: AsyncView<Map<String, dynamic>>(
        value: async,
        onRetry: () => ref.invalidate(_countProvider(widget.id)),
        builder: (d) {
          final session = d.obj('session');
          final status = session.str('status');
          final open = status == 'IN_PROGRESS';
          final lines = session.list('lines');
          final off = lines.where((l) => l.integer('variance') != 0).length;
          return HardwareScanListener(
            enabled: open,
            onCode: _gun,
            child: Column(
              children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
                  child: Column(
                    children: [
                      Row(
                        children: [
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text('${session.str('sessionNumber')} · ${session.str('warehouse')}', style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 16)),
                                Text('${lines.length} ${s.t('products counted', 'ផលិតផលបានរាប់')} · $off ${s.t('different from system', 'ខុសពីប្រព័ន្ធ')}',
                                    style: const TextStyle(color: NexoraColors.mutedText)),
                              ],
                            ),
                          ),
                          StatusPill.forStatus(status),
                        ],
                      ),
                      if (open) ...[
                        const SizedBox(height: 12),
                        FilledButton.icon(
                          key: const Key('count-scan'),
                          style: FilledButton.styleFrom(minimumSize: const Size(double.infinity, 52)),
                          onPressed: _scan,
                          icon: const Icon(Icons.qr_code_scanner),
                          label: Text(s.t('Scan items (each scan = 1)', 'ស្កេនទំនិញ (ស្កេនម្តង = ១)')),
                        ),
                      ],
                    ],
                  ),
                ),
                Expanded(
                  child: RefreshIndicator(
                    onRefresh: () async {
                      final _ = await ref.refresh(_countProvider(widget.id).future);
                    },
                    child: lines.isEmpty
                        ? ListView(children: [
                            EmptyState(
                              icon: Icons.fact_check_outlined,
                              title: s.t('Nothing counted yet', 'មិនទាន់បានរាប់'),
                              message: s.t('Scan every item on the shelf. Tap a line to type the number instead.', 'ស្កេនទំនិញទាំងអស់នៅលើធ្នើ។ ចុចលើជួរដើម្បីវាយចំនួន។'),
                            ),
                          ])
                        : ListView.separated(
                            padding: const EdgeInsets.fromLTRB(16, 0, 16, 100),
                            itemCount: lines.length,
                            separatorBuilder: (_, _) => const Divider(height: 1),
                            itemBuilder: (_, i) {
                              final l = lines[i];
                              final v = l.integer('variance');
                              return ListTile(
                                contentPadding: EdgeInsets.zero,
                                onTap: open ? () => _setExact(l) : null,
                                title: Text(l.str('productName'), style: const TextStyle(fontWeight: FontWeight.w700)),
                                subtitle: Text('${s.t('System', 'ប្រព័ន្ធ')} ${l.integer('expectedQty')} · ${l.str('sku')}'),
                                trailing: Column(
                                  mainAxisAlignment: MainAxisAlignment.center,
                                  crossAxisAlignment: CrossAxisAlignment.end,
                                  children: [
                                    Text('${l.integer('countedQty')}', style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w800)),
                                    if (v != 0)
                                      Text('${v > 0 ? '+' : ''}$v',
                                          style: TextStyle(fontWeight: FontWeight.w800, color: v > 0 ? NexoraColors.success : NexoraColors.danger)),
                                  ],
                                ),
                              );
                            },
                          ),
                  ),
                ),
              ],
            ),
          );
        },
      ),
      bottomNavigationBar: async.valueOrNull == null
          ? null
          : Builder(builder: (context) {
              final d = async.valueOrNull!;
              final status = d.obj('session').str('status');
              final hasLines = d.obj('session').list('lines').isNotEmpty;
              if (status == 'IN_PROGRESS' && hasLines) {
                return SafeArea(
                  child: Padding(
                    padding: const EdgeInsets.fromLTRB(16, 8, 16, 12),
                    child: FilledButton.icon(
                      key: const Key('count-submit'),
                      style: FilledButton.styleFrom(minimumSize: const Size(0, 52)),
                      onPressed: _busy ? null : () => _step('submit', s.t('Sent for approval', 'បានផ្ញើសុំអនុម័ត')),
                      icon: const Icon(Icons.send),
                      label: Text(s.t('Finish count & send for approval', 'បញ្ចប់ការរាប់ ហើយផ្ញើសុំអនុម័ត')),
                    ),
                  ),
                );
              }
              if (status == 'SUBMITTED' && d.flag('canApprove')) {
                return SafeArea(
                  child: Padding(
                    padding: const EdgeInsets.fromLTRB(16, 8, 16, 12),
                    child: FilledButton.icon(
                      key: const Key('count-approve'),
                      style: FilledButton.styleFrom(minimumSize: const Size(0, 52), backgroundColor: NexoraColors.success),
                      onPressed: _busy ? null : () => _step('approve', s.t('Stock updated to the count', 'ស្តុកបានកែតាមការរាប់')),
                      icon: const Icon(Icons.verified),
                      label: Text(s.t('Approve: set stock to the count', 'អនុម័ត៖ កែស្តុកតាមការរាប់')),
                    ),
                  ),
                );
              }
              return const SizedBox.shrink();
            }),
    );
  }
}
