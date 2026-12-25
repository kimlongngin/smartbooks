import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../../core/l10n/app_strings.dart';
import '../../../core/network/api_client.dart';
import '../../../core/theme/app_theme.dart';
import '../../../core/widgets/receipt_capture.dart';
import '../../../core/widgets/ui.dart';
import '../../auth/presentation/auth_provider.dart';
import '../data/finance_api.dart';
import '../data/tax_mode.dart';

/// Money going out, on the phone: record an expense from a receipt photo, approve bills staff recorded, pay
/// supplier bills. Owners/admins approve and pay; other staff record expenses that wait for approval.

final billsProvider = FutureProvider.autoDispose.family<Map<String, dynamic>, String>((ref, view) {
  return scopedApi(ref).getJson('/mobile/money/bills', queryParameters: {'view': view});
});

const billCategories = ['EXPENSE', 'UTILITY', 'RENT', 'SERVICE', 'INVENTORY'];

String billCategoryName(AppStrings s, String c) => switch (c) {
      'EXPENSE' => s.t('General', 'ទូទៅ'),
      'UTILITY' => s.t('Water & power', 'ទឹកភ្លើង'),
      'RENT' => s.t('Rent', 'ថ្លៃជួល'),
      'SERVICE' => s.t('Services', 'សេវាកម្ម'),
      'INVENTORY' => s.t('Stock purchase', 'ទិញស្តុក'),
      _ => humanize(c),
    };

String payMethodName(AppStrings s, String m) => switch (m) {
      'CASH' => s.t('Cash', 'សាច់ប្រាក់'),
      'BANK_TRANSFER' => s.t('Bank transfer', 'ផ្ទេរតាមធនាគារ'),
      'KHQR' => 'KHQR',
      _ => humanize(m),
    };

String billStatusName(AppStrings s, String st) => switch (st) {
      'DRAFT' => s.t('Waiting approval', 'រង់ចាំអនុម័ត'),
      'APPROVED' => s.t('To pay', 'ត្រូវបង់'),
      'PARTIAL' => s.t('Part paid', 'បង់ខ្លះ'),
      'PAID' => s.t('Paid', 'បានបង់'),
      'VOIDED' => s.t('Rejected', 'បានបដិសេធ'),
      _ => humanize(st),
    };

Color billStatusColor(String st) => switch (st) {
      'DRAFT' => NexoraColors.warning,
      'APPROVED' || 'PARTIAL' => NexoraColors.primaryBlue,
      'PAID' => NexoraColors.success,
      _ => NexoraColors.mutedText,
    };

void _refreshMoney(WidgetRef ref) {
  for (final v in ['WAITING', 'UNPAID', 'PAID', 'ALL']) {
    ref.invalidate(billsProvider(v));
  }
  ref.invalidate(accountingOverviewProvider);
  ref.invalidate(agingProvider);
}

// ───────────────────────── Bills list ─────────────────────────

class BillsScreen extends ConsumerStatefulWidget {
  final String initialView;
  const BillsScreen({super.key, this.initialView = 'UNPAID'});

  @override
  ConsumerState<BillsScreen> createState() => _BillsScreenState();
}

