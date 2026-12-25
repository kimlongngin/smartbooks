import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../../core/l10n/app_strings.dart';
import '../../../core/network/api_client.dart';
import '../../../core/storage/secure_storage.dart';
import '../../../core/theme/app_theme.dart';
import '../../../core/widgets/ui.dart';
import '../../auth/presentation/auth_provider.dart';
import '../../finance/data/tax_mode.dart';
import '../../products/data/products_api.dart';
import '../../products/data/scan_api.dart';
import '../../products/presentation/product_widgets.dart';
import '../../products/presentation/scan_flows.dart';
import '../../scan/code_scanner.dart';
import '../data/cart.dart';
import 'invoice_pos_dialog.dart';

/// POS Sale Register — redesigned for both Tablet (split register + product grid)
/// and Smartphone (compact customer/warehouse bar + product grid + Hold / Reset / Pay Now bar)
/// with Invoice POS thermal receipt modal.
class PosScreen extends ConsumerStatefulWidget {
  const PosScreen({super.key});

  @override
  ConsumerState<PosScreen> createState() => _PosScreenState();
}

class _PosWarehouse {
  final String id;
  final String code;
  final String name;
  final bool isDefault;
  const _PosWarehouse({required this.id, required this.code, required this.name, required this.isDefault});
}

class _HeldSale {
  final String label;
  final DateTime heldAt;
  final Cart cart;
  const _HeldSale({required this.label, required this.heldAt, required this.cart});
}

class _PosScreenState extends ConsumerState<PosScreen> {
  final _catalogKey = GlobalKey<ProductCatalogViewState>();
  final _taxCtrl = TextEditingController(text: '10');
  final _discountCtrl = TextEditingController(text: '0');
  final _shippingCtrl = TextEditingController(text: '0');

  Cart _cart = Cart();
  final List<_HeldSale> _heldSales = [];
  int _queueCounter = 1;
  bool _submitting = false;
  List<_PosWarehouse> _warehouses = const [];
  String? _warehouseId;

  AppStrings get s => AppStrings.of(ref);

  @override
  void initState() {
    super.initState();
    _loadWarehouses();
    ref.listenManual<AsyncValue<TaxModeInfo>>(taxModeProvider, (_, next) {
      final t = next.valueOrNull;
      if (t == null || !mounted) return;
      final rate = t.noVat ? 0.0 : (t.both ? _cart.taxRatePct : t.defaultVatRate);
      if (rate != _cart.taxRatePct) {
        setState(() {
          _cart = _cart.withTax(rate);
          _taxCtrl.text = rate.toStringAsFixed(0);
        });
      }
    }, fireImmediately: true);
  }

  @override
  void dispose() {
    _taxCtrl.dispose();
    _discountCtrl.dispose();
    _shippingCtrl.dispose();
    super.dispose();
  }

  void _syncControllersFromCart(Cart c) {
    _taxCtrl.text = c.taxRatePct == c.taxRatePct.roundToDouble() ? c.taxRatePct.toStringAsFixed(0) : c.taxRatePct.toStringAsFixed(1);
    _discountCtrl.text = c.discountValue == 0 ? '0' : c.discountValue.toStringAsFixed(2);
    _shippingCtrl.text = c.shipping == 0 ? '0' : c.shipping.toStringAsFixed(2);
  }

  Future<void> _loadWarehouses() async {
    try {
      final res = await ref.read(apiClientProvider).getJson('/mobile/stock/warehouses');
      if (!mounted) return;
      final list = res.list('warehouses').map((w) {
        return _PosWarehouse(
          id: w.str('id'),
          code: w.str('code'),
          name: w.str('name'),
          isDefault: w['isDefault'] == true,
        );
      }).where((w) => w.id.isNotEmpty).toList();
      setState(() => _warehouses = list);
    } catch (_) {
      // Optional: POS still sells from the default warehouse.
    }
  }

  _PosWarehouse? get _selectedWarehouse {
    if (_warehouseId == null) return null;
    for (final w in _warehouses) {
      if (w.id == _warehouseId) return w;
    }
    return null;
  }

  Future<void> _pickWarehouse() async {
    if (_warehouses.isEmpty) return;
    final picked = await showModalBottomSheet<String>(
      context: context,
      showDragHandle: true,
      builder: (ctx) => SafeArea(
        child: ListView(
          shrinkWrap: true,
          padding: const EdgeInsets.only(bottom: 12),
          children: [
            ListTile(
              leading: const Icon(Icons.warehouse_outlined, color: NexoraColors.primaryBlue),
              title: Text(s.t('Sell from warehouse', 'លក់ចេញពីឃ្លាំង'), style: const TextStyle(fontWeight: FontWeight.w800)),
            ),
            const Divider(height: 1),
            ListTile(
              leading: Icon(_warehouseId == null ? Icons.radio_button_checked : Icons.radio_button_off, color: NexoraColors.primaryBlue),
              title: Text(s.t('Default warehouse', 'ឃ្លាំងលំនាំដើម'), style: const TextStyle(fontWeight: FontWeight.w700)),
              onTap: () => Navigator.pop(ctx, ''),
            ),
            for (final w in _warehouses)
              ListTile(
                leading: Icon(_warehouseId == w.id ? Icons.radio_button_checked : Icons.radio_button_off, color: NexoraColors.primaryBlue),
                title: Text(w.name, style: const TextStyle(fontWeight: FontWeight.w700)),
                subtitle: Text('${w.code}${w.isDefault ? ' · ${s.t('Default', 'លំនាំដើម')}' : ''}'),
                onTap: () => Navigator.pop(ctx, w.id),
              ),
          ],
        ),
      ),
    );
    if (picked != null && mounted) {
      setState(() => _warehouseId = picked.isEmpty ? null : picked);
    }
  }

