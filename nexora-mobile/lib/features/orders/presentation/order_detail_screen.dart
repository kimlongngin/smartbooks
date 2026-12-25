import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../core/l10n/app_strings.dart';
import '../../../core/theme/app_theme.dart';
import '../../../core/network/api_client.dart';
import '../../../core/widgets/pdf_view.dart';
import '../../labels/label_print.dart';
import '../../../core/widgets/ui.dart';
import '../../auth/presentation/auth_provider.dart';
import '../data/orders_api.dart';

class OrderDetailScreen extends ConsumerWidget {
  final String id;
  const OrderDetailScreen({super.key, required this.id});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final async = ref.watch(orderDetailProvider(id));
    final canAct = ref.watch(authProvider).bootstrap?.permissions.canWrite('sales_commerce') ?? false;
    void reload() => ref.invalidate(orderDetailProvider(id));

    return Scaffold(
      appBar: AppBar(title: Text(async.valueOrNull?.str('orderNumber') ?? s.t('Order', 'ការបញ្ជាទិញ'))),
      body: RefreshIndicator(
        onRefresh: () => ref.refresh(orderDetailProvider(id).future),
        child: AsyncView(
          value: async,
          onRetry: reload,
          builder: (o) {
            final currency = o.str('currency', 'USD');
            final status = o.str('status');
            final balance = (o.dbl('grandTotal') - o.dbl('paidAmount')).clamp(0, double.infinity).toDouble();
            final next = (o['allowedNextStatuses'] as List? ?? []).map((e) => e.toString()).toList();
            final holdUntil = o.date('stockHoldUntil');

            return ListView(
              padding: const EdgeInsets.all(16),
              children: [
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            Expanded(child: Text(o.str('customerName'), style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800))),
                            StatusPill.forStatus(status),
                          ],
                        ),
                        const SizedBox(height: 4),
                        if (o.strOrNull('customerPhone') != null) Text(o.str('customerPhone'), style: const TextStyle(color: NexoraColors.mutedText)),
                        if (o.strOrNull('customerAddress') != null) Text(o.str('customerAddress'), style: const TextStyle(color: NexoraColors.mutedText)),
                        const SizedBox(height: 10),
                        Wrap(
                          spacing: 6,
                          runSpacing: 4,
                          children: [
                            StatusPill(humanize(o.str('channel')), color: NexoraColors.primaryBlue),
                            StatusPill.forStatus(o.str('paymentStatus')),
                            if (o.strOrNull('sellerName') != null) StatusPill(o.str('sellerName'), color: NexoraColors.mutedText, icon: Icons.person_outline),
                            StatusPill(fmtDateTime(o.date('orderDate')), color: NexoraColors.mutedText, icon: Icons.schedule),
                          ],
                        ),
                        if (o.flag('stockHeld') && holdUntil != null) ...[
                          const SizedBox(height: 10),
                          Container(
                            padding: const EdgeInsets.all(10),
                            decoration: BoxDecoration(
                              color: NexoraColors.accentPurple.withValues(alpha: 0.08),
                              borderRadius: BorderRadius.circular(10),
                            ),
                            child: Row(
                              children: [
                                const Icon(Icons.lock_clock, color: NexoraColors.accentPurple, size: 18),
                                const SizedBox(width: 8),
                                Expanded(
                                  child: Text(
                                    s.t('Items held until ${fmtTime(holdUntil)}. Unpaid by then, the order is cancelled.',
                                        'ទំនិញត្រូវបានទុករហូតដល់ ${fmtTime(holdUntil)}។ បើមិនបង់ នឹងត្រូវលុបចោល។'),
                                    style: const TextStyle(fontSize: 13),
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ],
                      ],
                    ),
                  ),
                ),
                SectionTitle(s.t('Items', 'ទំនិញ')),
                Card(
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
                    child: Column(
                      children: [
                        for (final it in o.list('items'))
                          Padding(
                            padding: const EdgeInsets.symmetric(vertical: 6),
                            child: Row(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                SizedBox(width: 34, child: Text('${it.integer('quantity')}×', style: const TextStyle(fontWeight: FontWeight.w700))),
                                Expanded(
                                  child: Column(
                                    crossAxisAlignment: CrossAxisAlignment.start,
                                    children: [
                                      Text(it.str('productName'), style: const TextStyle(fontWeight: FontWeight.w600)),
                                      Text(
                                        [if (it.strOrNull('variantLabel') != null) it.str('variantLabel'), fmtMoney(it.dbl('unitPrice'), currency)].join(' · '),
                                        style: const TextStyle(fontSize: 12, color: NexoraColors.mutedText),
                                      ),
                                    ],
                                  ),
                                ),
                                Text(fmtMoney(it.dbl('lineTotal'), currency), style: const TextStyle(fontWeight: FontWeight.w700)),
                              ],
                            ),
                          ),
                        const Divider(),
                        InfoRow(s.t('Subtotal', 'សរុបរង'), fmtMoney(o.dbl('subtotal'), currency)),
                        if (o.dbl('discountAmount') > 0)
                          InfoRow(s.t('Discount', 'បញ្ចុះតម្លៃ'), '−${fmtMoney(o.dbl('discountAmount'), currency)}', valueColor: NexoraColors.success),
                        if (o.dbl('taxAmount') > 0) InfoRow(s.t('VAT', 'អាករ'), fmtMoney(o.dbl('taxAmount'), currency)),
                        InfoRow(s.t('Total', 'សរុប'), fmtMoney(o.dbl('grandTotal'), currency), bold: true),
                        InfoRow(s.t('Paid', 'បានបង់'), fmtMoney(o.dbl('paidAmount'), currency), valueColor: NexoraColors.success),
                        if (balance > 0.009 && status != 'CANCELLED')
                          InfoRow(s.t('Still owed', 'នៅជំពាក់'), fmtMoney(balance, currency), bold: true, valueColor: NexoraColors.danger),
                      ],
                    ),
                  ),
                ),
                if (canAct && status != 'CANCELLED') ...[
                  SectionTitle(s.t('Actions', 'សកម្មភាព')),
                  _OrderActionsBar(order: o, balance: balance, next: next, onDone: reload),
                ],
                SectionTitle(s.t('Print or share', 'បោះពុម្ព ឬចែករំលែក')),
                _PrintCard(order: o, canCreateInvoice: canAct && status != 'CANCELLED', onChanged: reload),
                if (o.list('payments').isNotEmpty) ...[
                  SectionTitle(s.t('Payments', 'ការទូទាត់')),
                  for (final p in o.list('payments'))
                    ActionTile(
                      icon: Icons.payments_outlined,
                      color: p.str('status') == 'REFUNDED' ? NexoraColors.danger : NexoraColors.success,
                      title: '${fmtMoney(p.dbl('amount'), p.str('currency', currency))} · ${humanize(p.str('method'))}',
                      subtitle: [fmtDateTime(p.date('createdAt')), if (p.strOrNull('recordedByName') != null) p.str('recordedByName'), if (p.strOrNull('reference') != null) p.str('reference')].join(' · '),
                    ),
                ],
                if (o.list('statusHistory').isNotEmpty) ...[
                  SectionTitle(s.t('History', 'ប្រវត្តិ')),
                  Card(
                    child: Column(
                      children: [
                        for (final h in o.list('statusHistory'))
                          ListTile(
                            dense: true,
                            leading: Icon(Icons.circle, size: 10, color: statusColor(h.str('toStatus'))),
                            title: Text('${humanize(h.str('fromStatus'))} → ${humanize(h.str('toStatus'))}'),
                            subtitle: Text([fmtDateTime(h.date('createdAt')), if (h.strOrNull('updatedByName') != null) h.str('updatedByName'), if (h.strOrNull('notes') != null) h.str('notes')].join(' · ')),
                          ),
                      ],
                    ),
                  ),
                ],
                if (o.strOrNull('notes') != null) ...[
                  SectionTitle(s.t('Notes', 'កំណត់ចំណាំ')),
                  Card(child: Padding(padding: const EdgeInsets.all(14), child: Text(o.str('notes')))),
                ],
                const SizedBox(height: 24),
              ],
            );
          },
        ),
      ),
    );
  }
}