class _BillsScreenState extends ConsumerState<BillsScreen> {
  late String _view = ['WAITING', 'UNPAID', 'PAID'].contains(widget.initialView) ? widget.initialView : 'UNPAID';

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final async = ref.watch(billsProvider(_view));
    final counts = async.valueOrNull?.obj('counts');
    return Scaffold(
      appBar: AppBar(
        title: Text(s.t('Expenses & bills', 'ចំណាយ និងវិក្កយបត្រ')),
        bottom: PreferredSize(
          preferredSize: const Size.fromHeight(52),
          child: Padding(
            padding: const EdgeInsets.fromLTRB(12, 0, 12, 10),
            child: SizedBox(
              width: double.infinity,
              child: SegmentedButton<String>(
                showSelectedIcon: false,
                segments: [
                  ButtonSegment(
                    value: 'WAITING',
                    label: Text('${s.t('Approve', 'អនុម័ត')}${(counts?.integer('waiting') ?? 0) > 0 ? ' · ${counts!.integer('waiting')}' : ''}'),
                  ),
                  ButtonSegment(value: 'UNPAID', label: Text('${s.t('To pay', 'ត្រូវបង់')}${(counts?.integer('unpaid') ?? 0) > 0 ? ' · ${counts!.integer('unpaid')}' : ''}')),
                  ButtonSegment(value: 'PAID', label: Text(s.t('Paid', 'បានបង់'))),
                ],
                selected: {_view},
                onSelectionChanged: (v) => setState(() => _view = v.first),
              ),
            ),
          ),
        ),
      ),
      floatingActionButton: FloatingActionButton.extended(
        key: const Key('bills-add-expense'),
        onPressed: () async {
          final saved = await context.push<bool>('/money/expense');
          if (saved == true) _refreshMoney(ref);
        },
        icon: const Icon(Icons.document_scanner_outlined),
        label: Text(s.t('Add expense', 'បន្ថែមចំណាយ')),
      ),
      body: RefreshIndicator(
        onRefresh: () => ref.refresh(billsProvider(_view).future),
        child: AsyncView(
          value: async,
          onRetry: () => ref.invalidate(billsProvider(_view)),
          builder: (data) {
            final items = data.list('items');
            final c = data.obj('counts');
            final canApprove = data.flag('canApprove');
            return ListView(
              padding: const EdgeInsets.fromLTRB(16, 16, 16, 96),
              children: [
                StatGrid(children: [
                  StatCard(
                    label: s.t('Waiting approval', 'រង់ចាំអនុម័ត'),
                    value: fmtMoney(c.dbl('waitingAmount')),
                    hint: '${c.integer('waiting')} ${s.t('expenses', 'ចំណាយ')}',
                    icon: Icons.hourglass_top,
                    color: NexoraColors.warning,
                    onTap: () => setState(() => _view = 'WAITING'),
                  ),
                  StatCard(
                    label: s.t('We owe suppliers', 'យើងជំពាក់អ្នកផ្គត់ផ្គង់'),
                    value: fmtMoney(c.dbl('unpaidAmount')),
                    hint: c.integer('overdue') > 0 ? '${c.integer('overdue')} ${s.t('overdue', 'ហួសកំណត់')}' : '${c.integer('unpaid')} ${s.t('bills', 'វិក្កយបត្រ')}',
                    icon: Icons.call_made,
                    color: c.integer('overdue') > 0 ? NexoraColors.danger : NexoraColors.primaryBlue,
                    onTap: () => setState(() => _view = 'UNPAID'),
                  ),
                ]),
                const SizedBox(height: 12),
                if (_view == 'WAITING' && !canApprove && items.isNotEmpty)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 8),
                    child: Text(s.t('An owner or admin approves these.', 'ម្ចាស់ ឬអ្នកគ្រប់គ្រងជាអ្នកអនុម័ត។'), style: const TextStyle(color: NexoraColors.mutedText, fontSize: 12.5)),
                  ),
                if (items.isEmpty)
                  EmptyState(
                    icon: Icons.check_circle_outline,
                    title: switch (_view) {
                      'WAITING' => s.t('Nothing waiting for approval', 'គ្មានអ្វីរង់ចាំអនុម័ត'),
                      'UNPAID' => s.t('No bills to pay', 'គ្មានវិក្កយបត្រត្រូវបង់'),
                      _ => s.t('No paid bills yet', 'មិនទាន់មានវិក្កយបត្របានបង់'),
                    },
                    message: s.t('Tap "Add expense" and take a photo of the receipt.', 'ចុច "បន្ថែមចំណាយ" ហើយថតវិក្កយបត្រ។'),
                  ),
                for (final b in items) _BillCard(bill: b, canApprove: canApprove, onChanged: () => _refreshMoney(ref)),
              ],
            );
          },
        ),
      ),
    );
  }
}

