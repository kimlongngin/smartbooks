import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../../../core/l10n/app_strings.dart';
import '../../../core/network/api_client.dart';
import '../../../core/theme/app_theme.dart';
import '../../../core/widgets/nexora_widgets.dart';
import '../../../core/widgets/ui.dart';
import '../../auth/presentation/auth_provider.dart';
import '../../scan/code_scanner.dart';
import '../data/products_api.dart';
import '../data/scan_api.dart';
import 'product_widgets.dart';
import 'scan_flows.dart';

class StockWarehouse {
  final String id;
  final String code;
  final String name;
  final String type;
  const StockWarehouse({
    required this.id,
    required this.code,
    required this.name,
    required this.type,
  });

  factory StockWarehouse.fromJson(Map<String, dynamic> j) => StockWarehouse(
        id: j.str('id'),
        code: j.str('code'),
        name: j.str('name', 'Warehouse'),
        type: j.str('type', 'STORE'),
      );
}

class StockOverviewBundle {
  final List<Product> products;
  final List<StockWarehouse> warehouses;
  final Map<String, Map<String, int>> qtyByProductAndWarehouse;

  const StockOverviewBundle({
    required this.products,
    required this.warehouses,
    required this.qtyByProductAndWarehouse,
  });

  int qtyFor(Product p, String? warehouseId) {
    if (warehouseId == null) return p.stockQty;
    return qtyByProductAndWarehouse[p.id]?[warehouseId] ?? 0;
  }
}

final stockListProvider = FutureProvider.autoDispose<StockOverviewBundle>((ref) async {
  final api = scopedApi(ref);
  final results = await Future.wait([
    api.getJson('/mobile/products', queryParameters: {'limit': '200', 'sort': 'stock'}),
    api.getJson('/mobile/stock/warehouses').catchError((_) => <String, dynamic>{}),
  ]);

  final products = results[0].list('products').map(Product.fromJson).toList();
  final whJson = results[1];
  final warehouses = whJson.list('warehouses').map(StockWarehouse.fromJson).toList();

  final rawByProduct = whJson['byProduct'];
  final qtyMap = <String, Map<String, int>>{};
  if (rawByProduct is Map) {
    for (final entry in rawByProduct.entries) {
      final prodId = entry.key.toString();
      final inner = <String, int>{};
      if (entry.value is List) {
        for (final cell in entry.value as List) {
          if (cell is Map) {
            final wid = cell['warehouseId']?.toString() ?? '';
            final q = (cell['qty'] as num?)?.toInt() ?? 0;
            if (wid.isNotEmpty) inner[wid] = q;
          }
        }
      }
      qtyMap[prodId] = inner;
    }
  }

  return StockOverviewBundle(
    products: products,
    warehouses: warehouses,
    qtyByProductAndWarehouse: qtyMap,
  );
});

class StockListScreen extends ConsumerStatefulWidget {
  const StockListScreen({super.key});

  @override
  ConsumerState<StockListScreen> createState() => _StockListScreenState();
}

class _StockListScreenState extends ConsumerState<StockListScreen> {
  final _searchCtrl = TextEditingController();
  String _search = '';
  String _statusFilter = 'ALL'; // ALL | IN | LOW | OUT
  String? _selectedWarehouseId; // null = All warehouses
  bool _grid = false; // table (default) or picture grid; remembered on this phone
  static const _viewKey = 'stock_list_view';

  @override
  void initState() {
    super.initState();
    SharedPreferences.getInstance().then((p) {
      if (mounted && p.getString(_viewKey) == 'grid') setState(() => _grid = true);
    });
  }

  Future<void> _setGrid(bool grid) async {
    setState(() => _grid = grid);
    (await SharedPreferences.getInstance()).setString(_viewKey, grid ? 'grid' : 'table');
  }

  /// Stock keepers add a product that is not in the list yet: the search text starts the name, or a
  /// scanned/typed barcode fills the barcode.
  Future<void> _addProduct({String? barcode, String? name}) async {
    final p = await registerProduct(context, barcode: barcode, name: name);
    if (p == null || !mounted) return;
    ref.invalidate(stockListProvider);
    _searchCtrl.clear();
    setState(() => _search = '');
    context.push('/products/${p.id}');
  }