/// Invoice and payment receipts as PDF (print on AirPrint/Android printers, or share to Telegram, email…).
class _PrintCard extends ConsumerStatefulWidget {
  final Map<String, dynamic> order;
  final bool canCreateInvoice;
  final VoidCallback onChanged;
  const _PrintCard({required this.order, required this.canCreateInvoice, required this.onChanged});

  @override
  ConsumerState<_PrintCard> createState() => _PrintCardState();
}

class _PrintCardState extends ConsumerState<_PrintCard> {
  bool _busy = false;

  Future<void> _invoice() async {
    final s = AppStrings.of(ref);
    final o = widget.order;
    var docId = o.strOrNull('invoiceDocumentId');
    if (docId == null) {
      setState(() => _busy = true);
      try {
        final res = await ref.read(apiClientProvider).postJson('/commerce/orders/${o.str('id')}/generate-invoice');
        docId = res.obj('invoice').strOrNull('id');
        widget.onChanged();
      } catch (e) {
        if (mounted) showSnack(context, e.toString(), error: true);
        return;
      } finally {
        if (mounted) setState(() => _busy = false);
      }
    }
    if (docId == null || !mounted) return;
    await openPdf(context, title: '${s.t('Invoice', 'វិក្កយបត្រ')} ${o.str('orderNumber')}', path: '/documents/documents/$docId/pdf', fileName: 'Invoice-${o.str('orderNumber')}');
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final o = widget.order;
    final hasInvoice = o.strOrNull('invoiceDocumentId') != null;
    final receipts = o.list('payments').where((p) => p.strOrNull('receiptDocumentId') != null).toList();
    return Card(
      child: Column(
        children: [
          if (hasInvoice || widget.canCreateInvoice)
            ListTile(
              leading: const Icon(Icons.description_outlined, color: NexoraColors.primaryBlue),
              title: Text(s.t('Invoice', 'វិក្កយបត្រ')),
              subtitle: Text(hasInvoice ? s.t('Print or share as PDF', 'បោះពុម្ព ឬចែករំលែកជា PDF') : s.t('Not made yet — tap to create it', 'មិនទាន់បង្កើត — ចុចដើម្បីបង្កើត')),
              trailing: _busy ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2)) : const Icon(Icons.print_outlined),
              onTap: _busy ? null : _invoice,
            ),
          for (final p in receipts)
            ListTile(
              leading: const Icon(Icons.receipt_outlined, color: NexoraColors.success),
              title: Text('${s.t('Receipt', 'បង្កាន់ដៃ')} · ${fmtMoney(p.dbl('amount'), p.str('currency', o.str('currency', 'USD')))}'),
              subtitle: Text('${humanize(p.str('method'))} · ${fmtDateTime(p.date('createdAt'))}'),
              trailing: const Icon(Icons.print_outlined),
              onTap: () => openPdf(context, title: '${s.t('Receipt', 'បង្កាន់ដៃ')} ${o.str('orderNumber')}', path: '/documents/documents/${p.str('receiptDocumentId')}/pdf', fileName: 'Receipt-${o.str('orderNumber')}'),
            ),
          if (o.str('status') != 'CANCELLED' && (o.strOrNull('tableId') != null || o.str('channel') == 'QR_TABLE'))
            ListTile(
              key: const Key('order-kitchen-ticket'),
              leading: const Icon(Icons.soup_kitchen_outlined, color: NexoraColors.warning),
              title: Text(s.t('Kitchen ticket', 'សំបុត្រផ្ទះបាយ')),
              subtitle: Text(s.t('Table, items & notes for the cook', 'តុ មុខម្ហូប និងចំណាំសម្រាប់ចុងភៅ')),
              trailing: const Icon(Icons.print_outlined),
              onTap: () => printKitchenTicket(context, ref, orderId: o.str('id'), orderNumber: o.str('orderNumber')),
            ),
          if (o.str('status') != 'CANCELLED' && o.strOrNull('tableId') == null && o.str('channel') != 'QR_TABLE')
            ListTile(
              key: const Key('order-parcel-label'),
              leading: const Icon(Icons.local_shipping_outlined, color: NexoraColors.warning),
              title: Text(s.t('Parcel label', 'ស្លាកកញ្ចប់')),
              subtitle: Text(s.t('Name, phone, address & cash to collect', 'ឈ្មោះ ទូរស័ព្ទ អាសយដ្ឋាន និងប្រាក់ត្រូវប្រមូល')),
              trailing: const Icon(Icons.print_outlined),
              onTap: () => printParcelLabels(context, ref, orderIds: [o.str('id')], title: '${s.t('Parcel label', 'ស្លាកកញ្ចប់')} ${o.str('orderNumber')}'),
            ),
        ],
      ),
    );
  }
}