class _BillCard extends ConsumerWidget {
  final Map<String, dynamic> bill;
  final bool canApprove;
  final VoidCallback onChanged;
  const _BillCard({required this.bill, required this.canApprove, required this.onChanged});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final st = bill.str('status');
    final acc = bill.objOrNull('expenseAccount');
    return Card(
      margin: const EdgeInsets.only(bottom: 8),
      child: InkWell(
        borderRadius: BorderRadius.circular(16),
        onTap: () => showBillSheet(context, ref, bill, canApprove: canApprove, onChanged: onChanged),
        child: Padding(
          padding: const EdgeInsets.all(12),
          child: Row(children: [
            ReceiptThumb(url: bill.strOrNull('receiptUrl'), size: 52),
            const SizedBox(width: 12),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(bill.str('supplierName'), maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w700)),
                const SizedBox(height: 2),
                Text(
                  [
                    fmtDate(bill.date('billDate')),
                    if (acc != null) (s.isKm && acc.strOrNull('nameKm') != null ? acc.str('nameKm') : acc.str('name')),
                    if (bill.strOrNull('createdByName') != null) bill.str('createdByName'),
                  ].join(' · '),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(fontSize: 12, color: NexoraColors.mutedText),
                ),
                const SizedBox(height: 4),
                Wrap(spacing: 6, children: [
                  StatusPill(billStatusName(s, st), color: billStatusColor(st)),
                  if (bill.flag('overdue')) StatusPill(s.t('Overdue', 'ហួសកំណត់'), color: NexoraColors.danger),
                ]),
              ]),
            ),
            const SizedBox(width: 8),
            Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
              Text(fmtMoney(bill.dbl('totalAmount')), style: const TextStyle(fontWeight: FontWeight.w800)),
              if (st == 'PARTIAL') Text('${s.t('left', 'នៅសល់')} ${fmtMoney(bill.dbl('balance'))}', style: const TextStyle(fontSize: 11.5, color: NexoraColors.mutedText)),
            ]),
          ]),
        ),
      ),
    );
  }
}

Future<String?> pickPayMethod(BuildContext context, WidgetRef ref, {String title = ''}) {
  final s = AppStrings.of(ref);
  return showModalBottomSheet<String>(
    context: context,
    showDragHandle: true,
    builder: (ctx) => SafeArea(
      child: Column(mainAxisSize: MainAxisSize.min, children: [
        if (title.isNotEmpty) Padding(padding: const EdgeInsets.only(bottom: 4), child: Text(title, style: const TextStyle(fontWeight: FontWeight.w700))),
        for (final (m, icon) in [('CASH', Icons.payments_outlined), ('BANK_TRANSFER', Icons.account_balance_outlined), ('KHQR', Icons.qr_code_2)])
          ListTile(leading: Icon(icon), title: Text(payMethodName(s, m)), onTap: () => Navigator.pop(ctx, m)),
        const SizedBox(height: 8),
      ]),
    ),
  );
}

