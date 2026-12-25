import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../../core/l10n/app_strings.dart';
import '../../../core/network/api_client.dart';
import '../../../core/theme/app_theme.dart';
import '../../../core/widgets/ui.dart';
import '../../auth/presentation/auth_provider.dart';

/// AutoBooks Vendor Center (Phone + Tablet): mirrors QuickBooks Vendors workflow
/// — Vendor Center, Bill Tracker, Enter Bills, Pay Bills, Purchase Requests,
/// Purchase Orders, Goods Receipts (GRN), Vendor Bills & Item List.
class ProcurementScreen extends ConsumerStatefulWidget {
  const ProcurementScreen({super.key});

  @override
  ConsumerState<ProcurementScreen> createState() => _ProcurementScreenState();
}

class _ProcurementScreenState extends ConsumerState<ProcurementScreen> with SingleTickerProviderStateMixin {
  late final TabController _tabs = TabController(length: 5, vsync: this);
  final _searchCtl = TextEditingController();
  bool _loading = true;
  String? _error;
  List<Map<String, dynamic>> _vendors = const [];
  List<Map<String, dynamic>> _requests = const [];
  List<Map<String, dynamic>> _pos = const [];
  List<Map<String, dynamic>> _receipts = const [];
  List<Map<String, dynamic>> _bills = const [];

  AppStrings get s => AppStrings.of(ref);

  @override
  void initState() {
    super.initState();
    _tabs.addListener(() {
      if (mounted) setState(() {});
    });
    _load();
  }