class _OrderActionsBar extends ConsumerWidget {
  final Map<String, dynamic> order;
  final double balance;
  final List<String> next;
  final VoidCallback onDone;
  const _OrderActionsBar({required this.order, required this.balance, required this.next, required this.onDone});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final actions = ref.read(orderActionsProvider);
    final id = order.str('id');
    final status = order.str('status');
    final currency = order.str('currency', 'USD');
    final canApprove = ref.watch(authProvider.select((a) => a.bootstrap?.permissions.canApprove('sales_commerce') ?? false));
    final moneyOrGoodsMoved = order.dbl('paidAmount') > 0 ||
        order.str('paymentStatus', 'UNPAID') != 'UNPAID' ||
        order.str('fulfillmentStatus', 'UNFULFILLED') != 'UNFULFILLED';

    final buttons = <Widget>[
      if (status == 'PENDING')
        _ActionButton(
          icon: Icons.check_circle_outline,
          label: s.t('Confirm order', 'បញ្ជាក់ការបញ្ជាទិញ'),
          color: NexoraColors.primaryBlue,
          onTap: () async {
            final ok = await confirmDialog(
              context,
              title: s.t('Confirm this order?', 'បញ្ជាក់ការបញ្ជាទិញនេះ?'),
              message: s.t('Stock is taken out and the invoice is issued.', 'ស្តុកនឹងត្រូវកាត់ ហើយវិក្កយបត្រនឹងចេញ។'),
              confirmLabel: s.t('Confirm', 'បញ្ជាក់'),
            );
            if (ok && context.mounted && await runAction(context, () => actions.confirm(id), success: s.t('Order confirmed', 'បានបញ្ជាក់'))) onDone();
          },
        ),
      if (balance > 0.009)
        _ActionButton(
          icon: Icons.payments_outlined,
          label: s.t('Record payment', 'កត់ត្រាការបង់ប្រាក់'),
          color: NexoraColors.success,
          onTap: () async {
            final done = await showModalBottomSheet<bool>(
              context: context,
              isScrollControlled: true,
              showDragHandle: true,
              builder: (_) => OrderPaymentSheet(orderId: id, balance: balance, currency: currency),
            );
            if (done == true) onDone();
          },
        ),
      if (balance > 0.009)
        _ActionButton(
          icon: Icons.link,
          label: s.t('Copy pay link', 'ចម្លងតំណបង់ប្រាក់'),
          color: NexoraColors.accentPurple,
          onTap: () async {
            String url = '';
            final ok = await runAction(context, () async => url = await actions.paymentLink(id));
            if (!ok || url.isEmpty) return;
            await Clipboard.setData(ClipboardData(text: url));
            if (context.mounted) showSnack(context, s.t('Pay link copied. Paste it to the customer.', 'បានចម្លងតំណ។ ផ្ញើទៅអតិថិជន។'));
          },
        ),
      for (final st in next.where((n) => n != 'CANCELLED' && n != 'CONFIRMED'))
        _ActionButton(
          icon: switch (st) {
            'SENT' => Icons.local_shipping_outlined,
            'RECEIVED' => Icons.inventory_outlined,
            'NOT_RECEIVED' => Icons.report_gmailerrorred,
            'COMPLETED' => Icons.task_alt,
            _ => Icons.arrow_forward,
          },
          label: switch (st) {
            'SENT' => s.t('Mark sent', 'បានផ្ញើ'),
            'RECEIVED' => s.t('Customer received', 'អតិថិជនបានទទួល'),
            'NOT_RECEIVED' => s.t('Not received', 'មិនបានទទួល'),
            'COMPLETED' => s.t('Complete', 'បញ្ចប់'),
            _ => humanize(st),
          },
          color: statusColor(st),
          onTap: () async {
            String? source;
            if (st == 'RECEIVED') {
              source = await _pickSource(context, s);
              if (source == null) return;
            }
            if (context.mounted && await runAction(context, () => actions.setStatus(id, st, source: source), success: humanize(st))) onDone();
          },
        ),
      // Sellers cancel orders nobody paid for or received yet; after that a sales manager decides (server rule too).
      if (next.contains('CANCELLED') && (canApprove || !moneyOrGoodsMoved))
        _ActionButton(
          icon: Icons.cancel_outlined,
          label: s.t('Cancel order', 'លុបចោល'),
          color: NexoraColors.danger,
          onTap: () async {
            final reason = await _askReason(context, s);
            if (reason == null || !context.mounted) return;
            if (await runAction(context, () => actions.cancel(id, reason), success: s.t('Order cancelled', 'បានលុបចោល'))) onDone();
          },
        ),
    ];