  Future<void> _scanFind() async {
    final s = AppStrings.of(ref);
    final c = await scanCode(context, title: s.t('Find in stock by barcode', 'រកក្នុងស្តុកតាមបាកូដ'));
    if (c == null || !mounted) return;
    try {
      final r = await lookupCode(ref, c.value, format: c.format, context: 'CATALOG');
      if (!mounted) return;
      // Found: open it. Not found: stock keepers are offered "Add product" with the barcode filled in.
      final p = await resolveLookup(context, ref, r);
      if (p == null || !mounted) return;
      ref.invalidate(stockListProvider);
      context.push('/products/${p.id}');
    } catch (e) {
      if (mounted) showSnack(context, e.toString(), error: true);
    }
  }

  @override
  void dispose() {
    _searchCtrl.dispose();
    super.dispose();
  }

  Future<void> _openMoveSheet(
    BuildContext context,
    StockOverviewBundle bundle,
    Product product,
  ) async {
    final s = AppStrings.of(ref);
    if (bundle.warehouses.length < 2) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            s.t(
              'You need at least 2 warehouses/stocks to move items. Add another stock in Web → Inventory → Warehouses.',
              'ត្រូវការឃ្លាំង/ស្តុកយ៉ាងតិច ២ ដើម្បីផ្ទេរទំនិញ។ សូមបន្ថែមឃ្លាំងមួយទៀតក្នុង Web → Inventory → Warehouses។',
            ),
          ),
        ),
      );
      return;
    }

    final moved = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(24)),
      ),
      builder: (_) => _MoveStockSheet(
        product: product,
        bundle: bundle,
        initialFromId: _selectedWarehouseId,
      ),
    );

    if (moved == true && mounted) {
      ref.invalidate(stockListProvider);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final stockAsync = ref.watch(stockListProvider);
    // Products & stock permission (stock keeper / manager): add products and move stock. Sellers only look.
    final canEdit = ref.watch(authProvider.select((a) => a.bootstrap?.permissions.canEditStock ?? false));
    final canMove = canEdit;

    return Scaffold(
      floatingActionButton: canEdit
          ? FloatingActionButton.extended(
              key: const Key('stock-list-add'),
              onPressed: () => _addProduct(),
              icon: const Icon(Icons.add),
              label: Text(s.t('Add product', 'បន្ថែមផលិតផល')),
            )
          : null,
      appBar: AppBar(
        title: Text(
          s.t('Stock List', 'បញ្ជីស្តុកទំនិញ'),
          style: const TextStyle(fontWeight: FontWeight.w800),
        ),
        actions: [
          IconButton(
            key: const Key('stock-list-view'),
            tooltip: _grid ? s.t('Show as table', 'បង្ហាញជាតារាង') : s.t('Show as pictures', 'បង្ហាញជារូបភាព'),
            onPressed: () => _setGrid(!_grid),
            icon: Icon(_grid ? Icons.table_rows_outlined : Icons.grid_view_rounded),
          ),
          IconButton(
            key: const Key('stock-list-scan'),
            tooltip: s.t('Find by barcode', 'រកតាមបាកូដ'),
            onPressed: _scanFind,
            icon: const Icon(Icons.qr_code_scanner),
          ),
          TextButton.icon(
            key: const Key('stock-list-work'),
            onPressed: () => context.push('/stock/work'),
            icon: const Icon(Icons.inventory_outlined),
            label: Text(s.t('Stock work', 'ការងារស្តុក')),
          ),
          IconButton(
            tooltip: s.t('Refresh', 'ផ្ទុកឡើងវិញ'),
            onPressed: () => ref.invalidate(stockListProvider),
            icon: const Icon(Icons.refresh_rounded),
          ),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: () async {
          final _ = await ref.refresh(stockListProvider.future);
        },
        child: stockAsync.when(
          loading: () => const Center(child: CircularProgressIndicator()),
          error: (e, _) => ListView(
            padding: const EdgeInsets.all(24),
            children: [
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(20),
                  child: Column(
                    children: [
                      const Icon(Icons.cloud_off_rounded, size: 40, color: NexoraColors.danger),
                      const SizedBox(height: 12),
                      Text(e.toString(), textAlign: TextAlign.center),
                      const SizedBox(height: 14),
                      FilledButton(
                        onPressed: () => ref.invalidate(stockListProvider),
                        child: Text(s.t('Retry', 'សាកល្បងម្តងទៀត')),
                      ),
                    ],
                  ),
                ),
              ),
            ],
          ),
          data: (bundle) {
            final products = bundle.products;
            final totalUnits = products.fold<int>(
              0,
              (sum, p) {
                final q = bundle.qtyFor(p, _selectedWarehouseId);
                return sum + (q > 0 ? q : 0);
              },
            );
            final lowCount = products.where((p) => p.stockStatus == 'LOW').length;
            final outCount = products.where((p) => p.stockStatus == 'OUT').length;
            final totalValue = products.fold<double>(
              0,
              (sum, p) {
                final q = bundle.qtyFor(p, _selectedWarehouseId);
                return sum + p.price * (q > 0 ? q : 0);
              },
            );
            final currency = products.isNotEmpty ? products.first.currency : 'USD';

            final filtered = products.where((p) {
              if (_statusFilter != 'ALL' && p.stockStatus != _statusFilter) return false;
              if (_search.isEmpty) return true;
              final name = p.name.toLowerCase();
              final nameKm = (p.nameKm ?? '').toLowerCase();
              final sku = p.sku.toLowerCase();
              return name.contains(_search) || nameKm.contains(_search) || sku.contains(_search) || (p.barcode ?? '').contains(_search);
            }).toList();

            return ListView(
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 96),
              children: [
                // Summary KPI Strip
                SizedBox(
                  height: 82,
                  child: ListView(
                    scrollDirection: Axis.horizontal,
                    children: [
                      _SummaryPill(
                        label: s.t('Total SKUs', 'ផលិតផលសរុប'),
                        value: '${products.length}',
                        color: NexoraColors.primaryBlue,
                      ),
                      const SizedBox(width: 10),
                      _SummaryPill(
                        label: s.t('Total Units', 'ចំនួនស្តុក'),
                        value: '$totalUnits',
                        color: NexoraColors.success,
                      ),
                      const SizedBox(width: 10),
                      _SummaryPill(
                        label: s.t('Stock Value', 'តម្លៃស្តុក'),
                        value: fmtMoney(totalValue, currency),
                        color: NexoraColors.accentPurple,
                      ),
                      const SizedBox(width: 10),
                      _SummaryPill(
                        label: s.t('Low / Out', 'ទាប / អស់'),
                        value: '$lowCount / $outCount',
                        color: (lowCount + outCount) > 0 ? NexoraColors.danger : NexoraColors.success,
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 12),

                // Warehouse / Stock Selector Chips
                if (bundle.warehouses.isNotEmpty) ...[
                  SingleChildScrollView(
                    scrollDirection: Axis.horizontal,
                    child: Row(
                      children: [
                        ChoiceChip(
                          avatar: const Icon(Icons.warehouse_outlined, size: 16),
                          label: Text(
                            s.t('All Stocks', 'ស្តុកទាំងអស់'),
                            style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w700),
                          ),
                          selected: _selectedWarehouseId == null,
                          onSelected: (_) => setState(() => _selectedWarehouseId = null),
                        ),
                        const SizedBox(width: 8),
                        for (final w in bundle.warehouses) ...[
                          ChoiceChip(
                            label: Text(
                              w.name,
                              style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w700),
                            ),
                            selected: _selectedWarehouseId == w.id,
                            onSelected: (_) => setState(() => _selectedWarehouseId = w.id),
                          ),
                          const SizedBox(width: 8),
                        ],
                      ],
                    ),
                  ),
                  const SizedBox(height: 10),
                ],

                // Search Bar
                TextField(
                  controller: _searchCtrl,
                  decoration: InputDecoration(
                    hintText: s.t('Search name, SKU or barcode...', 'ស្វែងរកឈ្មោះ SKU ឬបាកូដ...'),
                    prefixIcon: const Icon(Icons.search_rounded),
                    suffixIcon: _search.isNotEmpty
                        ? IconButton(
                            icon: const Icon(Icons.close_rounded, size: 18),
                            onPressed: () {
                              _searchCtrl.clear();
                              setState(() => _search = '');
                            },
                          )
                        : null,
                  ),
                  onChanged: (v) => setState(() => _search = v.trim().toLowerCase()),
                ),
                const SizedBox(height: 10),

                // Status Filter Pills
                SingleChildScrollView(
                  scrollDirection: Axis.horizontal,
                  child: Row(
                    children: [
                      for (final entry in [
                        ('ALL', s.t('All (${products.length})', 'ទាំងអស់ (${products.length})')),
                        ('IN', s.t('In Stock', 'មានស្តុក')),
                        ('LOW', s.t('Low ($lowCount)', 'ស្តុកទាប ($lowCount)')),
                        ('OUT', s.t('Out ($outCount)', 'អស់ស្តុក ($outCount)')),
                      ]) ...[
                        ChoiceChip(
                          label: Text(entry.$2, style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w700)),
                          selected: _statusFilter == entry.$1,
                          onSelected: (_) => setState(() => _statusFilter = entry.$1),
                        ),
                        const SizedBox(width: 8),
                      ],
                    ],
                  ),
                ),
                const SizedBox(height: 14),

                // Stock Data Table
                if (filtered.isEmpty)
                  Column(
                    children: [
                      NexoraEmptyState(
                        icon: Icons.table_chart_outlined,
                        title: s.t('No stock items found', 'មិនមានទំនិញក្នុងស្តុកទេ'),
                        subtitle: canEdit
                            ? s.t('Not in the list yet? Add it as a new product.', 'មិនទាន់មានក្នុងបញ្ជី? បន្ថែមជាផលិតផលថ្មី។')
                            : s.t('Try clearing your search or status filter. Ask a stock keeper to add a missing product.',
                                'សូមលុបការស្វែងរក ឬតម្រង។ សូមឲ្យអ្នកថែស្តុកបន្ថែមផលិតផលដែលខ្វះ។'),
                      ),
                      if (canEdit)
                        FilledButton.icon(
                          key: const Key('stock-list-add-missing'),
                          onPressed: () {
                            final typed = _searchCtrl.text.trim();
                            final isCode = RegExp(r'^[0-9]{6,14}$').hasMatch(typed);
                            _addProduct(barcode: isCode ? typed : null, name: isCode || typed.isEmpty ? null : typed);
                          },
                          icon: const Icon(Icons.add_box_outlined),
                          label: Text(_searchCtrl.text.trim().isEmpty
                              ? s.t('Add product', 'បន្ថែមផលិតផល')
                              : s.t('Add "${_searchCtrl.text.trim()}"', 'បន្ថែម "${_searchCtrl.text.trim()}"')),
                        ),
                    ],
                  )
                else if (_grid)
                  _StockGrid(
                    products: filtered,
                    qtyFor: (p) => bundle.qtyFor(p, _selectedWarehouseId),
                    canMove: canMove,
                    onMove: (p) => _openMoveSheet(context, bundle, p),
                  )
                else
                  Card(
                    clipBehavior: Clip.antiAlias,
                    child: SingleChildScrollView(
                      scrollDirection: Axis.horizontal,
                      child: DataTable(
                        headingRowColor: WidgetStateProperty.all(
                          NexoraColors.primaryBlue.withValues(alpha: 0.08),
                        ),
                        columnSpacing: 18,
                        horizontalMargin: 14,
                        dataRowMinHeight: 58,
                        dataRowMaxHeight: 68,
                        columns: [
                          DataColumn(
                            label: Text(
                              s.t('Product', 'ផលិតផល'),
                              style: const TextStyle(fontWeight: FontWeight.w800),
                            ),
                          ),
                          DataColumn(
                            numeric: true,
                            label: Text(
                              s.t('On Hand', 'ក្នុងស្តុក'),
                              style: const TextStyle(fontWeight: FontWeight.w800),
                            ),
                          ),
                          DataColumn(
                            numeric: true,
                            label: Text(
                              s.t('Price', 'តម្លៃ'),
                              style: const TextStyle(fontWeight: FontWeight.w800),
                            ),
                          ),
                          DataColumn(
                            numeric: true,
                            label: Text(
                              s.t('Value', 'តម្លៃសរុប'),
                              style: const TextStyle(fontWeight: FontWeight.w800),
                            ),
                          ),
                          DataColumn(
                            label: Text(
                              s.t('Status', 'ស្ថានភាព'),
                              style: const TextStyle(fontWeight: FontWeight.w800),
                            ),
                          ),
                          if (canMove)
                            DataColumn(
                              label: Text(
                                s.t('Transfer', 'ផ្ទេរស្តុក'),
                                style: const TextStyle(fontWeight: FontWeight.w800),
                              ),
                            ),
                        ],
                        rows: filtered.map((p) {
                          final onHand = bundle.qtyFor(p, _selectedWarehouseId);
                          final lineValue = p.price * (onHand > 0 ? onHand : 0);
                          return DataRow(
                            onSelectChanged: (_) => context.push('/products/${p.id}'),
                            cells: [
                              DataCell(
                                Row(
                                  mainAxisSize: MainAxisSize.min,
                                  children: [
                                    GestureDetector(
                                      key: Key('stock-row-image-${p.id}'),
                                      onTap: p.images.isEmpty ? null : () => showProductImages(context, p.images, title: p.displayName(s.isKm)),
                                      child: ProductImage(p.imageUrl, width: 38, height: 38, radius: 8, iconSize: 18),
                                    ),
                                    const SizedBox(width: 10),
                                    ConstrainedBox(
                                      constraints: const BoxConstraints(maxWidth: 155),
                                      child: Column(
                                        mainAxisAlignment: MainAxisAlignment.center,
                                        crossAxisAlignment: CrossAxisAlignment.start,
                                        children: [
                                          Text(
                                            p.displayName(s.isKm),
                                            maxLines: 1,
                                            overflow: TextOverflow.ellipsis,
                                            style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13.5),
                                          ),
                                          Text(
                                            p.sku,
                                            maxLines: 1,
                                            overflow: TextOverflow.ellipsis,
                                            style: const TextStyle(fontSize: 11, color: NexoraColors.mutedText),
                                          ),
                                        ],
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                              DataCell(
                                Text(
                                  '$onHand ${p.unit}',
                                  style: const TextStyle(fontWeight: FontWeight.w700),
                                ),
                              ),
                              DataCell(Text(fmtMoney(p.price, p.currency))),
                              DataCell(
                                Text(
                                  fmtMoney(lineValue, p.currency),
                                  style: const TextStyle(fontWeight: FontWeight.w600),
                                ),
                              ),
                              DataCell(StockBadge(p, compact: true)),
                              if (canMove)
                                DataCell(
                                  FilledButton.tonalIcon(
                                    style: FilledButton.styleFrom(
                                      minimumSize: const Size(84, 34),
                                      padding: const EdgeInsets.symmetric(horizontal: 10),
                                      visualDensity: VisualDensity.compact,
                                    ),
                                    onPressed: () => _openMoveSheet(context, bundle, p),
                                    icon: const Icon(Icons.swap_horiz_rounded, size: 16),
                                    label: Text(
                                      s.t('Move', 'ផ្ទេរ'),
                                      style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w700),
                                    ),
                                  ),
                                ),
                            ],
                          );
                        }).toList(),
                      ),
                    ),
                  ),
              ],
            );
          },
        ),
      ),
    );
  }
}