  Future<void> _editCustomer() async {
    final nameCtrl = TextEditingController(text: _cart.customerName);
    final phoneCtrl = TextEditingController(text: _cart.customerPhone);
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(s.t('Customer', 'អតិថិជន'), style: const TextStyle(fontWeight: FontWeight.w800)),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            TextField(
              controller: nameCtrl,
              textCapitalization: TextCapitalization.words,
              decoration: InputDecoration(labelText: s.t('Customer Name', 'ឈ្មោះអតិថិជន'), hintText: 'walk-in-customer'),
            ),
            const SizedBox(height: 10),
            TextField(
              controller: phoneCtrl,
              keyboardType: TextInputType.phone,
              decoration: InputDecoration(labelText: s.t('Phone (optional)', 'លេខទូរស័ព្ទ (ស្រេចចិត្ត)')),
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () {
              nameCtrl.clear();
              phoneCtrl.clear();
              Navigator.pop(ctx, true);
            },
            child: Text(s.t('Walk-in', 'អតិថិជនទូទៅ')),
          ),
          FilledButton(
            style: FilledButton.styleFrom(minimumSize: const Size(88, 42)),
            onPressed: () => Navigator.pop(ctx, true),
            child: Text(s.t('Save', 'រក្សាទុក')),
          ),
        ],
      ),
    );
    if (ok == true && mounted) {
      setState(() => _cart = _cart.withCustomer(name: nameCtrl.text.trim(), phone: phoneCtrl.text.trim()));
    }
    nameCtrl.dispose();
    phoneCtrl.dispose();
  }

  void _explainProblem(String problem, Product p) {
    final msg = switch (problem) {
      'OUT' => s.t('${p.name} is out of stock.', '${p.name} អស់ពីស្តុកហើយ។'),
      'STOCK' => s.t('Only ${p.maxQty} of ${p.name} available.', '${p.name} មានតែ ${p.maxQty} ប៉ុណ្ណោះ។'),
      _ => s.t('One sale can only have one currency. Finish this sale first.', 'ការលក់មួយអាចមានរូបិយប័ណ្ណតែមួយ។ សូមបញ្ចប់ការលក់នេះជាមុនសិន។'),
    };
    showSnack(context, msg, error: true);
  }

  void _add(Product p, {ProductVariant? variant}) {
    final next = _cart.add(p, variant: variant);
    if (next == null) {
      _explainProblem(_cart.addProblem(p)!, p);
      return;
    }
    HapticFeedback.selectionClick();
    setState(() => _cart = next);
  }

  void _removeOne(Product p) {
    if (_cart.qtyOf(p.id) == 0) return;
    HapticFeedback.selectionClick();
    final next = _cart.removeOne(p.id);
    setState(() => _cart = next);
  }

  String? _tryAdd(Product p, ProductVariant? v) {
    final next = _cart.add(p, variant: v);
    if (next == null) {
      final problem = _cart.addProblem(p);
      return switch (problem) {
        'OUT' => s.t('${p.name} is out of stock', '${p.name} អស់ពីស្តុក'),
        'STOCK' => s.t('Only ${p.maxQty} of ${p.name} in stock', '${p.name} មានតែ ${p.maxQty}'),
        _ => s.t('Different currency: finish this sale first', 'រូបិយប័ណ្ណខុសគ្នា៖ សូមបញ្ចប់ការលក់នេះសិន'),
      };
    }
    setState(() => _cart = next);
    return null;
  }

  Future<void> _scanSell() async {
    ScanLookup? needsHelp;
    await scanMany(
      context,
      title: s.t('Scan to sell', 'ស្កេនដើម្បីលក់'),
      onCode: (code) async {
        final r = await lookupCode(ref, code.value, format: code.format, context: 'POS');
        if (!r.found) {
          needsHelp = r;
          return ScanFeedback(s.t('Code ${r.code}: choose or add it', 'កូដ ${r.code}៖ ជ្រើស ឬបន្ថែម'), tone: ScanTone.warn, close: true);
        }
        final problem = _tryAdd(r.product!, r.variant);
        if (problem != null) return ScanFeedback(problem, tone: ScanTone.error);
        return ScanFeedback('+1 ${r.label(s.isKm)} · ${fmtMoney(_cart.total, _cart.currency)} (${_cart.count})');
      },
    );
    final pending = needsHelp;
    if (pending != null && mounted) {
      final p = await resolveLookup(context, ref, pending);
      if (p != null && mounted) _add(p);
      if (p != null) _catalogKey.currentState?.refresh();
    }
  }

  Future<void> _hardwareCode(String code) async {
    try {
      final r = await lookupCode(ref, code, context: 'POS');
      if (!mounted) return;
      if (r.found) {
        final problem = _tryAdd(r.product!, r.variant);
        if (problem != null) {
          showSnack(context, problem, error: true);
        } else {
          HapticFeedback.selectionClick();
          showSnack(context, '+1 ${r.label(s.isKm)}');
        }
        return;
      }
      final p = await resolveLookup(context, ref, r);
      if (p != null && mounted) _add(p);
    } on ApiException catch (e) {
      if (mounted) showSnack(context, e.message, error: true);
    }
  }

  Future<void> _photoSell() async {
    final p = await findByPhoto(context, ref, chooseLabel: s.t('Add to sale', 'បន្ថែមទៅការលក់'));
    if (p != null && mounted) await _tapProduct(p);
  }

  Future<void> _tapProduct(Product p) async {
    final options = p.sellableVariants;
    if (options.isEmpty) return _add(p);
    final picked = await showModalBottomSheet<({ProductVariant? v})>(
      context: context,
      showDragHandle: true,
      isScrollControlled: true,
      builder: (ctx) => SafeArea(
        child: ConstrainedBox(
          constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(ctx).height * 0.7),
          child: ListView(
            shrinkWrap: true,
            padding: const EdgeInsets.only(bottom: 12),
            children: [
              ListTile(
                leading: ProductImage(p.imageUrl, width: 48, height: 48, radius: 8, iconSize: 22),
                title: Text(p.displayName(s.isKm), style: const TextStyle(fontWeight: FontWeight.w800)),
                subtitle: Text(s.t('Choose an option', 'ជ្រើសរើសជម្រើស')),
              ),
              const Divider(height: 1),
              ListTile(
                title: Text(s.t('Standard', 'ធម្មតា')),
                trailing: Text(fmtMoney(p.price, p.currency), style: const TextStyle(fontWeight: FontWeight.w800)),
                onTap: () => Navigator.pop(ctx, (v: null)),
              ),
              for (final v in options)
                ListTile(
                  title: Text(v.label),
                  subtitle: Text(v.code!),
                  trailing: Text(
                    fmtMoney(v.price, p.currency),
                    style: const TextStyle(fontWeight: FontWeight.w800, color: NexoraColors.primaryBlue),
                  ),
                  onTap: () => Navigator.pop(ctx, (v: v)),
                ),
            ],
          ),
        ),
      ),
    );
    if (picked != null && mounted) _add(p, variant: picked.v);
  }

  void _holdCurrentCart() {
    if (_cart.isEmpty) {
      showSnack(context, s.t('Cart is empty', 'កន្ត្រកទទេ'), error: true);
      return;
    }
    final label = _cart.customerName.trim().isNotEmpty
        ? _cart.customerName.trim()
        : '${s.t('Hold', 'ផ្អាក')} #${_heldSales.length + 1}';
    setState(() {
      _heldSales.insert(0, _HeldSale(label: label, heldAt: DateTime.now(), cart: _cart));
      _cart = Cart(taxRatePct: _cart.taxRatePct);
      _syncControllersFromCart(_cart);
    });
    showSnack(context, s.t('Sale put on hold ($label)', 'បានផ្អាកការលក់ ($label)'));
  }

  Future<void> _showHeldSales() async {
    if (_heldSales.isEmpty) {
      showSnack(context, s.t('No held sales', 'មិនមានការលក់ដែលបានផ្អាកទេ'));
      return;
    }
    await showModalBottomSheet<void>(
      context: context,
      showDragHandle: true,
      builder: (ctx) => SafeArea(
        child: ListView(
          shrinkWrap: true,
          padding: const EdgeInsets.only(bottom: 16),
          children: [
            ListTile(
              leading: const Icon(Icons.pan_tool_rounded, color: Color(0xFFF46B92)),
              title: Text(s.t('Held Sales', 'ការលក់ដែលបានផ្អាក'), style: const TextStyle(fontWeight: FontWeight.w800)),
            ),
            const Divider(height: 1),
            for (var i = 0; i < _heldSales.length; i++)
              ListTile(
                title: Text(_heldSales[i].label, style: const TextStyle(fontWeight: FontWeight.w700)),
                subtitle: Text('${_heldSales[i].cart.count} ${s.t('items', 'មុខ')} · ${fmtTime(_heldSales[i].heldAt)}'),
                trailing: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(fmtMoney(_heldSales[i].cart.total, _heldSales[i].cart.currency), style: const TextStyle(fontWeight: FontWeight.w800, color: NexoraColors.success)),
                    IconButton(
                      icon: const Icon(Icons.delete_outline, color: NexoraColors.danger, size: 20),
                      onPressed: () {
                        setState(() => _heldSales.removeAt(i));
                        Navigator.pop(ctx);
                      },
                    ),
                  ],
                ),
                onTap: () {
                  final recalled = _heldSales[i];
                  setState(() {
                    _heldSales.removeAt(i);
                    _cart = recalled.cart;
                    _syncControllersFromCart(_cart);
                  });
                  Navigator.pop(ctx);
                },
              ),
          ],
        ),
      ),
    );
  }

  Future<void> _resetCart() async {
    if (_cart.isEmpty) return;
    final ok = await confirmDialog(
      context,
      title: s.t('Reset the cart?', 'សម្អាតកន្ត្រក?'),
      confirmLabel: s.t('Reset', 'សម្អាត'),
      cancelLabel: s.t('Cancel', 'បោះបង់'),
      danger: true,
    );
    if (ok && mounted) {
      setState(() {
        _cart = Cart(taxRatePct: _cart.taxRatePct);
        _syncControllersFromCart(_cart);
      });
    }
  }

  Future<void> _openCartSheet() async {
    final go = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      useSafeArea: true,
      builder: (ctx) => _CartSheet(
        cart: _cart,
        onChanged: (c) {
          setState(() {
            _cart = c;
            _syncControllersFromCart(c);
          });
        },
      ),
    );
    if (go == true && mounted && !_cart.isEmpty) await _pay();
  }

  Future<void> _pay() async {
    if (_cart.isEmpty) {
      showSnack(context, s.t('Add products first', 'សូមជ្រើសរើសផលិតផលជាមុនសិន'), error: true);
      return;
    }
    final result = await showModalBottomSheet<_Payment>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      useSafeArea: true,
      builder: (ctx) => _PaymentSheet(
        total: _cart.total,
        currency: _cart.currency,
        initialCustomerName: _cart.customerName,
        initialCustomerPhone: _cart.customerPhone,
      ),
    );
    if (result == null || !mounted) return;
    await _checkout(result);
  }

  Future<void> _checkout(_Payment pay) async {
    if (_submitting || _cart.isEmpty) return;
    setState(() => _submitting = true);
    final sold = _cart.withCustomer(
      name: pay.customerName?.trim().isNotEmpty == true ? pay.customerName!.trim() : _cart.customerName,
      phone: pay.customerPhone?.trim().isNotEmpty == true ? pay.customerPhone!.trim() : _cart.customerPhone,
    );
    final payload = sold.checkoutPayload(
      method: pay.method,
      tendered: pay.tendered,
      customerName: pay.customerName,
      customerPhone: pay.customerPhone,
      warehouseId: _warehouseId,
    );
    try {
      final res = await ref.read(apiClientProvider).postJson('/commerce/pos/checkout', data: payload);
      if (!mounted) return;
      final order = res.obj('order');
      final qNo = _queueCounter++;
      setState(() {
        _cart = Cart(taxRatePct: sold.taxRatePct);
        _syncControllersFromCart(_cart);
      });
      _catalogKey.currentState?.refresh();
      await showInvoicePosDialog(
        context,
        ref,
        order: order,
        soldCart: sold,
        change: res.dbl('changeDue'),
        paymentMethod: pay.method,
        tendered: pay.tendered,
        queueNo: qNo,
        docId: res.strOrNull('receiptDocumentId') ?? res.strOrNull('invoiceDocumentId'),
      );
    } on ApiException catch (e) {
      if (!mounted) return;
      if (e.isNetwork) {
        await _offerOffline(payload);
      } else {
        showSnack(context, e.message, error: true);
        if (e.statusCode == 409 || e.statusCode == 404) _catalogKey.currentState?.refresh();
      }
    } catch (e) {
      if (mounted) showSnack(context, e.toString(), error: true);
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  Future<void> _saveOffline(Map<String, dynamic> payload) async {
    if (_cart.isEmpty) return;
    final companyId = ref.read(activeCompanyIdProvider);
    await ref.read(offlineQueueProvider).enqueue(
          type: 'DRAFT_ORDER',
          title: '${s.t('Sale', 'ការលក់')} ${fmtMoney(_cart.total, _cart.currency)} · ${_cart.count} ${s.t('items', 'មុខ')}',
          payload: {...payload, 'companyId': ?companyId},
        );
    if (!mounted) return;
    setState(() {
      _cart = Cart(taxRatePct: _cart.taxRatePct);
      _syncControllersFromCart(_cart);
    });
    showSnack(context, s.t('Saved offline. Send it from More → Offline queue.', 'បានរក្សាទុកក្រៅបណ្តាញ។ ផ្ញើពី បន្ថែម → ជួរក្រៅបណ្តាញ។'));
  }

  Future<void> _offerOffline(Map<String, dynamic> payload) async {
    final save = await confirmDialog(
      context,
      title: s.t('No connection', 'គ្មានការតភ្ជាប់'),
      message: s.t(
        'The sale was not sent. Save it on this phone and send it from More → Offline queue when you are back online?',
        'ការលក់មិនទាន់បានផ្ញើទេ។ រក្សាទុកនៅលើទូរស័ព្ទ ហើយផ្ញើពី បន្ថែម → ជួរក្រៅបណ្តាញ នៅពេលមានអ៊ីនធឺណិតវិញ?',
      ),
      confirmLabel: s.t('Save offline', 'រក្សាទុកក្រៅបណ្តាញ'),
      cancelLabel: s.t('Keep cart', 'ទុកកន្ត្រក'),
    );
    if (save && mounted) await _saveOffline(payload);
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final isTablet = MediaQuery.sizeOf(context).width >= 760;

    return Scaffold(
      appBar: AppBar(
        title: Text(s.t('POS Sale', 'លក់ POS'), style: const TextStyle(fontWeight: FontWeight.w800)),
        actions: [
          IconButton(
            key: const Key('pos-scan'),
            tooltip: s.t('Scan barcode', 'ស្កេនបាកូដ'),
            onPressed: _scanSell,
            icon: const Icon(Icons.qr_code_scanner),
          ),
          IconButton(
            key: const Key('pos-photo'),
            tooltip: s.t('Find by photo (AI)', 'រកតាមរូបថត (AI)'),
            onPressed: _photoSell,
            icon: const Icon(Icons.center_focus_strong_outlined, color: NexoraColors.accentPurple),
          ),
          IconButton(
            tooltip: s.t('Held sales', 'ការលក់ដែលបានផ្អាក'),
            onPressed: _showHeldSales,
            icon: Badge(
              isLabelVisible: _heldSales.isNotEmpty,
              label: Text('${_heldSales.length}'),
              backgroundColor: const Color(0xFFF46B92),
              child: const Icon(Icons.pan_tool_outlined),
            ),
          ),
          const SizedBox(width: 4),
        ],
      ),
      body: HardwareScanListener(
        onCode: _hardwareCode,
        child: Column(
          children: [
            _buildTopSelectorBar(context, s),
            Expanded(
              child: isTablet ? _buildTabletSplit(context, s) : _buildCatalog(),
            ),
          ],
        ),
      ),
      bottomNavigationBar: isTablet ? null : _buildPhoneBottomRegister(context, s),
    );
  }

  /// Customer (`walk-in-customer` + `+`) and Warehouse dropdown pills matching Screenshot 1.
  Widget _buildTopSelectorBar(BuildContext context, AppStrings s) {
    final customerLabel = _cart.customerName.trim().isNotEmpty ? _cart.customerName.trim() : 'walk-in-customer';
    final whLabel = _selectedWarehouse != null ? _selectedWarehouse!.name : s.t('warehouse', 'ឃ្លាំង');

    return Container(
      padding: const EdgeInsets.fromLTRB(12, 6, 12, 8),
      decoration: BoxDecoration(
        color: Theme.of(context).cardColor,
        border: Border(bottom: BorderSide(color: Colors.grey.withValues(alpha: 0.16))),
      ),
      child: Row(
        children: [
          // Customer Pill + Add button
          Expanded(
            child: InkWell(
              onTap: _editCustomer,
              borderRadius: BorderRadius.circular(10),
              child: Container(
                height: 40,
                decoration: BoxDecoration(
                  color: Theme.of(context).scaffoldBackgroundColor,
                  borderRadius: BorderRadius.circular(10),
                  border: Border.all(color: NexoraColors.borderLight),
                ),
                child: Row(
                  children: [
                    const SizedBox(width: 10),
                    const Icon(Icons.person_outline_rounded, size: 18, color: NexoraColors.mutedText),
                    const SizedBox(width: 6),
                    Expanded(
                      child: Text(
                        customerLabel,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600),
                      ),
                    ),
                    Container(
                      width: 36,
                      height: 40,
                      decoration: const BoxDecoration(
                        color: Color(0xFF6366F1),
                        borderRadius: BorderRadius.horizontal(right: Radius.circular(9)),
                      ),
                      child: const Icon(Icons.person_add_alt_1_rounded, color: Colors.white, size: 17),
                    ),
                  ],
                ),
              ),
            ),
          ),
          const SizedBox(width: 8),
          // Warehouse Pill
          Expanded(
            child: InkWell(
              key: const Key('pos-warehouse-picker'),
              onTap: _warehouses.isEmpty ? null : _pickWarehouse,
              borderRadius: BorderRadius.circular(10),
              child: Container(
                height: 40,
                padding: const EdgeInsets.symmetric(horizontal: 10),
                decoration: BoxDecoration(
                  color: Theme.of(context).scaffoldBackgroundColor,
                  borderRadius: BorderRadius.circular(10),
                  border: Border.all(color: NexoraColors.borderLight),
                ),
                child: Row(
                  children: [
                    const Icon(Icons.store_outlined, size: 18, color: NexoraColors.mutedText),
                    const SizedBox(width: 6),
                    Expanded(
                      child: Text(
                        whLabel,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600),
                      ),
                    ),
                    const Icon(Icons.keyboard_arrow_down_rounded, size: 18, color: NexoraColors.mutedText),
                  ],
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildCatalog() {
    return ProductCatalogView(
      key: _catalogKey,
      onTap: _tapProduct,
      onAdd: _tapProduct,
      onRemove: _removeOne,
      onLongPress: (p) => context.push('/products/${p.id}'),
      inCart: _cart.qtyOf,
      bottomPadding: 16,
    );
  }

  /// Tablet Split-Screen: Left POS Register (Cart Table + Tax/Discount/Shipping + Hold/Reset/Pay Now) + Right Product Grid.
  Widget _buildTabletSplit(BuildContext context, AppStrings s) {
    final cur = _cart.currency;
    final taxMode = ref.watch(taxModeProvider).valueOrNull;
    final canEditTax = taxMode == null || taxMode.both;

    return Row(
      children: [
        // Left Register Pane (~380-420px)
        SizedBox(
          width: (MediaQuery.sizeOf(context).width * 0.40).clamp(340, 430),
          child: Container(
            decoration: BoxDecoration(
              color: Theme.of(context).cardColor,
              border: Border(right: BorderSide(color: Colors.grey.withValues(alpha: 0.18))),
            ),
            child: Column(
              children: [
                // Table Header: PRODUCT | QTY | PRICE | SUB TOTAL
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                  decoration: const BoxDecoration(
                    color: Color(0xFFF8FAFC),
                    border: Border(bottom: BorderSide(color: NexoraColors.primaryBlue, width: 1.5)),
                  ),
                  child: Row(
                    children: [
                      Expanded(flex: 4, child: Text(s.t('PRODUCT', 'ផលិតផល'), style: const TextStyle(fontSize: 11, fontWeight: FontWeight.w800, color: Color(0xFF334155)))),
                      Expanded(flex: 3, child: Text(s.t('QTY', 'ចំនួន'), textAlign: TextAlign.center, style: const TextStyle(fontSize: 11, fontWeight: FontWeight.w800, color: Color(0xFF334155)))),
                      Expanded(flex: 2, child: Text(s.t('PRICE', 'តម្លៃ'), textAlign: TextAlign.right, style: const TextStyle(fontSize: 11, fontWeight: FontWeight.w800, color: Color(0xFF334155)))),
                      Expanded(flex: 2, child: Text(s.t('SUB TOTAL', 'សរុប'), textAlign: TextAlign.right, style: const TextStyle(fontSize: 11, fontWeight: FontWeight.w800, color: Color(0xFF334155)))),
                    ],
                  ),
                ),
                // Cart Lines or "No Data Available"
                Expanded(
                  child: _cart.isEmpty
                      ? Center(
                          child: Text(
                            s.t('No Data Available', 'មិនទាន់មានទិន្នន័យ'),
                            style: const TextStyle(color: NexoraColors.mutedText, fontWeight: FontWeight.w600),
                          ),
                        )
                      : ListView.separated(
                          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                          itemCount: _cart.lines.length,
                          separatorBuilder: (_, _) => const Divider(height: 1),
                          itemBuilder: (_, i) {
                            final l = _cart.lines[i];
                            return Padding(
                              padding: const EdgeInsets.symmetric(vertical: 6),
                              child: Row(
                                children: [
                                  Expanded(
                                    flex: 4,
                                    child: Column(
                                      crossAxisAlignment: CrossAxisAlignment.start,
                                      children: [
                                        Text(l.product.displayName(s.isKm), maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 12.5, fontWeight: FontWeight.w700)),
                                        if (l.variant != null)
                                          Text(l.variant!.label, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 10.5, color: NexoraColors.mutedText)),
                                      ],
                                    ),
                                  ),
                                  Expanded(
                                    flex: 3,
                                    child: Row(
                                      mainAxisAlignment: MainAxisAlignment.center,
                                      children: [
                                        InkWell(
                                          onTap: () => setState(() => _cart = _cart.setQty(l.key, l.qty - 1)),
                                          child: Container(
                                            padding: const EdgeInsets.all(3),
                                            decoration: BoxDecoration(color: const Color(0xFFEEF2FF), borderRadius: BorderRadius.circular(6)),
                                            child: Icon(l.qty == 1 ? Icons.delete_outline : Icons.remove, size: 15, color: const Color(0xFF4F46E5)),
                                          ),
                                        ),
                                        Padding(
                                          padding: const EdgeInsets.symmetric(horizontal: 6),
                                          child: Text('${l.qty}', style: const TextStyle(fontSize: 12.5, fontWeight: FontWeight.w800)),
                                        ),
                                        InkWell(
                                          onTap: () => setState(() => _cart = _cart.setQty(l.key, l.qty + 1)),
                                          child: Container(
                                            padding: const EdgeInsets.all(3),
                                            decoration: BoxDecoration(color: const Color(0xFFEEF2FF), borderRadius: BorderRadius.circular(6)),
                                            child: const Icon(Icons.add, size: 15, color: Color(0xFF4F46E5)),
                                          ),
                                        ),
                                      ],
                                    ),
                                  ),
                                  Expanded(
                                    flex: 2,
                                    child: Text(fmtMoney(l.unitPrice, cur), textAlign: TextAlign.right, style: const TextStyle(fontSize: 12, fontFeatures: [FontFeature.tabularFigures()])),
                                  ),
                                  Expanded(
                                    flex: 2,
                                    child: Text(fmtMoney(l.total, cur), textAlign: TextAlign.right, style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w700, fontFeatures: [FontFeature.tabularFigures()])),
                                  ),
                                ],
                              ),
                            );
                          },
                        ),
                ),
                const Divider(height: 1),
                // Bottom Register Controls (Tax, Discount Fixed/%, Shipping, Totals, Hold/Reset/Pay Now)
                Padding(
                  padding: const EdgeInsets.fromLTRB(12, 10, 12, 10),
                  child: Column(
                    children: [
                      Row(
                        crossAxisAlignment: CrossAxisAlignment.end,
                        children: [
                          // Left inputs: Tax, Discount Fixed/%, Shipping
                          Expanded(
                            flex: 6,
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                _CompactRegisterField(
                                  label: s.t('Tax', 'អាករ'),
                                  suffix: '%',
                                  controller: _taxCtrl,
                                  enabled: canEditTax,
                                  onChanged: (v) => setState(() => _cart = _cart.withTax(double.tryParse(v) ?? 0)),
                                ),
                                const SizedBox(height: 6),
                                Row(
                                  children: [
                                    Text(s.t('Discount', 'បញ្ចុះតម្លៃ'), style: const TextStyle(fontSize: 11.5, fontWeight: FontWeight.w700)),
                                    const SizedBox(width: 6),
                                    _RadioDot(
                                      label: s.t('Fixed', 'ថេរ'),
                                      selected: _cart.discountType == 'AMOUNT',
                                      onTap: () => setState(() => _cart = _cart.withDiscount(type: 'AMOUNT')),
                                    ),
                                    const SizedBox(width: 6),
                                    _RadioDot(
                                      label: '%',
                                      selected: _cart.discountType == 'PERCENT',
                                      onTap: () => setState(() => _cart = _cart.withDiscount(type: 'PERCENT')),
                                    ),
                                  ],
                                ),
                                const SizedBox(height: 4),
                                _CompactRegisterField(
                                  label: s.t('Discount', 'បញ្ចុះតម្លៃ'),
                                  suffix: _cart.discountType == 'PERCENT' ? '%' : '\$',
                                  controller: _discountCtrl,
                                  onChanged: (v) => setState(() => _cart = _cart.withDiscount(value: double.tryParse(v) ?? 0)),
                                ),
                                const SizedBox(height: 6),
                                _CompactRegisterField(
                                  label: s.t('Shipping', 'ដឹកជញ្ជូន'),
                                  suffix: '\$',
                                  controller: _shippingCtrl,
                                  onChanged: (v) => setState(() => _cart = _cart.withShipping(double.tryParse(v) ?? 0)),
                                ),
                              ],
                            ),
                          ),
                          const SizedBox(width: 12),
                          // Right summary: Total QTY, Sub Total, Total (green)
                          Expanded(
                            flex: 5,
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.end,
                              children: [
                                Text('${s.t('Total QTY', 'ចំនួនសរុប')} : ${_cart.count}', style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: Color(0xFF475569))),
                                const SizedBox(height: 4),
                                Text('${s.t('Sub Total', 'សរុបរង')} : ${fmtMoney(_cart.subtotal, cur)}', style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: Color(0xFF475569))),
                                if (_cart.discountAmount > 0) ...[
                                  const SizedBox(height: 2),
                                  Text('- ${fmtMoney(_cart.discountAmount, cur)}', style: const TextStyle(fontSize: 11.5, fontWeight: FontWeight.w700, color: NexoraColors.danger)),
                                ],
                                const SizedBox(height: 6),
                                FittedBox(
                                  fit: BoxFit.scaleDown,
                                  child: Text(
                                    '${s.t('Total', 'សរុប')} : ${fmtMoney(_cart.total, cur)}',
                                    style: const TextStyle(fontSize: 16.5, fontWeight: FontWeight.w900, color: Color(0xFF10B981)),
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 10),
                      // 3 Action Buttons: Hold (pink), Reset (red), Pay Now (emerald)
                      Row(
                        children: [
                          Expanded(
                            child: FilledButton.icon(
                              style: FilledButton.styleFrom(
                                backgroundColor: const Color(0xFFF46B92),
                                foregroundColor: Colors.white,
                                minimumSize: const Size(0, 44),
                                padding: const EdgeInsets.symmetric(horizontal: 8),
                                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
                              ),
                              onPressed: _cart.isEmpty ? null : _holdCurrentCart,
                              icon: const Icon(Icons.pan_tool_rounded, size: 16),
                              label: Text(s.t('Hold', 'ផ្អាក'), style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w700)),
                            ),
                          ),
                          const SizedBox(width: 8),
                          Expanded(
                            child: FilledButton.icon(
                              style: FilledButton.styleFrom(
                                backgroundColor: const Color(0xFFEF4444),
                                foregroundColor: Colors.white,
                                minimumSize: const Size(0, 44),
                                padding: const EdgeInsets.symmetric(horizontal: 8),
                                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
                              ),
                              onPressed: _cart.isEmpty ? null : _resetCart,
                              icon: const Icon(Icons.refresh_rounded, size: 17),
                              label: Text(s.t('Reset', 'សម្អាត'), style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w700)),
                            ),
                          ),
                          const SizedBox(width: 8),
                          Expanded(
                            child: FilledButton.icon(
                              key: const Key('pos-charge'),
                              style: FilledButton.styleFrom(
                                backgroundColor: const Color(0xFF10B981),
                                foregroundColor: Colors.white,
                                minimumSize: const Size(0, 44),
                                padding: const EdgeInsets.symmetric(horizontal: 8),
                                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
                              ),
                              onPressed: (_submitting || _cart.isEmpty) ? null : _pay,
                              icon: _submitting
                                  ? const SizedBox(width: 15, height: 15, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                                  : const Icon(Icons.payments_outlined, size: 17),
                              label: Text(s.t('Pay Now', 'គិតលុយ'), style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w700)),
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 8),
                      // Status Strip: Online badge + Offline Save
                      Row(
                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                        children: [
                          Row(
                            children: [
                              Container(width: 8, height: 8, decoration: const BoxDecoration(color: Color(0xFF10B981), shape: BoxShape.circle)),
                              const SizedBox(width: 5),
                              Text(s.t('Online', 'អនឡាញ'), style: const TextStyle(fontSize: 11.5, fontWeight: FontWeight.w700, color: Color(0xFF10B981))),
                            ],
                          ),
                          InkWell(
                            onTap: _cart.isEmpty ? null : () => _saveOffline(_cart.checkoutPayload(warehouseId: _warehouseId)),
                            child: Row(
                              children: [
                                const Icon(Icons.cloud_upload_outlined, size: 15, color: Color(0xFF6366F1)),
                                const SizedBox(width: 4),
                                Text(s.t('Offline Sales', 'រក្សាទុកក្រៅបណ្តាញ'), style: const TextStyle(fontSize: 11.5, fontWeight: FontWeight.w700, color: Color(0xFF6366F1))),
                              ],
                            ),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ),
        // Right Product Catalog Grid
        Expanded(child: _buildCatalog()),
      ],
    );
  }

  /// Smartphone sticky bottom register bar: Cart Summary + Hold (pink) / Reset (red) / Pay Now (emerald).
  Widget _buildPhoneBottomRegister(BuildContext context, AppStrings s) {
    if (_cart.isEmpty) return const SizedBox.shrink();
    final cur = _cart.currency;
    return Container(
      decoration: BoxDecoration(
        color: Theme.of(context).cardColor,
        borderRadius: const BorderRadius.vertical(top: Radius.circular(20)),
        boxShadow: [BoxShadow(color: Colors.black.withValues(alpha: 0.08), blurRadius: 16, offset: const Offset(0, -4))],
      ),
      child: SafeArea(
        top: false,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(14, 10, 14, 10),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              InkWell(
                onTap: _openCartSheet,
                borderRadius: BorderRadius.circular(10),
                child: Padding(
                  padding: const EdgeInsets.symmetric(vertical: 4),
                  child: Row(
                    children: [
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                        decoration: BoxDecoration(color: const Color(0xFFEEF2FF), borderRadius: BorderRadius.circular(8)),
                        child: Text(
                          '${s.t('QTY', 'ចំនួន')}: ${_cart.count}',
                          style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w800, color: Color(0xFF4F46E5)),
                        ),
                      ),
                      const SizedBox(width: 8),
                      Text(s.t('Tap to edit cart & discount', 'ចុចដើម្បីកែកន្ត្រក និងបញ្ចុះតម្លៃ'), style: const TextStyle(fontSize: 11.5, color: NexoraColors.mutedText)),
                      const Spacer(),
                      Text(
                        fmtMoney(_cart.total, cur),
                        style: const TextStyle(fontSize: 19, fontWeight: FontWeight.w900, color: Color(0xFF10B981)),
                      ),
                    ],
                  ),
                ),
              ),
              const SizedBox(height: 8),
              Row(
                children: [
                  Expanded(
                    child: FilledButton(
                      style: FilledButton.styleFrom(
                        backgroundColor: const Color(0xFFF46B92),
                        foregroundColor: Colors.white,
                        minimumSize: const Size(0, 44),
                        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
                      ),
                      onPressed: _holdCurrentCart,
                      child: Text(s.t('Hold', 'ផ្អាក'), style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w700)),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: FilledButton(
                      style: FilledButton.styleFrom(
                        backgroundColor: const Color(0xFFEF4444),
                        foregroundColor: Colors.white,
                        minimumSize: const Size(0, 44),
                        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
                      ),
                      onPressed: _resetCart,
                      child: Text(s.t('Reset', 'សម្អាត'), style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w700)),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    flex: 2,
                    child: FilledButton.icon(
                      key: const Key('pos-charge'),
                      style: FilledButton.styleFrom(
                        backgroundColor: const Color(0xFF10B981),
                        foregroundColor: Colors.white,
                        minimumSize: const Size(0, 44),
                        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
                      ),
                      onPressed: _submitting ? null : _pay,
                      icon: _submitting
                          ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                          : const Icon(Icons.payments_outlined, size: 18),
                      label: Text(s.t('Pay Now', 'គិតលុយ'), style: const TextStyle(fontSize: 13.5, fontWeight: FontWeight.w800)),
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

class _CompactRegisterField extends StatelessWidget {
  final String label;
  final String suffix;
  final TextEditingController controller;
  final ValueChanged<String> onChanged;
  final bool enabled;

  const _CompactRegisterField({
    required this.label,
    required this.suffix,
    required this.controller,
    required this.onChanged,
    this.enabled = true,
  });

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      height: 36,
      child: TextField(
        controller: controller,
        enabled: enabled,
        keyboardType: const TextInputType.numberWithOptions(decimal: true),
        inputFormatters: [FilteringTextInputFormatter.allow(RegExp(r'[0-9.]'))],
        onChanged: onChanged,
        style: const TextStyle(fontSize: 12.5, fontWeight: FontWeight.w700),
        decoration: InputDecoration(
          isDense: true,
          contentPadding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
          hintText: label,
          suffixText: suffix,
          suffixStyle: const TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: NexoraColors.mutedText),
        ),
      ),
    );
  }
}

class _RadioDot extends StatelessWidget {
  final String label;
  final bool selected;
  final VoidCallback onTap;
  const _RadioDot({required this.label, required this.selected, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(8),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(
            selected ? Icons.radio_button_checked : Icons.radio_button_off,
            size: 15,
            color: selected ? const Color(0xFF6366F1) : NexoraColors.mutedText,
          ),
          const SizedBox(width: 3),
          Text(label, style: TextStyle(fontSize: 11.5, fontWeight: selected ? FontWeight.w700 : FontWeight.w500)),
        ],
      ),
    );
  }
}

// ───────────────────────── Smartphone Cart Review Sheet ─────────────────────────

class _CartSheet extends ConsumerStatefulWidget {
  final Cart cart;
  final ValueChanged<Cart> onChanged;
  const _CartSheet({required this.cart, required this.onChanged});

  @override
  ConsumerState<_CartSheet> createState() => _CartSheetState();
}

class _CartSheetState extends ConsumerState<_CartSheet> {
  late Cart _cart = widget.cart;
  late final _discountCtrl = TextEditingController(text: widget.cart.discountValue == 0 ? '' : widget.cart.discountValue.toStringAsFixed(2));
  late final _shippingCtrl = TextEditingController(text: widget.cart.shipping == 0 ? '' : widget.cart.shipping.toStringAsFixed(2));

  @override
  void dispose() {
    _discountCtrl.dispose();
    _shippingCtrl.dispose();
    super.dispose();
  }

  void _set(Cart c) {
    setState(() => _cart = c);
    widget.onChanged(c);
    if (c.isEmpty) Navigator.pop(context, false);
  }

  void _removeLine(CartLine l, int index) {
    final s = AppStrings.of(ref);
    final onChanged = widget.onChanged;
    final messenger = ScaffoldMessenger.maybeOf(context);
    _set(_cart.removeLine(l.key));
    messenger?.hideCurrentSnackBar();
    messenger?.showSnackBar(
      SnackBar(
        behavior: SnackBarBehavior.floating,
        content: Text(s.t('${l.product.displayName(s.isKm)} × ${l.qty} removed', 'បានដក ${l.product.displayName(s.isKm)} × ${l.qty}')),
        action: SnackBarAction(
          label: s.t('Undo', 'មិនធ្វើវិញ'),
          onPressed: () {
            final back = _cart.restore(l, index);
            if (mounted) setState(() => _cart = back);
            onChanged(back);
          },
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final cur = _cart.currency;
    return ConstrainedBox(
      constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * 0.88),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16),
            child: Row(
              children: [
                Expanded(child: Text(s.cart, style: const TextStyle(fontSize: 19, fontWeight: FontWeight.w800))),
                TextButton.icon(
                  onPressed: () => _set(Cart(taxRatePct: _cart.taxRatePct)),
                  icon: const Icon(Icons.delete_outline, size: 18),
                  label: Text(s.t('Reset', 'សម្អាត')),
                ),
                IconButton(tooltip: s.t('Close', 'បិទ'), onPressed: () => Navigator.pop(context, false), icon: const Icon(Icons.close_rounded)),
              ],
            ),
          ),
          Flexible(
            child: ListView.separated(
              shrinkWrap: true,
              padding: const EdgeInsets.symmetric(horizontal: 16),
              itemCount: _cart.lines.length,
              separatorBuilder: (_, _) => const Divider(height: 1),
              itemBuilder: (context, i) {
                final l = _cart.lines[i];
                return Padding(
                  padding: const EdgeInsets.symmetric(vertical: 8),
                  child: Row(
                    children: [
                      ProductImage(l.product.imageUrl, width: 48, height: 48, radius: 10, iconSize: 20),
                      const SizedBox(width: 10),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(l.product.displayName(s.isKm), maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w700)),
                            if (l.variant != null) Text(l.variant!.label, style: const TextStyle(fontSize: 12, color: NexoraColors.mutedText)),
                            Text('${fmtMoney(l.unitPrice, cur)} × ${l.qty} = ${fmtMoney(l.total, cur)}', style: const TextStyle(fontSize: 12.5)),
                          ],
                        ),
                      ),
                      _QtyStepper(
                        qty: l.qty,
                        canAdd: l.product.maxQty == null || _cart.qtyOf(l.product.id) < l.product.maxQty!,
                        onChanged: (q) => q <= 0 ? _removeLine(l, i) : _set(_cart.setQty(l.key, q)),
                      ),
                    ],
                  ),
                );
              },
            ),
          ),
          const Divider(height: 1),
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 10, 16, 0),
            child: Column(
              children: [
                // VAT selector
                Row(
                  children: [
                    Expanded(child: Text(s.t('VAT / Tax', 'អាករ'), style: const TextStyle(fontWeight: FontWeight.w600))),
                    Builder(builder: (_) {
                      final t = ref.watch(taxModeProvider).valueOrNull;
                      if (t != null && t.noVat) {
                        return Chip(key: const Key('pos-no-vat'), avatar: const Icon(Icons.block, size: 16), label: Text(s.t('No VAT', 'គ្មានអតប')), visualDensity: VisualDensity.compact);
                      }
                      if (t != null && !t.both) {
                        return Chip(label: Text('${t.defaultVatRate.toStringAsFixed(0)}%'), visualDensity: VisualDensity.compact);
                      }
                      final vatRate = t?.defaultVatRate ?? 10;
                      return SegmentedButton<double>(
                        key: const Key('pos-vat-choice'),
                        showSelectedIcon: false,
                        style: const ButtonStyle(visualDensity: VisualDensity.compact),
                        segments: [
                          ButtonSegment(value: vatRate, label: Text(s.t('With VAT', 'មានអតប'))),
                          ButtonSegment(value: 0, label: Text(s.t('No VAT', 'គ្មានអតប'))),
                        ],
                        selected: {_cart.taxRatePct > 0 ? vatRate : 0},
                        onSelectionChanged: (v) => _set(_cart.withTax(v.first)),
                      );
                    }),
                  ],
                ),
                const SizedBox(height: 8),
                // Discount (Fixed / %) + Shipping inputs
                Row(
                  children: [
                    Expanded(
                      child: Row(
                        children: [
                          _RadioDot(label: s.t('Fixed', 'ថេរ'), selected: _cart.discountType == 'AMOUNT', onTap: () => _set(_cart.withDiscount(type: 'AMOUNT'))),
                          const SizedBox(width: 8),
                          _RadioDot(label: '%', selected: _cart.discountType == 'PERCENT', onTap: () => _set(_cart.withDiscount(type: 'PERCENT'))),
                        ],
                      ),
                    ),
                    SizedBox(
                      width: 110,
                      child: _CompactRegisterField(
                        label: s.t('Discount', 'បញ្ចុះតម្លៃ'),
                        suffix: _cart.discountType == 'PERCENT' ? '%' : '\$',
                        controller: _discountCtrl,
                        onChanged: (v) => _set(_cart.withDiscount(value: double.tryParse(v) ?? 0)),
                      ),
                    ),
                    const SizedBox(width: 8),
                    SizedBox(
                      width: 100,
                      child: _CompactRegisterField(
                        label: s.t('Shipping', 'ដឹកជញ្ជូន'),
                        suffix: '\$',
                        controller: _shippingCtrl,
                        onChanged: (v) => _set(_cart.withShipping(double.tryParse(v) ?? 0)),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 8),
                InfoRow(s.t('Subtotal', 'សរុបរង'), fmtMoney(_cart.subtotal, cur)),
                if (_cart.discountAmount > 0) InfoRow(s.t('Discount', 'បញ្ចុះតម្លៃ'), '-${fmtMoney(_cart.discountAmount, cur)}', valueColor: NexoraColors.danger),
                if (_cart.tax > 0) InfoRow(s.t('VAT', 'អាករ'), fmtMoney(_cart.tax, cur)),
                if (_cart.shipping > 0) InfoRow(s.t('Shipping', 'ដឹកជញ្ជូន'), fmtMoney(_cart.shipping, cur)),
                InfoRow(s.t('Total', 'សរុប'), fmtMoney(_cart.total, cur), bold: true, valueColor: const Color(0xFF10B981)),
              ],
            ),
          ),
          SafeArea(
            top: false,
            child: Padding(
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 12),
              child: SizedBox(
                width: double.infinity,
                child: FilledButton.icon(
                  style: FilledButton.styleFrom(
                    backgroundColor: const Color(0xFF10B981),
                    minimumSize: const Size.fromHeight(50),
                  ),
                  onPressed: () => Navigator.pop(context, true),
                  icon: const Icon(Icons.payments_outlined),
                  label: Text('${s.t('Pay Now', 'គិតលុយ')} ${fmtMoney(_cart.total, cur)}'),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _QtyStepper extends StatelessWidget {
  final int qty;
  final bool canAdd;
  final ValueChanged<int> onChanged;
  const _QtyStepper({required this.qty, required this.canAdd, required this.onChanged});

  @override
  Widget build(BuildContext context) => Container(
        decoration: BoxDecoration(color: NexoraColors.primaryBlue.withValues(alpha: 0.1), borderRadius: BorderRadius.circular(12)),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            IconButton(
              visualDensity: VisualDensity.compact,
              onPressed: () => onChanged(qty - 1),
              icon: Icon(qty == 1 ? Icons.delete_outline : Icons.remove_rounded, size: 18),
            ),
            SizedBox(
              width: 24,
              child: Text('$qty', textAlign: TextAlign.center, style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 15)),
            ),
            IconButton(
              visualDensity: VisualDensity.compact,
              onPressed: canAdd ? () => onChanged(qty + 1) : null,
              icon: const Icon(Icons.add_rounded, size: 18, color: NexoraColors.primaryBlue),
            ),
          ],
        ),
      );
}

// ───────────────────────── Payment Sheet ─────────────────────────

class _Payment {
  final String? method;
  final double? tendered;
  final String? customerName;
  final String? customerPhone;
  const _Payment({this.method, this.tendered, this.customerName, this.customerPhone});
}

class _PaymentSheet extends ConsumerStatefulWidget {
  final double total;
  final String currency;
  final String initialCustomerName;
  final String initialCustomerPhone;
  const _PaymentSheet({
    required this.total,
    required this.currency,
    this.initialCustomerName = '',
    this.initialCustomerPhone = '',
  });

  @override
  ConsumerState<_PaymentSheet> createState() => _PaymentSheetState();
}

class _PaymentSheetState extends ConsumerState<_PaymentSheet> {
  String _method = 'CASH';
  late final _received = TextEditingController(text: _plain(widget.total));
  late final _name = TextEditingController(text: widget.initialCustomerName);
  late final _phone = TextEditingController(text: widget.initialCustomerPhone);
  bool _later = false;

  String _plain(double v) => widget.currency == 'KHR' ? v.round().toString() : v.toStringAsFixed(2);

  @override
  void dispose() {
    _received.dispose();
    _name.dispose();
    _phone.dispose();
    super.dispose();
  }

  double get _receivedValue => double.tryParse(_received.text.replaceAll(',', '').trim()) ?? 0;

  List<double> get _quick {
    final t = widget.total;
    final steps = widget.currency == 'KHR' ? [1000.0, 5000, 10000, 50000] : [1.0, 5, 10, 20, 50, 100];
    final out = <double>{t};
    for (final st in steps) {
      final up = (t / st).ceil() * st;
      if (up > t) out.add(up.toDouble());
      if (out.length >= 4) break;
    }
    return out.toList();
  }

  String? get _problem {
    if (_later) return null;
    final r = _receivedValue;
    if (r <= 0) return AppStrings.of(ref).t('Enter the amount received', 'បញ្ចូលចំនួនទឹកប្រាក់ដែលទទួល');
    if (_method != 'CASH' && r + 0.004 < widget.total) {
      return AppStrings.of(ref).t('Card, KHQR and bank payments are for the full amount', 'ការបង់តាមកាត KHQR និងធនាគារ ត្រូវបង់ពេញចំនួន');
    }
    return null;
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final cur = widget.currency;
    final r = _receivedValue;
    final change = _method == 'CASH' && r > widget.total ? r - widget.total : 0.0;
    final short = !_later && r > 0 && r + 0.004 < widget.total;
    final methods = {
      'CASH': (s.t('Cash', 'សាច់ប្រាក់'), Icons.payments_outlined),
      'KHQR': ('KHQR', Icons.qr_code_2),
      'BANK_TRANSFER': (s.t('Bank', 'ធនាគារ'), Icons.account_balance_outlined),
      'CARD': (s.t('Card', 'កាត'), Icons.credit_card),
    };

    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
      child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Expanded(child: Text(s.t('Take payment', 'ទទួលការបង់ប្រាក់'), style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w800))),
                IconButton(tooltip: s.t('Close', 'បិទ'), onPressed: () => Navigator.pop(context), icon: const Icon(Icons.close_rounded)),
              ],
            ),
            const SizedBox(height: 4),
            FittedBox(
              fit: BoxFit.scaleDown,
              alignment: Alignment.centerLeft,
              child: Text(
                '${s.t('Total', 'សរុប')} ${fmtMoney(widget.total, cur)}',
                style: const TextStyle(fontSize: 26, fontWeight: FontWeight.w800, color: Color(0xFF10B981)),
              ),
            ),
            const SizedBox(height: 12),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                for (final e in methods.entries)
                  ChoiceChip(
                    avatar: Icon(e.value.$2, size: 18),
                    label: Text(e.value.$1),
                    selected: !_later && _method == e.key,
                    onSelected: (_) => setState(() {
                      _later = false;
                      _method = e.key;
                      if (e.key != 'CASH') _received.text = _plain(widget.total);
                    }),
                  ),
                ChoiceChip(
                  avatar: const Icon(Icons.schedule, size: 18),
                  label: Text(s.t('Pay later', 'បង់ពេលក្រោយ')),
                  selected: _later,
                  onSelected: (_) => setState(() => _later = true),
                ),
              ],
            ),
            const SizedBox(height: 14),
            if (!_later) ...[
              TextField(
                key: const Key('pos-received'),
                controller: _received,
                keyboardType: const TextInputType.numberWithOptions(decimal: true),
                inputFormatters: [FilteringTextInputFormatter.allow(RegExp(r'[0-9.,]'))],
                onChanged: (_) => setState(() {}),
                decoration: InputDecoration(
                  labelText: _method == 'CASH' ? s.t('Cash received', 'សាច់ប្រាក់ដែលទទួល') : s.t('Amount paid', 'ចំនួនបានបង់'),
                  prefixText: cur == 'KHR' ? '៛ ' : '\$ ',
                ),
              ),
              if (_method == 'CASH') ...[
                const SizedBox(height: 8),
                Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  children: [
                    for (final q in _quick)
                      ActionChip(
                        label: Text(q == widget.total ? s.t('Exact', 'គ្រប់ចំនួន') : fmtMoney(q, cur)),
                        onPressed: () => setState(() => _received.text = _plain(q)),
                      ),
                  ],
                ),
              ],
              const SizedBox(height: 10),
              if (change > 0) _Note(color: NexoraColors.success, icon: Icons.change_circle_outlined, text: '${s.t('Change', 'លុយអាប់')}: ${fmtMoney(change, cur)}'),
              if (short && _method == 'CASH')
                _Note(
                  color: NexoraColors.warning,
                  icon: Icons.info_outline,
                  text: s.t(
                    'Part payment: ${fmtMoney(widget.total - r, cur)} stays owed on the order.',
                    'បង់មួយផ្នែក៖ ${fmtMoney(widget.total - r, cur)} នៅជំពាក់លើការបញ្ជាទិញ។',
                  ),
                ),
            ] else
              _Note(
                color: NexoraColors.warning,
                icon: Icons.schedule,
                text: s.t(
                  'The order is saved unpaid. Collect it later from Orders.',
                  'ការបញ្ជាទិញត្រូវបានរក្សាទុកមិនទាន់បង់។ ប្រមូលពេលក្រោយពី ការបញ្ជាទិញ។',
                ),
              ),
            const SizedBox(height: 8),
            ExpansionTile(
              tilePadding: EdgeInsets.zero,
              title: Text(s.t('Customer (optional)', 'អតិថិជន (ស្រេចចិត្ត)'), style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600)),
              children: [
                TextField(controller: _name, textCapitalization: TextCapitalization.words, decoration: InputDecoration(labelText: s.t('Name', 'ឈ្មោះ'))),
                const SizedBox(height: 8),
                TextField(controller: _phone, keyboardType: TextInputType.phone, decoration: InputDecoration(labelText: s.t('Phone', 'លេខទូរស័ព្ទ'))),
                const SizedBox(height: 8),
              ],
            ),
            if (_problem != null && r > 0)
              Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: Text(_problem!, style: const TextStyle(color: NexoraColors.danger)),
              ),
            FilledButton.icon(
              key: const Key('pos-complete'),
              style: FilledButton.styleFrom(
                backgroundColor: const Color(0xFF10B981),
                minimumSize: const Size.fromHeight(52),
              ),
              onPressed: _problem != null
                  ? null
                  : () => Navigator.pop(
                        context,
                        _Payment(
                          method: _later ? null : _method,
                          tendered: _later ? null : _receivedValue,
                          customerName: _name.text,
                          customerPhone: _phone.text,
                        ),
                      ),
              icon: const Icon(Icons.check),
              label: Text(_later ? s.t('Save order', 'រក្សាទុកការបញ្ជាទិញ') : s.t('Complete sale', 'បញ្ចប់ការលក់')),
            ),
          ],
        ),
      ),
    );
  }
}

class _Note extends StatelessWidget {
  final Color color;
  final IconData icon;
  final String text;
  const _Note({required this.color, required this.icon, required this.text});

  @override
  Widget build(BuildContext context) => Container(
        margin: const EdgeInsets.only(bottom: 6),
        padding: const EdgeInsets.all(10),
        decoration: BoxDecoration(color: color.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(10)),
        child: Row(
          children: [
            Icon(icon, color: color, size: 20),
            const SizedBox(width: 8),
            Expanded(child: Text(text, style: TextStyle(color: color, fontWeight: FontWeight.w700))),
          ],
        ),
      );
}