    if (buttons.isEmpty) {
      return Text(s.t('Nothing left to do on this order.', 'មិនមានអ្វីត្រូវធ្វើទៀតទេ។'), style: const TextStyle(color: NexoraColors.mutedText));
    }
    return Wrap(spacing: 8, runSpacing: 8, children: buttons);
  }

  static Future<String?> _pickSource(BuildContext context, AppStrings s) {
    return showModalBottomSheet<String>(
      context: context,
      showDragHandle: true,
      builder: (ctx) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: Text(s.t('How did the customer confirm?', 'អតិថិជនបញ្ជាក់តាមរបៀបណា?'), style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 16)),
            ),
            for (final src in confirmationSources)
              ListTile(title: Text(humanize(src)), onTap: () => Navigator.pop(ctx, src)),
          ],
        ),
      ),
    );
  }

  static Future<String?> _askReason(BuildContext context, AppStrings s) {
    final ctrl = TextEditingController();
    return showDialog<String>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setState) => AlertDialog(
          title: Text(s.t('Cancel this order?', 'លុបចោលការបញ្ជាទិញ?')),
          content: TextField(
            controller: ctrl,
            autofocus: true,
            onChanged: (_) => setState(() {}),
            decoration: InputDecoration(hintText: s.t('Reason (at least 3 letters)', 'មូលហេតុ')),
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx), child: Text(s.t('Keep order', 'រក្សាទុក'))),
            FilledButton(
              style: FilledButton.styleFrom(minimumSize: const Size(96, 42), backgroundColor: NexoraColors.danger),
              onPressed: ctrl.text.trim().length >= 3 ? () => Navigator.pop(ctx, ctrl.text.trim()) : null,
              child: Text(s.t('Cancel order', 'លុបចោល')),
            ),
          ],
        ),
      ),
    );
  }
}