class _MoveStockSheet extends ConsumerStatefulWidget {
  final Product product;
  final StockOverviewBundle bundle;
  final String? initialFromId;

  const _MoveStockSheet({
    required this.product,
    required this.bundle,
    this.initialFromId,
  });

  @override
  ConsumerState<_MoveStockSheet> createState() => _MoveStockSheetState();
}

class _MoveStockSheetState extends ConsumerState<_MoveStockSheet> {
  late String _fromId;
  late String _toId;
  final _qtyCtrl = TextEditingController(text: '1');
  final _reasonCtrl = TextEditingController();
  bool _submitting = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    final whs = widget.bundle.warehouses;
    _fromId = widget.initialFromId != null && whs.any((w) => w.id == widget.initialFromId)
        ? widget.initialFromId!
        : whs.first.id;
    _toId = whs.firstWhere((w) => w.id != _fromId, orElse: () => whs.last).id;
  }

  @override
  void dispose() {
    _qtyCtrl.dispose();
    _reasonCtrl.dispose();
    super.dispose();
  }

  int _qtyIn(String whId) => widget.bundle.qtyFor(widget.product, whId);

  Future<void> _submit() async {
    final qty = int.tryParse(_qtyCtrl.text.trim()) ?? 0;
    if (qty <= 0) {
      setState(() => _error = 'Enter a valid quantity (at least 1)');
      return;
    }
    if (_fromId == _toId) {
      setState(() => _error = 'Source and destination stock must be different');
      return;
    }

    setState(() {
      _submitting = true;
      _error = null;
    });

    try {
      final res = await ref.read(apiClientProvider).postJson(
        '/mobile/stock/move',
        data: {
          'productId': widget.product.id,
          'fromWarehouseId': _fromId,
          'toWarehouseId': _toId,
          'qty': qty,
          'reason': _reasonCtrl.text.trim().isEmpty ? null : _reasonCtrl.text.trim(),
          'instant': true,
        },
      );
      final trf = res.obj('transfer');
      final trfNum = trf.str('transferNumber');
      final status = trf.str('status', 'COMPLETED');
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Moved $qty ${widget.product.unit} · $trfNum ($status)')),
        );
        Navigator.pop(context, true);
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _submitting = false;
          _error = e.toString();
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final whs = widget.bundle.warehouses;
    final fromQty = _qtyIn(_fromId);

    return Padding(
      padding: EdgeInsets.fromLTRB(20, 4, 20, MediaQuery.of(context).viewInsets.bottom + 24),
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                ProductImage(widget.product.imageUrl, width: 48, height: 48, radius: 12, iconSize: 22),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        s.t('Move Stock', 'ផ្ទេរស្តុកទំនិញ'),
                        style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800),
                      ),
                      Text(
                        '${widget.product.displayName(s.isKm)} · ${widget.product.sku}',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(fontSize: 12.5, color: NexoraColors.mutedText),
                      ),
                    ],
                  ),
                ),
                IconButton(
                  tooltip: s.t('Close', 'បិទ'),
                  onPressed: () => Navigator.pop(context, false),
                  icon: const Icon(Icons.close_rounded),
                ),
              ],
            ),
            const SizedBox(height: 16),
            DropdownButtonFormField<String>(
              initialValue: _fromId,
              decoration: InputDecoration(
                labelText: s.t('From Stock', 'ពីស្តុក'),
                prefixIcon: const Icon(Icons.outbox_rounded),
              ),
              items: [
                for (final w in whs)
                  DropdownMenuItem(
                    value: w.id,
                    child: Text('${w.name} (${_qtyIn(w.id)} ${widget.product.unit})'),
                  ),
              ],
              onChanged: (v) {
                if (v == null) return;
                setState(() {
                  _fromId = v;
                  if (_toId == _fromId) {
                    _toId = whs.firstWhere((w) => w.id != _fromId).id;
                  }
                });
              },
            ),
            const SizedBox(height: 12),
            DropdownButtonFormField<String>(
              initialValue: _toId,
              decoration: InputDecoration(
                labelText: s.t('To Stock', 'ទៅស្តុក'),
                prefixIcon: const Icon(Icons.move_to_inbox_rounded),
              ),
              items: [
                for (final w in whs.where((w) => w.id != _fromId))
                  DropdownMenuItem(
                    value: w.id,
                    child: Text('${w.name} (${_qtyIn(w.id)} ${widget.product.unit})'),
                  ),
              ],
              onChanged: (v) {
                if (v != null) setState(() => _toId = v);
              },
            ),
            const SizedBox(height: 12),
            TextField(
              controller: _qtyCtrl,
              keyboardType: TextInputType.number,
              decoration: InputDecoration(
                labelText: s.t('Quantity (${widget.product.unit})', 'ចំនួន (${widget.product.unit})'),
                helperText: s.t(
                  'Available in source stock: $fromQty ${widget.product.unit}',
                  'ចំនួនមានក្នុងស្តុកដើម៖ $fromQty ${widget.product.unit}',
                ),
                prefixIcon: const Icon(Icons.numbers_rounded),
              ),
            ),
            const SizedBox(height: 12),
            TextField(
              controller: _reasonCtrl,
              decoration: InputDecoration(
                labelText: s.t('Reason / Note (optional)', 'មូលហេតុ / កំណត់ចំណាំ'),
                prefixIcon: const Icon(Icons.notes_rounded),
              ),
            ),
            if (_error != null) ...[
              const SizedBox(height: 12),
              Text(
                _error!,
                style: const TextStyle(color: NexoraColors.danger, fontSize: 13, fontWeight: FontWeight.w600),
              ),
            ],
            const SizedBox(height: 18),
            FilledButton.icon(
              onPressed: _submitting ? null : _submit,
              icon: _submitting
                  ? const SizedBox(
                      width: 18,
                      height: 18,
                      child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                    )
                  : const Icon(Icons.swap_horiz_rounded),
              label: Text(s.t('Confirm Move Stock', 'បញ្ជាក់ការផ្ទេរស្តុក')),
            ),
          ],
        ),
      ),
    );
  }
}