Future<void> showBillSheet(BuildContext context, WidgetRef ref, Map<String, dynamic> bill, {required bool canApprove, required VoidCallback onChanged}) async {
  final s = AppStrings.of(ref);
  final api = ref.read(apiClientProvider);
  final id = bill.str('id');
  final st = bill.str('status');
  final acc = bill.objOrNull('expenseAccount');
  final read = bill.objOrNull('receiptRead');
  final items = read?.list('items') ?? const <Map<String, dynamic>>[];

  Future<void> act(BuildContext ctx, Future<void> Function() call, String done) async {
    final ok = await runAction(ctx, call, success: done);
    if (ok && ctx.mounted) {
      Navigator.pop(ctx);
      onChanged();
    }
  }

  await showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    showDragHandle: true,
    builder: (ctx) => DraggableScrollableSheet(
      expand: false,
      initialChildSize: 0.75,
      maxChildSize: 0.95,
      builder: (ctx, scroll) => ListView(
        controller: scroll,
        padding: const EdgeInsets.fromLTRB(16, 0, 16, 24),
        children: [
          Row(children: [
            Expanded(child: Text(bill.str('supplierName'), style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800))),
            StatusPill(billStatusName(s, st), color: billStatusColor(st)),
          ]),
          const SizedBox(height: 4),
          Text(fmtMoney(bill.dbl('totalAmount')), style: const TextStyle(fontSize: 26, fontWeight: FontWeight.w800)),
          const SizedBox(height: 10),
          if (bill.strOrNull('receiptUrl') != null) ...[
            Center(child: ReceiptThumb(url: bill.str('receiptUrl'), size: 180)),
            const SizedBox(height: 10),
          ],
          InfoRow(s.t('Bill no.', 'លេខវិក្កយបត្រ'), bill.str('billNumber')),
          InfoRow(s.t('Date', 'កាលបរិច្ឆេទ'), fmtDate(bill.date('billDate'))),
          if (bill.date('dueDate') != null) InfoRow(s.t('Due', 'ផុតកំណត់'), fmtDate(bill.date('dueDate')), valueColor: bill.flag('overdue') ? NexoraColors.danger : null),
          InfoRow(s.t('Type', 'ប្រភេទ'), billCategoryName(s, bill.str('category'))),
          if (acc != null) InfoRow(s.t('Account', 'គណនី'), '${acc.str('code')} ${s.isKm && acc.strOrNull('nameKm') != null ? acc.str('nameKm') : acc.str('name')}'),
          InfoRow(s.t('Before VAT', 'មុនអាករ'), fmtMoney(bill.dbl('subtotal'))),
          if (bill.dbl('taxAmount') > 0) InfoRow(s.t('VAT', 'អាករ'), fmtMoney(bill.dbl('taxAmount'))),
          if (bill.dbl('paidAmount') > 0) InfoRow(s.t('Paid', 'បានបង់'), fmtMoney(bill.dbl('paidAmount'))),
          if (st == 'APPROVED' || st == 'PARTIAL') InfoRow(s.t('Left to pay', 'នៅសល់ត្រូវបង់'), fmtMoney(bill.dbl('balance')), bold: true),
          if (bill.strOrNull('createdByName') != null) InfoRow(s.t('Recorded by', 'កត់ត្រាដោយ'), bill.str('createdByName')),
          if (bill.strOrNull('approvedByName') != null) InfoRow(s.t('Approved by', 'អនុម័តដោយ'), bill.str('approvedByName')),
          if (bill.strOrNull('notes') != null) Padding(padding: const EdgeInsets.only(top: 6), child: Text(bill.str('notes'), style: const TextStyle(color: NexoraColors.mutedText))),
          if (items.isNotEmpty) ...[
            SectionTitle(s.t('Items on the receipt', 'មុខទំនិញលើវិក្កយបត្រ')),
            for (final it in items)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 2),
                child: Row(children: [
                  Expanded(child: Text('${it.str('name')}${it['qty'] != null ? ' × ${it.dbl('qty') % 1 == 0 ? it.dbl('qty').toInt() : it.dbl('qty')}' : ''}')),
                  if (it['amount'] != null) Text(fmtMoney(it.dbl('amount'), read?.str('currency') ?? 'USD')),
                ]),
              ),
          ],
          const SizedBox(height: 16),
          if (st == 'DRAFT' && canApprove) ...[
            FilledButton.icon(
              key: const Key('bill-approve-pay'),
              onPressed: () async {
                final m = await pickPayMethod(ctx, ref, title: s.t('Paid how?', 'បង់តាមរបៀបណា?'));
                if (m == null || !ctx.mounted) return;
                await act(ctx, () => api.postJson('/mobile/money/bills/$id/approve-pay', data: {'method': m}), s.t('Approved and paid', 'បានអនុម័ត និងបង់'));
              },
              icon: const Icon(Icons.done_all),
              label: Text(s.t('Approve & mark paid', 'អនុម័ត និងបង់')),
            ),
            const SizedBox(height: 8),
            Row(children: [
              Expanded(
                child: OutlinedButton.icon(
                  onPressed: () async {
                    final reason = await _askText(ctx, ref, s.t('Why reject?', 'ហេតុអ្វីបដិសេធ?'));
                    if (reason == null || !ctx.mounted) return;
                    await act(ctx, () => api.postJson('/accounting/bills/$id/reject', data: {'reason': reason}), s.t('Rejected', 'បានបដិសេធ'));
                  },
                  style: OutlinedButton.styleFrom(foregroundColor: NexoraColors.danger),
                  icon: const Icon(Icons.close),
                  label: Text(s.t('Reject', 'បដិសេធ')),
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: OutlinedButton.icon(
                  key: const Key('bill-approve'),
                  onPressed: () => act(ctx, () => api.postJson('/accounting/bills/$id/approve'), s.t('Approved — added to bills to pay', 'បានអនុម័ត')),
                  icon: const Icon(Icons.check),
                  label: Text(s.t('Approve, pay later', 'អនុម័ត បង់ពេលក្រោយ')),
                ),
              ),
            ]),
          ],
          if (st == 'APPROVED' || st == 'PARTIAL')
            FilledButton.icon(
              key: const Key('bill-pay'),
              onPressed: () async {
                final paid = await showModalBottomSheet<bool>(
                  context: ctx,
                  isScrollControlled: true,
                  showDragHandle: true,
                  builder: (_) => _PayBillSheet(billId: id, balance: bill.dbl('balance')),
                );
                if (paid == true && ctx.mounted) {
                  Navigator.pop(ctx);
                  onChanged();
                }
              },
              icon: const Icon(Icons.payments_outlined),
              label: Text('${s.t('Pay', 'បង់')} ${fmtMoney(bill.dbl('balance'))}'),
            ),
        ],
      ),
    ),
  );
}