class _ActionButton extends StatelessWidget {
  final IconData icon;
  final String label;
  final Color color;
  final VoidCallback onTap;
  const _ActionButton({required this.icon, required this.label, required this.color, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return OutlinedButton.icon(
      style: OutlinedButton.styleFrom(
        foregroundColor: color,
        side: BorderSide(color: color.withValues(alpha: 0.5)),
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
      ),
      onPressed: onTap,
      icon: Icon(icon, size: 18),
      label: Text(label),
    );
  }
}

class OrderPaymentSheet extends ConsumerStatefulWidget {
  final String orderId;
  final double balance;
  final String currency;
  const OrderPaymentSheet({super.key, required this.orderId, required this.balance, required this.currency});

  @override
  ConsumerState<OrderPaymentSheet> createState() => _OrderPaymentSheetState();
}

class _OrderPaymentSheetState extends ConsumerState<OrderPaymentSheet> {
  late final TextEditingController _amount = TextEditingController(text: widget.balance.toStringAsFixed(widget.currency == 'KHR' ? 0 : 2));
  final _reference = TextEditingController();
  final String _key = OrderActions.newKey();
  String _method = 'CASH';
  bool _saving = false;

  @override
  void dispose() {
    _amount.dispose();
    _reference.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    final s = AppStrings.of(ref);
    final amount = double.tryParse(_amount.text.trim()) ?? 0;
    if (amount <= 0) {
      showSnack(context, s.t('Enter an amount', 'បញ្ចូលចំនួនទឹកប្រាក់'), error: true);
      return;
    }
    if (amount > widget.balance + 0.009) {
      showSnack(context, s.t('More than what is owed (${fmtMoney(widget.balance, widget.currency)})', 'លើសចំនួនជំពាក់'), error: true);
      return;
    }
    setState(() => _saving = true);
    final ok = await runAction(
      context,
      () => ref.read(orderActionsProvider).recordPayment(widget.orderId, amount: amount, method: _method, reference: _reference.text.trim(), key: _key),
      success: s.t('Payment recorded', 'បានកត់ត្រាការបង់ប្រាក់'),
    );
    if (!mounted) return;
    setState(() => _saving = false);
    if (ok) Navigator.pop(context, true);
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    return Padding(
      padding: EdgeInsets.fromLTRB(16, 0, 16, MediaQuery.of(context).viewInsets.bottom + 16),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(s.t('Record payment', 'កត់ត្រាការបង់ប្រាក់'), style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
          Text('${s.t('Owed', 'ជំពាក់')}: ${fmtMoney(widget.balance, widget.currency)}', style: const TextStyle(color: NexoraColors.mutedText)),
          const SizedBox(height: 14),
          TextField(
            controller: _amount,
            keyboardType: const TextInputType.numberWithOptions(decimal: true),
            decoration: InputDecoration(labelText: s.t('Amount (${widget.currency})', 'ចំនួន (${widget.currency})'), prefixIcon: const Icon(Icons.attach_money)),
          ),
          const SizedBox(height: 12),
          Wrap(
            spacing: 6,
            children: [
              for (final m in paymentMethods)
                ChoiceChip(label: Text(humanize(m)), selected: _method == m, onSelected: (_) => setState(() => _method = m)),
            ],
          ),
          const SizedBox(height: 12),
          TextField(
            controller: _reference,
            decoration: InputDecoration(labelText: s.t('Reference (optional)', 'លេខយោង (ស្រេចចិត្ត)'), prefixIcon: const Icon(Icons.tag)),
          ),
          const SizedBox(height: 16),
          FilledButton.icon(
            onPressed: _saving ? null : _save,
            icon: _saving ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)) : const Icon(Icons.check),
            label: Text(s.t('Save payment', 'រក្សាទុក')),
          ),
        ],
      ),
    );
  }
}