  @override
  void dispose() {
    _tabs.dispose();
    _searchCtl.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final api = ref.read(apiClientProvider);
      final results = await Future.wait([
        api.getJson('/procurement/vendors'),
        api.getJson('/procurement/requests'),
        api.getJson('/procurement/purchase-orders'),
        api.getJson('/procurement/receipts').catchError((_) => <String, dynamic>{}),
        api.getJson('/procurement/bills'),
      ]);
      if (!mounted) return;
      setState(() {
        _vendors = results[0].list('items');
        _requests = results[1].list('items');
        _pos = results[2].list('items');
        _receipts = results[3].list('items');
        _bills = results[4].list('items');
        _loading = false;
      });
    } on ApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _error = e.message;
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = e.toString();
        _loading = false;
      });
    }
  }

  bool _matchesQuery(List<String?> fields) {
    final q = _searchCtl.text.trim().toLowerCase();
    if (q.isEmpty) return true;
    return fields.any((f) => f != null && f.toLowerCase().contains(q));
  }

  Future<void> _addVendor() async {
    final nameCtl = TextEditingController();
    final contactCtl = TextEditingController();
    final phoneCtl = TextEditingController();
    final bankCtl = TextEditingController();
    final ok = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      useSafeArea: true,
      builder: (ctx) => Padding(
        padding: EdgeInsets.fromLTRB(16, 4, 16, MediaQuery.of(ctx).viewInsets.bottom + 16),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(s.t('New Vendor', 'អ្នកផ្គត់ផ្គង់ថ្មី'), style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w800)),
            const SizedBox(height: 12),
            TextField(controller: nameCtl, decoration: InputDecoration(labelText: s.t('Vendor / Company name *', 'ឈ្មោះអ្នកផ្គត់ផ្គង់ *'), isDense: true)),
            const SizedBox(height: 10),
            Row(
              children: [
                Expanded(child: TextField(controller: contactCtl, decoration: InputDecoration(labelText: s.t('Contact', 'អ្នកទំនាក់ទំនង'), isDense: true))),
                const SizedBox(width: 10),
                Expanded(child: TextField(controller: phoneCtl, keyboardType: TextInputType.phone, decoration: InputDecoration(labelText: s.t('Phone', 'ទូរស័ព្ទ'), isDense: true))),
              ],
            ),
            const SizedBox(height: 10),
            TextField(controller: bankCtl, decoration: InputDecoration(labelText: s.t('Bank / Payment info (optional)', 'ធនាគារ / ការទូទាត់ (ស្រេចចិត្ត)'), isDense: true)),
            const SizedBox(height: 14),
            SizedBox(
              width: double.infinity,
              child: FilledButton(
                onPressed: () => Navigator.pop(ctx, true),
                child: Text(s.t('Save Vendor', 'រក្សាទុកអ្នកផ្គត់ផ្គង់')),
              ),
            ),
          ],
        ),
      ),
    );
    final name = nameCtl.text.trim();
    final contact = contactCtl.text.trim();
    final phone = phoneCtl.text.trim();
    final bank = bankCtl.text.trim();
    nameCtl.dispose();
    contactCtl.dispose();
    phoneCtl.dispose();
    bankCtl.dispose();
    if (ok != true || name.isEmpty || !mounted) return;
    try {
      await ref.read(apiClientProvider).postJson('/procurement/vendors', data: {
        'companyName': name,
        if (contact.isNotEmpty) 'contactPerson': contact,
        if (phone.isNotEmpty) 'phone': phone,
        if (bank.isNotEmpty) 'bankName': bank,
      });
      if (!mounted) return;
      showSnack(context, s.t('Vendor added', 'បានបន្ថែមអ្នកផ្គត់ផ្គង់'));
      await _load();
    } on ApiException catch (e) {
      if (mounted) showSnack(context, e.message, error: true);
    }
  }

  Future<void> _enterBill({String? vendorId, String? vendorName}) async {
    final supplierCtl = TextEditingController(text: vendorName ?? '');
    final refCtl = TextEditingController();
    final descCtl = TextEditingController();
    final amountCtl = TextEditingController();
    final ok = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      useSafeArea: true,
      builder: (ctx) => Padding(
        padding: EdgeInsets.fromLTRB(16, 4, 16, MediaQuery.of(ctx).viewInsets.bottom + 16),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(s.t('Enter Vendor Bill', 'បញ្ចូលវិក្កយបត្រទិញ'), style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w800)),
            const SizedBox(height: 12),
            TextField(
              controller: supplierCtl,
              decoration: InputDecoration(labelText: s.t('Vendor / Supplier name *', 'ឈ្មោះអ្នកផ្គត់ផ្គង់ *'), isDense: true),
            ),
            const SizedBox(height: 10),
            TextField(
              controller: refCtl,
              decoration: InputDecoration(labelText: s.t('Invoice / Bill Ref (optional)', 'លេខវិក្កយបត្រ (ស្រេចចិត្ត)'), isDense: true),
            ),
            const SizedBox(height: 10),
            Row(
              children: [
                Expanded(
                  flex: 2,
                  child: TextField(
                    controller: descCtl,
                    decoration: InputDecoration(labelText: s.t('Description *', 'បរិយាយ *'), isDense: true),
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: TextField(
                    controller: amountCtl,
                    keyboardType: const TextInputType.numberWithOptions(decimal: true),
                    decoration: InputDecoration(labelText: s.t('Amount \$ *', 'ចំនួនទឹកប្រាក់ \$ *'), isDense: true),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 14),
            SizedBox(
              width: double.infinity,
              child: FilledButton(
                onPressed: () => Navigator.pop(ctx, true),
                child: Text(s.t('Save Bill', 'រក្សាទុកវិក្កយបត្រ')),
              ),
            ),
          ],
        ),
      ),
    );
    final supplier = supplierCtl.text.trim();
    final invRef = refCtl.text.trim();
    final desc = descCtl.text.trim();
    final amount = double.tryParse(amountCtl.text.trim()) ?? 0;
    supplierCtl.dispose();
    refCtl.dispose();
    descCtl.dispose();
    amountCtl.dispose();
    if (ok != true || supplier.isEmpty || desc.isEmpty || amount <= 0 || !mounted) return;
    try {
      await ref.read(apiClientProvider).postJson('/procurement/enter-bill', data: {
        if (vendorId != null && vendorId.isNotEmpty) 'vendorId': vendorId,
        'supplierName': supplier,
        if (invRef.isNotEmpty) 'vendorInvoiceRef': invRef,
        'expenses': [
          {'description': desc, 'amount': amount},
        ],
      });
      if (!mounted) return;
      showSnack(context, s.t('Vendor bill saved', 'បានរក្សាទុកវិក្កយបត្រទិញ'));
      await _load();
      _tabs.animateTo(4);
    } on ApiException catch (e) {
      if (mounted) showSnack(context, e.message, error: true);
    }
  }

  Future<void> _newPurchaseRequest() async {
    final descCtl = TextEditingController();
    final qtyCtl = TextEditingController(text: '1');
    final priceCtl = TextEditingController();
    final vendorCtl = TextEditingController();
    final ok = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      useSafeArea: true,
      builder: (ctx) => Padding(
        padding: EdgeInsets.fromLTRB(16, 4, 16, MediaQuery.of(ctx).viewInsets.bottom + 16),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(s.t('New Purchase Request', 'សំណើទិញថ្មី'), style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w800)),
            const SizedBox(height: 12),
            TextField(controller: vendorCtl, decoration: InputDecoration(labelText: s.t('Preferred vendor (optional)', 'អ្នកផ្គត់ផ្គង់ (ស្រេចចិត្ត)'), isDense: true)),
            const SizedBox(height: 10),
            TextField(controller: descCtl, decoration: InputDecoration(labelText: s.t('Item / Service *', 'ទំនិញ / សេវា *'), isDense: true)),
            const SizedBox(height: 10),
            Row(
              children: [
                Expanded(child: TextField(controller: qtyCtl, keyboardType: TextInputType.number, decoration: InputDecoration(labelText: s.t('Qty', 'ចំនួន'), isDense: true))),
                const SizedBox(width: 10),
                Expanded(child: TextField(controller: priceCtl, keyboardType: const TextInputType.numberWithOptions(decimal: true), decoration: InputDecoration(labelText: s.t('Est. Price \$', 'តម្លៃប៉ាន់ស្មាន \$'), isDense: true))),
              ],
            ),
            const SizedBox(height: 14),
            SizedBox(
              width: double.infinity,
              child: FilledButton(
                onPressed: () => Navigator.pop(ctx, true),
                child: Text(s.t('Submit Request', 'ដាក់សំណើ')),
              ),
            ),
          ],
        ),
      ),
    );
    final desc = descCtl.text.trim();
    final qty = int.tryParse(qtyCtl.text.trim()) ?? 1;
    final price = double.tryParse(priceCtl.text.trim()) ?? 0;
    final vendor = vendorCtl.text.trim();
    descCtl.dispose();
    qtyCtl.dispose();
    priceCtl.dispose();
    vendorCtl.dispose();
    if (ok != true || desc.isEmpty || !mounted) return;
    try {
      await ref.read(apiClientProvider).postJson('/procurement/requests', data: {
        'purchaseType': 'INVENTORY',
        if (vendor.isNotEmpty) 'vendorName': vendor,
        'items': [
          {'description': desc, 'quantity': qty > 0 ? qty : 1, 'estimatedPrice': price},
        ],
      });
      if (!mounted) return;
      showSnack(context, s.t('Purchase request submitted', 'បានដាក់សំណើទិញ'));
      await _load();
    } on ApiException catch (e) {
      if (mounted) showSnack(context, e.message, error: true);
    }
  }

  Future<void> _decidePr(String id, bool approve) async {
    try {
      await ref.read(apiClientProvider).postJson('/procurement/requests/$id/decide', data: {'approve': approve});
      if (!mounted) return;
      showSnack(context, approve ? s.t('Approved', 'បានអនុម័ត') : s.t('Rejected', 'បានបដិសេធ'));
      await _load();
    } on ApiException catch (e) {
      if (mounted) showSnack(context, e.message, error: true);
    }
  }

  Future<void> _openVendorDetail(Map<String, dynamic> v) async {
    final id = v.str('id');
    final metrics = v.obj('metrics');
    final owed = metrics.dbl('outstanding');
    final total = metrics.dbl('totalPurchases');
    final phone = v.strOrNull('phone');
    final email = v.strOrNull('email');
    final contact = v.strOrNull('contactPerson');
    final bank = v.strOrNull('bankName');
    final terms = v.integer('paymentTermsDays');

    final txFuture = id.isEmpty
        ? Future.value(<String, dynamic>{})
        : ref.read(apiClientProvider).getJson('/procurement/vendors/$id/transactions').catchError((_) => <String, dynamic>{});

    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (ctx) => DraggableScrollableSheet(
        expand: false,
        initialChildSize: 0.65,
        maxChildSize: 0.92,
        minChildSize: 0.45,
        builder: (_, scrollCtl) => FutureBuilder<Map<String, dynamic>>(
          future: txFuture,
          builder: (_, snap) {
            final d = snap.data ?? const <String, dynamic>{};
            final txs = d.list('transactions');
            return ListView(
              controller: scrollCtl,
              padding: const EdgeInsets.fromLTRB(20, 4, 20, 28),
              children: [
                Row(
                  children: [
                    CircleAvatar(
                      radius: 24,
                      backgroundColor: const Color(0xFFD97706).withValues(alpha: 0.14),
                      child: const Icon(Icons.storefront_outlined, color: Color(0xFFD97706), size: 24),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(v.str('companyName'), style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
                          Text('${v.str('vendorCode')} · Net $terms', style: const TextStyle(fontSize: 12.5, color: NexoraColors.mutedText)),
                        ],
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 14),
                Row(
                  children: [
                    Expanded(child: _kpiBox(s.t('Total Purchases', 'ការទិញសរុប'), fmtMoney(total, 'USD'), NexoraColors.primaryBlue)),
                    const SizedBox(width: 8),
                    Expanded(child: _kpiBox(s.t('Balance Owed', 'នៅជំពាក់'), fmtMoney(owed, 'USD'), owed > 0.009 ? NexoraColors.warning : NexoraColors.success)),
                  ],
                ),
                const SizedBox(height: 14),
                Card(
                  margin: EdgeInsets.zero,
                  child: Padding(
                    padding: const EdgeInsets.all(14),
                    child: Column(
                      children: [
                        if (contact != null && contact.isNotEmpty) _infoRow(Icons.person_outline, s.t('Contact', 'អ្នកទំនាក់ទំនង'), contact),
                        if (phone != null && phone.isNotEmpty) _infoRow(Icons.phone_outlined, s.t('Phone', 'ទូរស័ព្ទ'), phone),
                        if (email != null && email.isNotEmpty) _infoRow(Icons.email_outlined, s.t('Email', 'អ៊ីមែល'), email),
                        if (bank != null && bank.isNotEmpty) _infoRow(Icons.account_balance_outlined, s.t('Bank', 'ធនាគារ'), bank),
                        if ((contact == null || contact.isEmpty) && (phone == null || phone.isEmpty) && (email == null || email.isEmpty) && (bank == null || bank.isEmpty))
                          Text(s.t('No contact details recorded', 'មិនទាន់មានព័ត៌មានទំនាក់ទំនងទេ'), style: const TextStyle(color: NexoraColors.mutedText)),
                      ],
                    ),
                  ),
                ),
                const SizedBox(height: 12),
                Row(
                  children: [
                    Expanded(
                      child: FilledButton.icon(
                        onPressed: () {
                          Navigator.pop(ctx);
                          _enterBill(vendorId: id, vendorName: v.str('companyName'));
                        },
                        icon: const Icon(Icons.receipt_long_outlined, size: 18),
                        label: Text(s.t('Enter Bill', 'បញ្ចូលវិក្កយបត្រ')),
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: OutlinedButton.icon(
                        onPressed: () {
                          Navigator.pop(ctx);
                          context.push('/money/bills?view=UNPAID');
                        },
                        icon: const Icon(Icons.payments_outlined, size: 18),
                        label: Text(s.t('Pay Bills', 'បង់វិក្កយបត្រ')),
                      ),
                    ),
                  ],
                ),
                if (snap.connectionState == ConnectionState.waiting) ...[
                  const SizedBox(height: 20),
                  const Center(child: CircularProgressIndicator()),
                ] else if (txs.isNotEmpty) ...[
                  const SizedBox(height: 18),
                  Text(s.t('Transactions', 'ប្រតិបត្តិការ'), style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 14)),
                  const SizedBox(height: 8),
                  for (final tx in txs.take(15))
                    Card(
                      margin: const EdgeInsets.only(bottom: 8),
                      child: ListTile(
                        dense: true,
                        leading: const Icon(Icons.receipt_outlined, size: 18, color: Color(0xFFD97706)),
                        title: Text('${tx.str('type')} · ${tx.str('ref')}', style: const TextStyle(fontWeight: FontWeight.w700), maxLines: 1, overflow: TextOverflow.ellipsis),
                        subtitle: Text('${tx.str('status')} · ${fmtDate(tx.date('date'))}'),
                        trailing: Text(fmtMoney(tx.dbl('amount'), 'USD'), style: const TextStyle(fontWeight: FontWeight.w800)),
                      ),
                    ),
                ],
              ],
            );
          },
        ),
      ),
    );
  }

  Future<void> _openPoDetail(Map<String, dynamic> po) async {
    await showModalBottomSheet<void>(
      context: context,
      showDragHandle: true,
      builder: (ctx) => Padding(
        padding: const EdgeInsets.fromLTRB(20, 4, 20, 28),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text('${po.str('poNumber')} · ${po.str('vendorName')}', style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w800)),
            const SizedBox(height: 12),
            Card(
              margin: EdgeInsets.zero,
              child: Padding(
                padding: const EdgeInsets.all(14),
                child: Column(
                  children: [
                    _infoRow(Icons.flag_outlined, s.t('Status', 'ស្ថានភាព'), po.str('status')),
                    _infoRow(Icons.warehouse_outlined, s.t('Warehouse', 'ឃ្លាំង'), po.strOrNull('warehouseName') ?? 'Main Warehouse'),
                    _infoRow(Icons.attach_money_rounded, s.t('Total', 'សរុប'), fmtMoney(po.dbl('totalAmount'), 'USD')),
                  ],
                ),
              ),
            ),
            const SizedBox(height: 14),
            Row(
              children: [
                Expanded(
                  child: FilledButton.icon(
                    onPressed: () {
                      Navigator.pop(ctx);
                      context.push('/stock/receive');
                    },
                    icon: const Icon(Icons.move_to_inbox_outlined, size: 18),
                    label: Text(s.t('Receive Items', 'ទទួលទំនិញ')),
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: OutlinedButton.icon(
                    onPressed: () {
                      Navigator.pop(ctx);
                      _enterBill(vendorId: po.strOrNull('vendorId'), vendorName: po.str('vendorName'));
                    },
                    icon: const Icon(Icons.receipt_long_outlined, size: 18),
                    label: Text(s.t('Enter Bill', 'បញ្ចូលវិក្កយបត្រ')),
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _openBillDetail(Map<String, dynamic> b) async {
    final bal = b.dbl('balance');
    await showModalBottomSheet<void>(
      context: context,
      showDragHandle: true,
      builder: (ctx) => Padding(
        padding: const EdgeInsets.fromLTRB(20, 4, 20, 28),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text('${b.str('billNumber')} · ${b.str('supplierName')}', style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w800)),
            const SizedBox(height: 12),
            Card(
              margin: EdgeInsets.zero,
              child: Padding(
                padding: const EdgeInsets.all(14),
                child: Column(
                  children: [
                    _infoRow(Icons.flag_outlined, s.t('Status', 'ស្ថានភាព'), b.str('status')),
                    _infoRow(Icons.fact_check_outlined, '3-Way Match', b.str('matchStatus')),
                    _infoRow(Icons.attach_money_rounded, s.t('Total', 'សរុប'), fmtMoney(b.dbl('totalAmount'), 'USD')),
                    _infoRow(Icons.account_balance_wallet_outlined, s.t('Balance Owed', 'នៅជំពាក់'), fmtMoney(bal, 'USD')),
                  ],
                ),
              ),
            ),
            const SizedBox(height: 14),
            SizedBox(
              width: double.infinity,
              child: FilledButton.icon(
                onPressed: () {
                  Navigator.pop(ctx);
                  context.push('/money/bills?view=UNPAID');
                },
                icon: const Icon(Icons.payments_outlined, size: 18),
                label: Text(s.t('Pay Bills', 'បង់វិក្កយបត្រ')),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _kpiBox(String label, String value, Color color) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        decoration: BoxDecoration(
          color: color.withValues(alpha: 0.08),
          borderRadius: BorderRadius.circular(12),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(label, style: const TextStyle(fontSize: 11, color: NexoraColors.mutedText), maxLines: 1, overflow: TextOverflow.ellipsis),
            const SizedBox(height: 4),
            FittedBox(
              fit: BoxFit.scaleDown,
              child: Text(value, style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800, color: color)),
            ),
          ],
        ),
      );

  Widget _infoRow(IconData icon, String label, String value) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 5),
        child: Row(
          children: [
            Icon(icon, size: 17, color: NexoraColors.mutedText),
            const SizedBox(width: 8),
            Text('$label: ', style: const TextStyle(fontSize: 13, color: NexoraColors.mutedText)),
            Expanded(child: Text(value, style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600))),
          ],
        ),
      );

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final perms = ref.watch(authProvider).bootstrap?.permissions;
    final isManager = perms?.isManager == true;
    final isTablet = MediaQuery.sizeOf(context).width >= 700;

    final fabAction = switch (_tabs.index) {
      0 => _addVendor,
      4 => () => _enterBill(),
      _ => _newPurchaseRequest,
    };
    final fabIcon = switch (_tabs.index) {
      0 => Icons.store_outlined,
      4 => Icons.receipt_long_outlined,
      _ => Icons.add_shopping_cart,
    };
    final fabLabel = switch (_tabs.index) {
      0 => s.t('Add Vendor', 'បន្ថែមអ្នកផ្គត់ផ្គង់'),
      4 => s.t('Enter Bill', 'បញ្ចូលវិក្កយបត្រ'),
      _ => s.t('New Request', 'សំណើទិញ'),
    };

    return Scaffold(
      appBar: AppBar(
        title: Text(s.t('Vendor Center', 'មជ្ឈមណ្ឌលអ្នកផ្គត់ផ្គង់'), style: const TextStyle(fontWeight: FontWeight.w800)),
        actions: [
          IconButton(onPressed: _load, icon: const Icon(Icons.refresh_rounded)),
        ],
        bottom: TabBar(
          controller: _tabs,
          isScrollable: true,
          tabAlignment: TabAlignment.start,
          tabs: [
            Tab(text: '${s.t('Vendors', 'អ្នកផ្គត់ផ្គង់')} (${_vendors.length})'),
            Tab(text: '${s.t('Requests', 'សំណើ')} (${_requests.length})'),
            Tab(text: '${s.t('POs', 'បញ្ជាទិញ')} (${_pos.length})'),
            Tab(text: '${s.t('Receipts', 'ទទួលទំនិញ')} (${_receipts.length})'),
            Tab(text: '${s.t('Bills', 'វិក្កយបត្រ')} (${_bills.length})'),
          ],
        ),
      ),
      floatingActionButton: FloatingActionButton.extended(
        onPressed: fabAction,
        icon: Icon(fabIcon),
        label: Text(fabLabel),
      ),
      body: Column(
        children: [
          // QuickBooks-style Vendor quick actions + search
          Container(
            color: Theme.of(context).cardColor,
            padding: const EdgeInsets.fromLTRB(14, 10, 14, 10),
            child: Column(
              children: [
                SingleChildScrollView(
                  scrollDirection: Axis.horizontal,
                  child: Row(
                    children: [
                      ActionChip(
                        avatar: const Icon(Icons.track_changes_outlined, size: 16, color: Color(0xFFD97706)),
                        label: Text(s.t('Bill Tracker', 'តាមដានវិក្កយបត្រ')),
                        onPressed: () => context.push('/finance/receivables?tab=ap'),
                      ),
                      const SizedBox(width: 8),
                      ActionChip(
                        avatar: const Icon(Icons.receipt_long_outlined, size: 16, color: NexoraColors.primaryBlue),
                        label: Text(s.t('Enter Bills', 'បញ្ចូលវិក្កយបត្រ')),
                        onPressed: () => _enterBill(),
                      ),
                      const SizedBox(width: 8),
                      ActionChip(
                        avatar: const Icon(Icons.payments_outlined, size: 16, color: NexoraColors.success),
                        label: Text(s.t('Pay Bills', 'បង់វិក្កយបត្រ')),
                        onPressed: () => context.push('/money/bills?view=UNPAID'),
                      ),
                      const SizedBox(width: 8),
                      ActionChip(
                        avatar: const Icon(Icons.move_to_inbox_outlined, size: 16, color: Color(0xFF0D9488)),
                        label: Text(s.t('Receive Items', 'ទទួលទំនិញ')),
                        onPressed: () => context.push('/stock/receive'),
                      ),
                      const SizedBox(width: 8),
                      ActionChip(
                        avatar: const Icon(Icons.inventory_2_outlined, size: 16, color: Color(0xFFF97316)),
                        label: Text(s.t('Item List', 'បញ្ជីទំនិញ')),
                        onPressed: () => context.push('/products'),
                      ),
                      const SizedBox(width: 8),
                      ActionChip(
                        avatar: const Icon(Icons.warehouse_outlined, size: 16, color: Color(0xFF7C3AED)),
                        label: Text(s.t('Inventory', 'ស្តុក')),
                        onPressed: () => context.push('/stock'),
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 8),
                TextField(
                  controller: _searchCtl,
                  onChanged: (_) => setState(() {}),
                  decoration: InputDecoration(
                    hintText: s.t('Search vendor, PO, receipt or bill…', 'ស្វែងរកអ្នកផ្គត់ផ្គង់ PO ឬវិក្កយបត្រ…'),
                    prefixIcon: const Icon(Icons.search, size: 20),
                    suffixIcon: _searchCtl.text.isNotEmpty
                        ? IconButton(
                            icon: const Icon(Icons.close, size: 18),
                            onPressed: () {
                              _searchCtl.clear();
                              setState(() {});
                            },
                          )
                        : null,
                    isDense: true,
                  ),
                ),
              ],
            ),
          ),
          Expanded(
            child: _loading
                ? const Center(child: CircularProgressIndicator())
                : _error != null
                    ? ErrorState(error: _error!, onRetry: _load)
                    : TabBarView(
                        controller: _tabs,
                        children: [
                          _buildVendors(isTablet),
                          _buildRequests(isManager, isTablet),
                          _buildPos(isTablet),
                          _buildReceipts(isTablet),
                          _buildBills(isTablet),
                        ],
                      ),
          ),
        ],
      ),
    );
  }

  Widget _responsiveList(List<Map<String, dynamic>> rows, bool isTablet, Widget Function(Map<String, dynamic>) builder, {double aspect = 2.7}) {
    if (isTablet) {
      return RefreshIndicator(
        onRefresh: _load,
        child: GridView.builder(
          padding: const EdgeInsets.all(14),
          gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(crossAxisCount: 2, mainAxisSpacing: 10, crossAxisSpacing: 10, childAspectRatio: aspect),
          itemCount: rows.length,
          itemBuilder: (_, i) => builder(rows[i]),
        ),
      );
    }
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView.separated(
        padding: const EdgeInsets.all(14),
        itemCount: rows.length,
        separatorBuilder: (_, _) => const SizedBox(height: 10),
        itemBuilder: (_, i) => builder(rows[i]),
      ),
    );
  }

  Widget _buildVendors(bool isTablet) {
    final rows = _vendors.where((v) => _matchesQuery([v.str('companyName'), v.str('vendorCode'), v.strOrNull('phone')])).toList();
    if (rows.isEmpty) {
      return EmptyState(icon: Icons.storefront_outlined, title: s.t('No vendors yet', 'មិនទាន់មានអ្នកផ្គត់ផ្គង់ទេ'));
    }
    return _responsiveList(rows, isTablet, (v) {
      final metrics = v.obj('metrics');
      final owed = metrics.dbl('outstanding');
      final total = metrics.dbl('totalPurchases');
      return Card(
        margin: EdgeInsets.zero,
        child: ListTile(
          onTap: () => _openVendorDetail(v),
          leading: CircleAvatar(
            backgroundColor: const Color(0xFFD97706).withValues(alpha: 0.14),
            child: const Icon(Icons.storefront_outlined, color: Color(0xFFD97706), size: 20),
          ),
          title: Text(v.str('companyName'), style: const TextStyle(fontWeight: FontWeight.w800), maxLines: 1, overflow: TextOverflow.ellipsis),
          subtitle: Text(
            [v.str('vendorCode'), if (v.strOrNull('phone') != null) v.str('phone'), 'Net ${v.integer('paymentTermsDays')}'].join(' · '),
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
          ),
          trailing: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Column(
                mainAxisAlignment: MainAxisAlignment.center,
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  Text(fmtMoney(total, 'USD'), style: const TextStyle(fontWeight: FontWeight.w800)),
                  if (owed > 0.009)
                    Text('${s.t('Owe', 'ជំពាក់')} ${fmtMoney(owed, 'USD')}', style: const TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: NexoraColors.warning)),
                ],
              ),
              const SizedBox(width: 4),
              const Icon(Icons.chevron_right, size: 18, color: NexoraColors.mutedText),
            ],
          ),
        ),
      );
    });
  }

  Widget _buildRequests(bool isManager, bool isTablet) {
    final rows = _requests.where((r) => _matchesQuery([r.str('requestNumber'), r.str('requesterName'), r.str('status')])).toList();
    if (rows.isEmpty) {
      return EmptyState(icon: Icons.assignment_outlined, title: s.t('No purchase requests', 'មិនមានសំណើទិញទេ'));
    }
    return _responsiveList(
      rows,
      isTablet,
      (r) {
        final status = r.str('status');
        return Card(
          margin: EdgeInsets.zero,
          child: Padding(
            padding: const EdgeInsets.all(14),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                Row(
                  children: [
                    Expanded(child: Text('${r.str('requestNumber')} · ${r.str('requesterName')}', style: const TextStyle(fontWeight: FontWeight.w800), maxLines: 1, overflow: TextOverflow.ellipsis)),
                    Text(fmtMoney(r.dbl('estimatedTotal'), 'USD'), style: const TextStyle(fontWeight: FontWeight.w800, color: NexoraColors.primaryBlue)),
                  ],
                ),
                const SizedBox(height: 4),
                Text('$status · ${r.str('purchaseType')}', style: const TextStyle(fontSize: 12, color: NexoraColors.mutedText)),
                if (isManager && status == 'PENDING') ...[
                  const SizedBox(height: 10),
                  Row(
                    children: [
                      FilledButton(
                        style: FilledButton.styleFrom(backgroundColor: NexoraColors.success, visualDensity: VisualDensity.compact),
                        onPressed: () => _decidePr(r.str('id'), true),
                        child: Text(s.t('Approve', 'អនុម័ត')),
                      ),
                      const SizedBox(width: 8),
                      OutlinedButton(
                        style: OutlinedButton.styleFrom(foregroundColor: NexoraColors.danger, visualDensity: VisualDensity.compact),
                        onPressed: () => _decidePr(r.str('id'), false),
                        child: Text(s.t('Reject', 'បដិសេធ')),
                      ),
                    ],
                  ),
                ],
              ],
            ),
          ),
        );
      },
      aspect: 2.2,
    );
  }

  Widget _buildPos(bool isTablet) {
    final rows = _pos.where((po) => _matchesQuery([po.str('poNumber'), po.str('vendorName'), po.str('status')])).toList();
    if (rows.isEmpty) {
      return EmptyState(icon: Icons.shopping_bag_outlined, title: s.t('No purchase orders', 'មិនមានប័ណ្ណបញ្ជាទិញទេ'));
    }
    return _responsiveList(rows, isTablet, (po) {
      return Card(
        margin: EdgeInsets.zero,
        child: ListTile(
          onTap: () => _openPoDetail(po),
          title: Text('${po.str('poNumber')} · ${po.str('vendorName')}', style: const TextStyle(fontWeight: FontWeight.w800), maxLines: 1, overflow: TextOverflow.ellipsis),
          subtitle: Text('${po.str('status')} · ${po.strOrNull('warehouseName') ?? 'Main Warehouse'}'),
          trailing: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(fmtMoney(po.dbl('totalAmount'), 'USD'), style: const TextStyle(fontWeight: FontWeight.w800)),
              const SizedBox(width: 4),
              const Icon(Icons.chevron_right, size: 18, color: NexoraColors.mutedText),
            ],
          ),
        ),
      );
    });
  }

  Widget _buildReceipts(bool isTablet) {
    final rows = _receipts.where((gr) => _matchesQuery([gr.str('receiptNumber'), gr.strOrNull('vendorName'), gr.str('status')])).toList();
    if (rows.isEmpty) {
      return EmptyState(icon: Icons.move_to_inbox_outlined, title: s.t('No goods receipts yet', 'មិនទាន់មានបង្កាន់ដៃទទួលទំនិញទេ'));
    }
    return _responsiveList(rows, isTablet, (gr) {
      return Card(
        margin: EdgeInsets.zero,
        child: ListTile(
          leading: CircleAvatar(
            backgroundColor: const Color(0xFF0D9488).withValues(alpha: 0.14),
            child: const Icon(Icons.move_to_inbox_outlined, color: Color(0xFF0D9488), size: 20),
          ),
          title: Text('${gr.str('receiptNumber')} · ${gr.strOrNull('vendorName') ?? 'Vendor'}', style: const TextStyle(fontWeight: FontWeight.w800), maxLines: 1, overflow: TextOverflow.ellipsis),
          subtitle: Text('${gr.str('status')} · ${fmtDate(gr.date('receivedAt') ?? gr.date('createdAt'))}'),
          trailing: Text(fmtMoney(gr.dbl('totalValue'), 'USD'), style: const TextStyle(fontWeight: FontWeight.w800)),
        ),
      );
    });
  }

  Widget _buildBills(bool isTablet) {
    final rows = _bills.where((b) => _matchesQuery([b.str('billNumber'), b.str('supplierName'), b.str('status')])).toList();
    if (rows.isEmpty) {
      return EmptyState(icon: Icons.receipt_long_outlined, title: s.t('No vendor bills', 'មិនមានវិក្កយបត្រអ្នកផ្គត់ផ្គង់ទេ'));
    }
    return _responsiveList(rows, isTablet, (b) {
      return Card(
        margin: EdgeInsets.zero,
        child: ListTile(
          onTap: () => _openBillDetail(b),
          title: Text('${b.str('billNumber')} · ${b.str('supplierName')}', style: const TextStyle(fontWeight: FontWeight.w800), maxLines: 1, overflow: TextOverflow.ellipsis),
          subtitle: Text('${b.str('status')} · 3-Way: ${b.str('matchStatus')}'),
          trailing: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Column(
                mainAxisAlignment: MainAxisAlignment.center,
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  Text(fmtMoney(b.dbl('totalAmount'), 'USD'), style: const TextStyle(fontWeight: FontWeight.w800)),
                  if (b.dbl('balance') > 0.009)
                    Text('${s.t('Owe', 'ជំពាក់')} ${fmtMoney(b.dbl('balance'), 'USD')}', style: const TextStyle(fontSize: 11, color: NexoraColors.warning, fontWeight: FontWeight.w700)),
                ],
              ),
              const SizedBox(width: 4),
              const Icon(Icons.chevron_right, size: 18, color: NexoraColors.mutedText),
            ],
          ),
        ),
      );
    });
  }
}