Future<String?> _askText(BuildContext context, WidgetRef ref, String title) async {
  final s = AppStrings.of(ref);
  final c = TextEditingController();
  final r = await showDialog<String>(
    context: context,
    builder: (ctx) => AlertDialog(
      title: Text(title),
      content: TextField(controller: c, autofocus: true, maxLines: 2, decoration: InputDecoration(hintText: s.t('Short reason', 'ហេតុផលខ្លី'))),
      actions: [
        TextButton(onPressed: () => Navigator.pop(ctx), child: Text(s.t('Cancel', 'បោះបង់'))),
        FilledButton(onPressed: () => Navigator.pop(ctx, c.text.trim()), child: Text(s.t('OK', 'យល់ព្រម'))),
      ],
    ),
  );
  c.dispose();
  return r == null || r.isEmpty ? null : r;
}

class _PayBillSheet extends ConsumerStatefulWidget {
  final String billId;
  final double balance;
  const _PayBillSheet({required this.billId, required this.balance});

  @override
  ConsumerState<_PayBillSheet> createState() => _PayBillSheetState();
}

class _PayBillSheetState extends ConsumerState<_PayBillSheet> {
  late final _amount = TextEditingController(text: widget.balance.toStringAsFixed(2));
  final _ref = TextEditingController();
  String _method = 'BANK_TRANSFER';
  bool _saving = false;

  @override
  void dispose() {
    _amount.dispose();
    _ref.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    return Padding(
      padding: EdgeInsets.fromLTRB(16, 0, 16, MediaQuery.of(context).viewInsets.bottom + 20),
      child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Text(s.t('Pay supplier', 'បង់អ្នកផ្គត់ផ្គង់'), style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
        const SizedBox(height: 12),
        TextField(
          controller: _amount,
          keyboardType: const TextInputType.numberWithOptions(decimal: true),
          inputFormatters: [FilteringTextInputFormatter.allow(RegExp(r'[0-9.]'))],
          decoration: InputDecoration(labelText: s.t('Amount (USD)', 'ចំនួន (USD)'), prefixText: '\$ '),
        ),
        const SizedBox(height: 12),
        Wrap(spacing: 8, children: [
          for (final m in ['BANK_TRANSFER', 'CASH', 'KHQR'])
            ChoiceChip(label: Text(payMethodName(s, m)), selected: _method == m, onSelected: (_) => setState(() => _method = m)),
        ]),
        const SizedBox(height: 12),
        TextField(controller: _ref, decoration: InputDecoration(labelText: s.t('Reference (optional)', 'លេខយោង (ស្រេចចិត្ត)'))),
        const SizedBox(height: 16),
        FilledButton(
          onPressed: _saving
              ? null
              : () async {
                  final amount = double.tryParse(_amount.text.trim()) ?? 0;
                  if (amount <= 0) return showSnack(context, s.t('Enter an amount', 'បញ្ចូលចំនួនទឹកប្រាក់'), error: true);
                  setState(() => _saving = true);
                  final ok = await runAction(
                    context,
                    () => ref.read(apiClientProvider).postJson('/accounting/bills/${widget.billId}/pay', data: {
                      'amount': amount,
                      'method': _method,
                      if (_ref.text.trim().isNotEmpty) 'reference': _ref.text.trim(),
                    }),
                    success: s.t('Payment recorded', 'បានកត់ត្រាការបង់ប្រាក់'),
                  );
                  if (!mounted || !context.mounted) return;
                  setState(() => _saving = false);
                  if (ok) Navigator.pop(context, true);
                },
          child: Text(_saving ? s.t('Saving…', 'កំពុងរក្សា…') : s.t('Record payment', 'កត់ត្រាការបង់ប្រាក់')),
        ),
      ]),
    );
  }
}