/// Picture view of the stock list: tap the picture to see the main and extra photos, tap the card to open the product.
class _StockGrid extends ConsumerWidget {
  final List<Product> products;
  final int Function(Product) qtyFor;
  final bool canMove;
  final void Function(Product) onMove;
  const _StockGrid({required this.products, required this.qtyFor, required this.canMove, required this.onMove});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    return LayoutBuilder(
      builder: (context, box) {
        final cols = box.maxWidth >= 1000 ? 5 : box.maxWidth >= 760 ? 4 : box.maxWidth >= 520 ? 3 : 2;
        return GridView.builder(
          shrinkWrap: true,
          physics: const NeverScrollableScrollPhysics(),
          itemCount: products.length,
          gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
            crossAxisCount: cols,
            mainAxisSpacing: 10,
            crossAxisSpacing: 10,
            mainAxisExtent: canMove ? 262 : 226,
          ),
          itemBuilder: (context, i) {
            final p = products[i];
            final onHand = qtyFor(p);
            return Card(
              key: Key('stock-card-${p.id}'),
              clipBehavior: Clip.antiAlias,
              margin: EdgeInsets.zero,
              child: InkWell(
                onTap: () => context.push('/products/${p.id}'),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Expanded(
                      child: Stack(
                        fit: StackFit.expand,
                        children: [
                          GestureDetector(
                            key: Key('stock-card-image-${p.id}'),
                            onTap: p.images.isEmpty ? null : () => showProductImages(context, p.images, title: p.displayName(s.isKm)),
                            child: ProductImage(p.imageUrl, radius: 0, iconSize: 36),
                          ),
                          Positioned(left: 6, top: 6, child: StockBadge(p, compact: true)),
                          if (p.images.length > 1)
                            Positioned(
                              right: 6,
                              bottom: 6,
                              child: Container(
                                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                                decoration: BoxDecoration(color: Colors.black54, borderRadius: BorderRadius.circular(8)),
                                child: Row(
                                  mainAxisSize: MainAxisSize.min,
                                  children: [
                                    const Icon(Icons.photo_library_outlined, size: 12, color: Colors.white),
                                    const SizedBox(width: 3),
                                    Text('${p.images.length}', style: const TextStyle(color: Colors.white, fontSize: 11, fontWeight: FontWeight.w700)),
                                  ],
                                ),
                              ),
                            ),
                        ],
                      ),
                    ),
                    Padding(
                      padding: const EdgeInsets.fromLTRB(10, 8, 10, 8),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(p.displayName(s.isKm), maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13.5)),
                          Text(p.sku, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 11, color: NexoraColors.mutedText)),
                          const SizedBox(height: 4),
                          Row(
                            children: [
                              Expanded(
                                child: Text('$onHand ${p.unit}',
                                    style: TextStyle(fontWeight: FontWeight.w800, color: onHand <= 0 ? NexoraColors.danger : null)),
                              ),
                              Text(fmtMoney(p.price, p.currency), style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600)),
                            ],
                          ),
                          if (canMove) ...[
                            const SizedBox(height: 6),
                            SizedBox(
                              height: 30,
                              width: double.infinity,
                              child: FilledButton.tonalIcon(
                                style: FilledButton.styleFrom(padding: EdgeInsets.zero, visualDensity: VisualDensity.compact),
                                onPressed: () => onMove(p),
                                icon: const Icon(Icons.swap_horiz_rounded, size: 16),
                                label: Text(s.t('Move', 'ផ្ទេរ'), style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w700)),
                              ),
                            ),
                          ],
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            );
          },
        );
      },
    );
  }
}

class _SummaryPill extends StatelessWidget {
  final String label;
  final String value;
  final Color color;

  const _SummaryPill({
    required this.label,
    required this.value,
    required this.color,
  });

  @override
  Widget build(BuildContext context) {
    return Container(
      constraints: const BoxConstraints(minWidth: 112),
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
      decoration: BoxDecoration(
        color: Theme.of(context).cardColor,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: color.withValues(alpha: 0.28)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          Text(
            label,
            style: const TextStyle(fontSize: 11.5, fontWeight: FontWeight.w600, color: NexoraColors.mutedText),
          ),
          Text(
            value,
            style: TextStyle(fontSize: 18, fontWeight: FontWeight.w800, color: color),
          ),
        ],
      ),
    );
  }
}