// ───────────────────────── New expense ─────────────────────────

class NewExpenseScreen extends ConsumerStatefulWidget {
  const NewExpenseScreen({super.key});

  @override
  ConsumerState<NewExpenseScreen> createState() => _NewExpenseScreenState();
}

class _NewExpenseScreenState extends ConsumerState<NewExpenseScreen> {
  final _supplier = TextEditingController();
  final _total = TextEditingController();
  final _vat = TextEditingController();
  final _notes = TextEditingController();
  DateTime _date = DateTime.now();
  DateTime? _due;
  String _category = 'EXPENSE';
  String? _accountId;
  String _paid = 'CASH'; // CASH | BANK_TRANSFER | KHQR | LATER
  ReceiptResult? _receipt;
  bool _reading = false;
  bool _saving = false;

  @override
  void dispose() {
    _supplier.dispose();
    _total.dispose();
    _vat.dispose();
    _notes.dispose();
    super.dispose();
  }

  Future<void> _pickReceipt() async {
    setState(() => _reading = true);
    try {
      final r = await captureReceipt(context, ref);
      if (r == null || !mounted) return;
      setState(() => _receipt = r);
      final read = r.read;
      if (read != null) {
        if (read.strOrNull('supplierName') != null) _supplier.text = read.str('supplierName');
        if (read['totalUsd'] != null) _total.text = read.dbl('totalUsd').toStringAsFixed(2);
        if (read['taxUsd'] != null && read.dbl('taxUsd') > 0) _vat.text = read.dbl('taxUsd').toStringAsFixed(2);
        final d = read.date('date');
        if (d != null && d.isBefore(DateTime.now().add(const Duration(days: 1)))) _date = d;
        if (billCategories.contains(read.str('billCategory'))) _category = read.str('billCategory');
        final items = read.list('items');
        if (_notes.text.isEmpty && items.isNotEmpty) _notes.text = items.take(5).map((i) => i.str('name')).join(', ');
        setState(() {});
      }
    } catch (e) {
      if (mounted) showSnack(context, e.toString(), error: true);
    } finally {
      if (mounted) setState(() => _reading = false);
    }
  }

  String _ymd(DateTime d) => '${d.year}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';

  Future<void> _save(bool canApprove) async {
    final s = AppStrings.of(ref);
    final total = double.tryParse(_total.text.trim()) ?? 0;
    final vat = (ref.read(taxModeProvider).valueOrNull?.noVat ?? false) ? 0.0 : double.tryParse(_vat.text.trim()) ?? 0;
    if (_supplier.text.trim().isEmpty) return showSnack(context, s.t('Who was paid? Type the shop or supplier.', 'បង់ឲ្យអ្នកណា? វាយឈ្មោះហាង ឬអ្នកផ្គត់ផ្គង់។'), error: true);
    if (total <= 0) return showSnack(context, s.t('Enter the total amount', 'បញ្ចូលចំនួនសរុប'), error: true);
    if (vat >= total) return showSnack(context, s.t('VAT must be less than the total', 'អាករត្រូវតិចជាងសរុប'), error: true);
    setState(() => _saving = true);
    try {
      final res = await ref.read(apiClientProvider).postJson('/mobile/money/expenses', data: {
        'supplierName': _supplier.text.trim(),
        'billDate': _ymd(_date),
        if (_paid == 'LATER' && _due != null) 'dueDate': _ymd(_due!),
        'category': _category,
        'expenseAccountId': ?_accountId,
        'subtotal': double.parse((total - vat).toStringAsFixed(2)),
        'taxAmount': vat,
        if (_notes.text.trim().isNotEmpty) 'notes': _notes.text.trim(),
        if (_receipt != null) 'receiptUrl': _receipt!.url,
        if (_receipt?.read != null) 'receiptRead': _receipt!.read,
        if (_paid != 'LATER') 'paidNow': _paid,
      });
      if (!mounted) return;
      showSnack(
        context,
        res.flag('waitingApproval')
            ? s.t('Saved — sent to the owner for approval', 'បានរក្សា — ផ្ញើទៅម្ចាស់ដើម្បីអនុម័ត')
            : res.flag('paid')
                ? s.t('Expense saved and paid', 'បានរក្សា និងបង់')
                : s.t('Saved — added to bills to pay', 'បានរក្សា — បន្ថែមទៅវិក្កយបត្រត្រូវបង់'),
      );
      context.pop(true);
    } catch (e) {
      if (mounted) showSnack(context, e.toString(), error: true);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final meta = ref.watch(billsProvider('WAITING')).valueOrNull;
    final accounts = meta?.list('accounts') ?? const <Map<String, dynamic>>[];
    final canApprove = meta?.flag('canApprove') ?? false;
    final total = double.tryParse(_total.text.trim()) ?? 0;
    final vat = double.tryParse(_vat.text.trim()) ?? 0;

    return Scaffold(
      appBar: AppBar(title: Text(s.t('Add expense', 'បន្ថែមចំណាយ'))),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          ReceiptPickerBox(result: _receipt, busy: _reading, onPick: _pickReceipt, onRemove: () => setState(() => _receipt = null)),
          const SizedBox(height: 16),
          TextField(
            key: const Key('expense-supplier'),
            controller: _supplier,
            textCapitalization: TextCapitalization.words,
            decoration: InputDecoration(labelText: s.t('Paid to (shop / supplier)', 'បង់ឲ្យ (ហាង / អ្នកផ្គត់ផ្គង់)'), prefixIcon: const Icon(Icons.storefront_outlined)),
          ),
          const SizedBox(height: 12),
          Row(children: [
            Expanded(
              child: TextField(
                key: const Key('expense-total'),
                controller: _total,
                onChanged: (_) => setState(() {}),
                keyboardType: const TextInputType.numberWithOptions(decimal: true),
                inputFormatters: [FilteringTextInputFormatter.allow(RegExp(r'[0-9.]'))],
                decoration: InputDecoration(labelText: s.t('Total paid (USD)', 'សរុបបានបង់ (USD)'), prefixText: '\$ '),
              ),
            ),
            if (!(ref.watch(taxModeProvider).valueOrNull?.noVat ?? false)) ...[
            const SizedBox(width: 10),
            SizedBox(
              width: 120,
              child: TextField(
                controller: _vat,
                onChanged: (_) => setState(() {}),
                keyboardType: const TextInputType.numberWithOptions(decimal: true),
                inputFormatters: [FilteringTextInputFormatter.allow(RegExp(r'[0-9.]'))],
                decoration: InputDecoration(labelText: s.t('VAT in it', 'អាករក្នុងនោះ'), prefixText: '\$ '),
              ),
            ),
            ],
          ]),
          if (vat > 0 && total > vat)
            Padding(
              padding: const EdgeInsets.only(top: 4),
              child: Text('${s.t('Before VAT', 'មុនអាករ')} ${fmtMoney(total - vat)}', style: const TextStyle(fontSize: 12, color: NexoraColors.mutedText)),
            ),
          const SizedBox(height: 12),
          ListTile(
            contentPadding: EdgeInsets.zero,
            leading: const Icon(Icons.event_outlined),
            title: Text(s.t('Receipt date', 'កាលបរិច្ឆេទវិក្កយបត្រ')),
            trailing: Text(fmtDate(_date), style: const TextStyle(fontWeight: FontWeight.w700)),
            onTap: () async {
              final d = await showDatePicker(context: context, initialDate: _date, firstDate: DateTime(DateTime.now().year - 1), lastDate: DateTime.now());
              if (d != null) setState(() => _date = d);
            },
          ),
          SectionTitle(s.t('What for', 'សម្រាប់អ្វី')),
          Wrap(spacing: 8, runSpacing: 6, children: [
            for (final c in billCategories)
              ChoiceChip(
                label: Text(billCategoryName(s, c)),
                selected: _category == c,
                onSelected: (_) => setState(() {
                  _category = c;
                  _accountId = null;
                }),
              ),
          ]),
          if (accounts.isNotEmpty) ...[
            const SizedBox(height: 10),
            DropdownButtonFormField<String?>(
              initialValue: _accountId,
              isExpanded: true,
              decoration: InputDecoration(labelText: s.t('Expense account (optional)', 'គណនីចំណាយ (ស្រេចចិត្ត)')),
              items: [
                DropdownMenuItem(value: null, child: Text(s.t('Usual account for this type', 'គណនីធម្មតាសម្រាប់ប្រភេទនេះ'))),
                for (final a in accounts)
                  DropdownMenuItem(value: a.str('id'), child: Text('${a.str('code')} ${s.isKm && a.strOrNull('nameKm') != null ? a.str('nameKm') : a.str('name')}', overflow: TextOverflow.ellipsis)),
              ],
              onChanged: (v) => setState(() => _accountId = v),
            ),
          ],
          SectionTitle(s.t('Paid?', 'បានបង់ហើយ?')),
          Wrap(spacing: 8, runSpacing: 6, children: [
            for (final m in ['CASH', 'BANK_TRANSFER', 'KHQR', 'LATER'])
              ChoiceChip(
                label: Text(m == 'LATER' ? s.t('Not yet — pay later', 'មិនទាន់ — បង់ពេលក្រោយ') : payMethodName(s, m)),
                selected: _paid == m,
                onSelected: (_) => setState(() => _paid = m),
              ),
          ]),
          if (_paid == 'LATER')
            ListTile(
              contentPadding: EdgeInsets.zero,
              leading: const Icon(Icons.schedule),
              title: Text(s.t('Pay by', 'បង់មុន')),
              trailing: Text(_due == null ? s.t('Choose', 'ជ្រើស') : fmtDate(_due), style: const TextStyle(fontWeight: FontWeight.w700)),
              onTap: () async {
                final d = await showDatePicker(context: context, initialDate: DateTime.now().add(const Duration(days: 7)), firstDate: DateTime.now(), lastDate: DateTime.now().add(const Duration(days: 365)));
                if (d != null) setState(() => _due = d);
              },
            ),
          const SizedBox(height: 12),
          TextField(controller: _notes, maxLines: 2, decoration: InputDecoration(labelText: s.t('Note (optional)', 'កំណត់ចំណាំ (ស្រេចចិត្ត)'))),
          const SizedBox(height: 12),
          if (meta != null && !canApprove)
            Text(
              s.t('The owner approves it before it goes into the books.', 'ម្ចាស់អនុម័តមុនពេលចូលសៀវភៅគណនី។'),
              style: const TextStyle(fontSize: 12.5, color: NexoraColors.mutedText),
            ),
          const SizedBox(height: 12),
          FilledButton.icon(
            key: const Key('expense-save'),
            onPressed: _saving || _reading ? null : () => _save(canApprove),
            icon: const Icon(Icons.check),
            label: Text(_saving ? s.t('Saving…', 'កំពុងរក្សា…') : (canApprove || meta == null ? s.t('Save expense', 'រក្សាចំណាយ') : s.t('Send for approval', 'ផ្ញើដើម្បីអនុម័ត'))),
          ),
          const SizedBox(height: 24),
        ],
      ),
    );
  }
}
