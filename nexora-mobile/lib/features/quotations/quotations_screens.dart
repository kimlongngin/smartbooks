import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:uuid/uuid.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/network/api_client.dart';
import '../../core/theme/app_theme.dart';
import '../../core/widgets/pdf_view.dart';
import '../../core/widgets/ui.dart';
import '../auth/presentation/auth_provider.dart';

/// Quotations on the phone: every quote by step (Draft → Sent → Waiting for sale → Sold → Closed), share the link,
/// "Make the sale" (confirm the order the customer's online acceptance made, take a deposit or full payment),
/// collect the balance later, and open the PDF. New quotations are made on the web.

final quotationsProvider = FutureProvider.autoDispose.family<Map<String, dynamic>, String>((ref, step) {
  return scopedApi(ref).getJson('/commerce/quotations', queryParameters: step == 'ALL' ? null : {'step': step});
});

final quotationDetailProvider = FutureProvider.autoDispose.family<Map<String, dynamic>, String>((ref, id) {
  return scopedApi(ref).getJson('/commerce/quotations/$id');
});

const _steps = ['ALL', 'WAITING', 'SENT', 'DRAFT', 'SOLD', 'CLOSED'];

String stepLabel(AppStrings s, String step) => switch (step) {
      'ALL' => s.t('All', 'ទាំងអស់'),
      'DRAFT' => s.t('Draft', 'ព្រាង'),
      'SENT' => s.t('Sent', 'បានផ្ញើ'),
      'WAITING' => s.t('Waiting for sale', 'រង់ចាំលក់'),
      'SOLD' => s.t('Sold', 'បានលក់'),
      'CLOSED' => s.t('Closed', 'បានបិទ'),
      _ => humanize(step),
    };

Color stepColor(String step) => switch (step) {
      'DRAFT' => NexoraColors.mutedText,
      'SENT' => NexoraColors.primaryBlue,
      'WAITING' => NexoraColors.warning,
      'SOLD' => NexoraColors.success,
      _ => NexoraColors.mutedText,
    };

IconData stepIcon(String step) => switch (step) {
      'DRAFT' => Icons.edit_note,
      'SENT' => Icons.send_outlined,
      'WAITING' => Icons.hourglass_top,
      'SOLD' => Icons.task_alt,
      _ => Icons.block,
    };

/// One line saying where the quotation stands and what to do next.
String quoteHint(AppStrings s, Map<String, dynamic> q) {
  final step = q.str('step');
  final cur = q.str('currency');
  final online = q.obj('online');
  final order = q.objOrNull('order');
  switch (step) {
    case 'DRAFT':
      return s.t('Not sent yet: share the link with the customer.', 'មិនទាន់ផ្ញើ៖ ចែករំលែកតំណទៅអតិថិជន។');
    case 'SENT':
      if (q.flag('isExpired')) return s.t('Validity date passed: revise it.', 'ផុតសុពលភាព៖ សូមកែកំណែថ្មី។');
      final change = online.objOrNull('changeRequest');
      if (change != null) return '${s.t('Customer asked for changes', 'អតិថិជនស្នើកែ')}: “${change.str('comment')}”';
      final viewed = online.date('viewedAt');
      if (viewed != null) return '${s.t('Customer opened it', 'អតិថិជនបានបើកមើល')} ${fmtAgo(viewed)}';
      return s.t('Waiting for the customer to answer.', 'រង់ចាំអតិថិជនឆ្លើយ។');
    case 'WAITING':
      final acc = online.objOrNull('accepted');
      final who = acc != null ? '${s.t('Accepted online by', 'យល់ព្រមតាមអនឡាញដោយ')} ${acc.str('name')}' : s.t('Customer accepted', 'អតិថិជនបានយល់ព្រម');
      return '$who · ${order != null ? '${s.t('confirm', 'បញ្ជាក់')} ${order.str('orderNumber')}' : s.t('make the sale', 'ធ្វើការលក់')}';
    case 'SOLD':
      if (order == null) return '';
      return order.dbl('balance') > 0.009
          ? '${order.str('orderNumber')} · ${s.t('owes', 'នៅជំពាក់')} ${fmtMoney(order.dbl('balance'), cur)}'
          : '${order.str('orderNumber')} · ${s.t('paid in full', 'បង់គ្រប់')}';
    default:
      if (q.str('status') == 'REJECTED') {
        return '${s.t('Rejected', 'បានបដិសេធ')}${q.str('rejectReason').isNotEmpty ? ': ${q.str('rejectReason')}' : ''}';
      }
      if (order != null && order.str('status') == 'CANCELLED') return '${s.t('Order cancelled', 'ការបញ្ជាទិញត្រូវបានលុប')} ${order.str('orderNumber')}';
      return s.t('Replaced or expired', 'ត្រូវបានជំនួស ឬផុតកំណត់');
  }
}

// ───────────────────────── List ─────────────────────────

class QuotationsScreen extends ConsumerStatefulWidget {
  const QuotationsScreen({super.key});

  @override
  ConsumerState<QuotationsScreen> createState() => _QuotationsScreenState();
}

class _QuotationsScreenState extends ConsumerState<QuotationsScreen> {
  String _step = 'ALL';

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final async = ref.watch(quotationsProvider(_step));
    final counts = async.valueOrNull?.obj('counts') ?? const <String, dynamic>{};
    return Scaffold(
      appBar: AppBar(title: Text(s.t('Quotations', 'សម្រង់តម្លៃ'))),
      body: Column(
        children: [
          SizedBox(
            height: 52,
            child: ListView(
              scrollDirection: Axis.horizontal,
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
              children: [
                for (final st in _steps)
                  Padding(
                    padding: const EdgeInsets.only(right: 6),
                    child: ChoiceChip(
                      key: Key('quote-step-$st'),
                      selected: _step == st,
                      onSelected: (_) => setState(() => _step = st),
                      avatar: st == 'WAITING' && (counts['WAITING'] ?? 0) > 0 ? const Icon(Icons.circle, size: 10, color: NexoraColors.warning) : null,
                      label: Text(st == 'ALL' ? stepLabel(s, st) : '${stepLabel(s, st)} ${counts[st] ?? ''}'.trim()),
                    ),
                  ),
              ],
            ),
          ),
          Expanded(
            child: RefreshIndicator(
              onRefresh: () => ref.refresh(quotationsProvider(_step).future),
              child: AsyncView(
                value: async,
                onRetry: () => ref.invalidate(quotationsProvider(_step)),
                builder: (data) {
                  final items = data.list('items');
                  if (items.isEmpty) {
                    return ListView(children: [
                      EmptyState(
                        icon: Icons.request_quote_outlined,
                        title: _step == 'ALL' ? s.t('No quotations yet', 'មិនទាន់មានសម្រង់តម្លៃ') : s.t('Nothing at this step', 'គ្មាននៅជំហាននេះ'),
                        message: s.t('Make quotations on the web. When a customer accepts, it shows here as "Waiting for sale".',
                            'បង្កើតសម្រង់តម្លៃនៅលើវេប។ ពេលអតិថិជនយល់ព្រម វានឹងបង្ហាញនៅទីនេះជា "រង់ចាំលក់"។'),
                      ),
                    ]);
                  }
                  final totals = data.obj('totals');
                  return ListView(
                    padding: const EdgeInsets.fromLTRB(12, 0, 12, 24),
                    children: [
                      if (totals.dbl('waiting') > 0 || totals.dbl('sent') > 0)
                        Padding(
                          padding: const EdgeInsets.only(bottom: 8),
                          child: Row(children: [
                            if (totals.dbl('waiting') > 0)
                              Expanded(child: StatCard(label: s.t('Waiting for sale', 'រង់ចាំលក់'), value: fmtMoney(totals.dbl('waiting')), icon: Icons.hourglass_top, color: NexoraColors.warning)),
                            if (totals.dbl('waiting') > 0 && totals.dbl('sent') > 0) const SizedBox(width: 8),
                            if (totals.dbl('sent') > 0)
                              Expanded(child: StatCard(label: s.t('Out with customers', 'នៅអតិថិជន'), value: fmtMoney(totals.dbl('sent')), icon: Icons.send_outlined, color: NexoraColors.primaryBlue)),
                          ]),
                        ),
                      for (final q in items) _QuoteCard(q: q),
                    ],
                  );
                },
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _QuoteCard extends ConsumerWidget {
  final Map<String, dynamic> q;
  const _QuoteCard({required this.q});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final step = q.str('step');
    final customer = q.objOrNull('customer');
    final items = q.list('items');
    return Card(
      margin: const EdgeInsets.only(bottom: 8),
      shape: step == 'WAITING'
          ? RoundedRectangleBorder(borderRadius: BorderRadius.circular(14), side: const BorderSide(color: NexoraColors.warning, width: 1.2))
          : null,
      child: InkWell(
        borderRadius: BorderRadius.circular(14),
        onTap: () => context.push('/quotations/${q.str('id')}'),
        child: Padding(
          padding: const EdgeInsets.all(14),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(children: [
                Text(q.str('quoteNumber'), style: const TextStyle(fontWeight: FontWeight.w800)),
                const SizedBox(width: 8),
                StatusPill(stepLabel(s, step), color: stepColor(step), icon: stepIcon(step)),
                const Spacer(),
                Text(fmtMoney(q.dbl('grandTotal'), q.str('currency')), style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 16)),
              ]),
              const SizedBox(height: 6),
              Text(customer?.str('name') ?? s.t('No customer', 'គ្មានអតិថិជន'), style: const TextStyle(fontWeight: FontWeight.w600)),
              Text(
                items.map((i) => '${i.integer('quantity')}× ${i.str('name')}').join(', '),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(fontSize: 12.5, color: NexoraColors.mutedText),
              ),
              const SizedBox(height: 6),
              Text(
                quoteHint(s, q),
                style: TextStyle(
                  fontSize: 12.5,
                  fontWeight: FontWeight.w600,
                  color: step == 'WAITING' || (step == 'SOLD' && (q.objOrNull('order')?.dbl('balance') ?? 0) > 0.009)
                      ? NexoraColors.warning
                      : step == 'SOLD'
                          ? NexoraColors.success
                          : NexoraColors.mutedText,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

// ───────────────────────── Detail ─────────────────────────

class QuotationDetailScreen extends ConsumerWidget {
  final String id;
  const QuotationDetailScreen({super.key, required this.id});

  void _refresh(WidgetRef ref) {
    ref.invalidate(quotationDetailProvider(id));
    ref.invalidate(quotationsProvider);
  }

  Future<void> _share(BuildContext context, WidgetRef ref, Map<String, dynamic> q) async {
    final s = AppStrings.of(ref);
    String? url;
    final ok = await runAction(context, () async {
      final r = await ref.read(apiClientProvider).postJson('/commerce/quotations/$id/share-link', data: {});
      url = r.str('shareUrl');
    });
    _refresh(ref);
    if (!ok || url == null || !context.mounted) return;
    final message = '${s.t('Quotation', 'សម្រង់តម្លៃ')} ${q.str('quoteNumber')} (${fmtMoney(q.dbl('grandTotal'), q.str('currency'))}): $url';
    await Clipboard.setData(ClipboardData(text: message));
    if (!context.mounted) return;
    await showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(s.t('Link copied', 'បានចម្លងតំណ')),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(s.t('Paste it in Telegram, Messenger or SMS. The customer can accept it online; it then shows as "Waiting for sale".',
                'បិទភ្ជាប់ក្នុង Telegram, Messenger ឬ SMS។ អតិថិជនអាចយល់ព្រមតាមអនឡាញ។')),
            const SizedBox(height: 10),
            SelectableText(url!, style: const TextStyle(fontSize: 12.5, color: NexoraColors.primaryBlue)),
          ],
        ),
        actions: [FilledButton(onPressed: () => Navigator.pop(ctx), child: Text(s.t('Done', 'រួចរាល់')))],
      ),
    );
  }

  Future<void> _post(BuildContext context, WidgetRef ref, String path, String success, {Map<String, dynamic>? data}) async {
    await runAction(context, () => ref.read(apiClientProvider).postJson(path, data: data ?? {}), success: success);
    _refresh(ref);
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final async = ref.watch(quotationDetailProvider(id));
    return Scaffold(
      appBar: AppBar(title: Text(async.valueOrNull?.obj('quotation').str('quoteNumber') ?? s.t('Quotation', 'សម្រង់តម្លៃ'))),
      body: RefreshIndicator(
        onRefresh: () => ref.refresh(quotationDetailProvider(id).future),
        child: AsyncView(
          value: async,
          onRetry: () => ref.invalidate(quotationDetailProvider(id)),
          builder: (data) {
            final q = data.obj('quotation');
            final step = q.str('step');
            final cur = q.str('currency');
            final customer = q.objOrNull('customer');
            final order = q.objOrNull('order');
            final payments = data.list('payments');
            final activities = data.list('activities');
            final balance = order?.dbl('balance') ?? 0;
            final open = (step == 'DRAFT' || step == 'SENT') && !q.flag('isExpired');
            return ListView(
              padding: const EdgeInsets.all(16),
              children: [
                Row(children: [
                  StatusPill(stepLabel(s, step), color: stepColor(step), icon: stepIcon(step)),
                  const Spacer(),
                  Text(fmtMoney(q.dbl('grandTotal'), cur), style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w800)),
                ]),
                const SizedBox(height: 8),
                Text(customer?.str('name') ?? '—', style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w700)),
                if ((customer?.str('phone') ?? '').isNotEmpty) Text(customer!.str('phone'), style: const TextStyle(color: NexoraColors.mutedText)),
                const SizedBox(height: 6),
                Text(quoteHint(s, q), style: TextStyle(fontWeight: FontWeight.w600, color: stepColor(step))),
                const SizedBox(height: 14),

                // Main action for this step.
                if (step == 'WAITING')
                  FilledButton.icon(
                    key: const Key('quote-sell'),
                    style: FilledButton.styleFrom(backgroundColor: NexoraColors.success, minimumSize: const Size.fromHeight(50)),
                    onPressed: () => _openSell(context, ref, q),
                    icon: const Icon(Icons.point_of_sale),
                    label: Text(s.t('Make the sale', 'ធ្វើការលក់')),
                  ),
                if (step == 'SOLD' && balance > 0.009)
                  FilledButton.icon(
                    key: const Key('quote-collect'),
                    style: FilledButton.styleFrom(backgroundColor: NexoraColors.success, minimumSize: const Size.fromHeight(50)),
                    onPressed: () => _openSell(context, ref, q),
                    icon: const Icon(Icons.payments_outlined),
                    label: Text('${s.t('Collect', 'ទទួល')} ${fmtMoney(balance, cur)}'),
                  ),
                if (open) ...[
                  FilledButton.icon(
                    key: const Key('quote-share'),
                    style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(48)),
                    onPressed: () => _share(context, ref, q),
                    icon: const Icon(Icons.share_outlined),
                    label: Text(q.flag('hasShareLink') ? s.t('Copy a new share link', 'ចម្លងតំណថ្មី') : s.t('Share link with customer', 'ចែករំលែកតំណទៅអតិថិជន')),
                  ),
                  const SizedBox(height: 8),
                  OutlinedButton.icon(
                    style: OutlinedButton.styleFrom(minimumSize: const Size.fromHeight(46)),
                    onPressed: () => _openSell(context, ref, q),
                    icon: const Icon(Icons.handshake_outlined),
                    label: Text(s.t('Customer accepted: make the sale', 'អតិថិជនយល់ព្រម៖ ធ្វើការលក់')),
                  ),
                ],
                const SizedBox(height: 8),
                Wrap(spacing: 8, runSpacing: 8, children: [
                  OutlinedButton.icon(
                    onPressed: () => openPdf(context, title: q.str('quoteNumber'), path: '/commerce/quotations/$id/pdf', fileName: 'Quotation-${q.str('quoteNumber')}'),
                    icon: const Icon(Icons.picture_as_pdf_outlined, size: 18),
                    label: const Text('PDF'),
                  ),
                  if (step == 'DRAFT')
                    OutlinedButton.icon(
                      onPressed: () => _post(context, ref, '/commerce/quotations/$id/send', s.t('Marked as sent', 'បានសម្គាល់ថាបានផ្ញើ')),
                      icon: const Icon(Icons.send_outlined, size: 18),
                      label: Text(s.t('Mark sent', 'សម្គាល់ថាបានផ្ញើ')),
                    ),
                  if (order != null)
                    OutlinedButton.icon(
                      onPressed: () => context.push('/orders/${order.str('id')}'),
                      icon: const Icon(Icons.receipt_long_outlined, size: 18),
                      label: Text(order.str('orderNumber')),
                    ),
                  if (step == 'SENT' || step == 'CLOSED' || (step == 'WAITING' && order == null))
                    OutlinedButton.icon(
                      onPressed: () => _post(context, ref, '/commerce/quotations/$id/revise',
                          s.t('New version made: edit it on the web', 'បានបង្កើតកំណែថ្មី៖ កែនៅលើវេប')),
                      icon: const Icon(Icons.content_copy, size: 18),
                      label: Text(s.t('Revise', 'កែកំណែថ្មី')),
                    ),
                  if (step == 'SENT' || (step == 'WAITING' && order == null))
                    OutlinedButton.icon(
                      style: OutlinedButton.styleFrom(foregroundColor: NexoraColors.danger),
                      onPressed: () async {
                        final reason = await _askReason(context, s);
                        if (reason == null || !context.mounted) return;
                        await _post(context, ref, '/commerce/quotations/$id/reject', s.t('Marked as rejected', 'បានសម្គាល់ថាបដិសេធ'),
                            data: {'reason': reason.isEmpty ? null : reason});
                      },
                      icon: const Icon(Icons.close, size: 18),
                      label: Text(s.t('Rejected', 'បដិសេធ')),
                    ),
                ]),

                SectionTitle(s.t('Items', 'ទំនិញ')),
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(14),
                    child: Column(children: [
                      for (final i in q.list('items'))
                        InfoRow('${i.integer('quantity')} × ${i.str('name')}', fmtMoney(i.dbl('lineTotal') > 0 ? i.dbl('lineTotal') : i.integer('quantity') * i.dbl('unitPrice'), cur)),
                      const Divider(),
                      InfoRow(s.t('Subtotal', 'សរុបរង'), fmtMoney(q.dbl('subtotal'), cur)),
                      if (q.dbl('taxAmount') > 0) InfoRow('VAT ${q.dbl('taxRatePct').toStringAsFixed(0)}%', fmtMoney(q.dbl('taxAmount'), cur)),
                      InfoRow(s.t('Total', 'សរុប'), fmtMoney(q.dbl('grandTotal'), cur), bold: true),
                      if (q.date('validUntil') != null && step != 'SOLD') InfoRow(s.t('Valid until', 'សុពលភាពដល់'), fmtDate(q.date('validUntil'))),
                    ]),
                  ),
                ),
                if (q.str('notes').isNotEmpty) ...[
                  SectionTitle(s.t('Note', 'កំណត់សម្គាល់')),
                  Card(child: Padding(padding: const EdgeInsets.all(14), child: Text(q.str('notes')))),
                ],
                if (order != null) ...[
                  SectionTitle(s.t('Sale', 'ការលក់')),
                  Card(
                    child: Padding(
                      padding: const EdgeInsets.all(14),
                      child: Column(children: [
                        InfoRow(s.t('Order', 'ការបញ្ជាទិញ'), '${order.str('orderNumber')} · ${humanize(order.str('status'))}'),
                        InfoRow(s.t('Paid', 'បានបង់'), fmtMoney(order.dbl('paidAmount'), cur), valueColor: NexoraColors.success),
                        InfoRow(s.t('Still owed', 'នៅជំពាក់'), fmtMoney(balance, cur), bold: true, valueColor: balance > 0.009 ? NexoraColors.warning : null),
                        for (final p in payments)
                          InfoRow('${fmtDateTime(p.date('createdAt'))} · ${humanize(p.str('method'))}', fmtMoney(p.dbl('amount'), cur)),
                      ]),
                    ),
                  ),
                ],
                if (activities.isNotEmpty) ...[
                  SectionTitle(s.t('History', 'ប្រវត្តិ')),
                  for (final a in activities)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 8),
                      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        Text(a.str('body'), style: const TextStyle(fontSize: 13)),
                        Text('${fmtDateTime(a.date('occurredAt'))}${a.str('actorName').isNotEmpty ? ' · ${a.str('actorName')}' : ''}',
                            style: const TextStyle(fontSize: 11.5, color: NexoraColors.mutedText)),
                      ]),
                    ),
                ],
              ],
            );
          },
        ),
      ),
    );
  }

  Future<void> _openSell(BuildContext context, WidgetRef ref, Map<String, dynamic> q) async {
    final done = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (_) => _SellSheet(q: q),
    );
    if (done == true) _refresh(ref);
  }

  Future<String?> _askReason(BuildContext context, AppStrings s) {
    final c = TextEditingController();
    return showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(s.t('Customer said no?', 'អតិថិជនបដិសេធ?')),
        content: TextField(controller: c, decoration: InputDecoration(labelText: s.t('Why? (optional)', 'ហេតុអ្វី? (ស្រេចចិត្ត)'))),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: Text(s.t('Cancel', 'បោះបង់'))),
          FilledButton(onPressed: () => Navigator.pop(ctx, c.text.trim()), child: Text(s.t('Mark rejected', 'សម្គាល់ថាបដិសេធ'))),
        ],
      ),
    );
  }
}

// ───────────────────────── Make the sale / collect ─────────────────────────

class _SellSheet extends ConsumerStatefulWidget {
  final Map<String, dynamic> q;
  const _SellSheet({required this.q});

  @override
  ConsumerState<_SellSheet> createState() => _SellSheetState();
}

class _SellSheetState extends ConsumerState<_SellSheet> {
  final _key = const Uuid().v4();
  late final bool _collecting = widget.q.str('step') == 'SOLD';
  late String _mode = _collecting ? 'FULL' : 'PERCENT';
  bool _confirm = true;
  bool _invoice = true;
  double _pct = 30;
  final _amount = TextEditingController();
  final _ref = TextEditingController();
  String _method = 'CASH';
  bool _busy = false;

  Map<String, dynamic>? get _order => widget.q.objOrNull('order');
  double get _total => _order?.dbl('grandTotal') ?? widget.q.dbl('grandTotal');
  double get _owed => _order != null ? _order!.dbl('balance') : widget.q.dbl('grandTotal');
  double get _payNow {
    final a = switch (_mode) {
      'FULL' => _owed,
      'PERCENT' => (_total * _pct).roundToDouble() / 100,
      'AMOUNT' => double.tryParse(_amount.text.trim()) ?? 0,
      _ => 0.0,
    };
    return a > _owed ? _owed : a;
  }

  @override
  void dispose() {
    _amount.dispose();
    _ref.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    final s = AppStrings.of(ref);
    setState(() => _busy = true);
    var msg = '';
    final ok = await runAction(context, () async {
      final r = await ref.read(apiClientProvider).postJson('/commerce/quotations/${widget.q.str('id')}/sell', data: {
        'confirm': _collecting ? true : _confirm,
        'generateInvoice': _invoice,
        'deposit': _mode == 'NONE'
            ? null
            : {
                'type': _mode,
                'value': _mode == 'PERCENT' ? _pct : (_mode == 'AMOUNT' ? (double.tryParse(_amount.text.trim()) ?? 0) : 0),
                'method': _method,
                'reference': _ref.text.trim().isEmpty ? null : _ref.text.trim(),
              },
        'idempotencyKey': _key,
      });
      final o = r.obj('order');
      final pay = r.objOrNull('payment');
      msg = '${o.str('orderNumber')} ${o.str('status') == 'CONFIRMED' ? s.t('confirmed', 'បានបញ្ជាក់') : s.t('saved as pending', 'រក្សាទុកជារង់ចាំ')}'
          '${pay != null ? ' · ${s.t('received', 'បានទទួល')} ${fmtMoney(pay.dbl('amount'), widget.q.str('currency'))}' : ''}';
    });
    if (!mounted) return;
    setState(() => _busy = false);
    if (ok) {
      showSnack(context, msg);
      Navigator.pop(context, true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final cur = widget.q.str('currency');
    final pending = _order == null || _order!.str('status') == 'PENDING';
    final modes = [
      if (!_collecting) ('NONE', s.t('Nothing yet', 'មិនទាន់')),
      ('PERCENT', s.t('Deposit %', 'ប្រាក់កក់ %')),
      ('AMOUNT', s.t('Deposit \$', 'ប្រាក់កក់ \$')),
      ('FULL', s.t('Full', 'ពេញ')),
    ];
    final payNow = _payNow;
    return Padding(
      padding: EdgeInsets.fromLTRB(20, 0, 20, MediaQuery.viewInsetsOf(context).bottom + 20),
      child: SingleChildScrollView(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              _collecting ? '${s.t('Collect payment', 'ទទួលការបង់ប្រាក់')} · ${_order?.str('orderNumber')}' : '${s.t('Make the sale', 'ធ្វើការលក់')} · ${widget.q.str('quoteNumber')}',
              style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800),
            ),
            const SizedBox(height: 8),
            InfoRow(s.t('Total', 'សរុប'), fmtMoney(_total, cur), bold: true),
            if (_order != null) InfoRow(s.t('Still owed', 'នៅជំពាក់'), fmtMoney(_owed, cur), valueColor: NexoraColors.warning),
            if (!_collecting && pending) ...[
              SwitchListTile(
                contentPadding: EdgeInsets.zero,
                value: _confirm,
                onChanged: (v) => setState(() => _confirm = v),
                title: Text(s.t('Confirm the order now', 'បញ្ជាក់ការបញ្ជាទិញឥឡូវ')),
                subtitle: Text(s.t('Takes the items out of stock', 'កាត់ស្តុក')),
              ),
              SwitchListTile(
                contentPadding: EdgeInsets.zero,
                value: _invoice && _confirm,
                onChanged: _confirm ? (v) => setState(() => _invoice = v) : null,
                title: Text(s.t('Issue the invoice', 'ចេញវិក្កយបត្រ')),
              ),
            ],
            const SizedBox(height: 6),
            Text(s.t('Payment now', 'ការបង់ប្រាក់ឥឡូវ'), style: const TextStyle(fontWeight: FontWeight.w700)),
            const SizedBox(height: 6),
            Wrap(spacing: 6, runSpacing: 6, children: [
              for (final m in modes) ChoiceChip(label: Text(m.$2), selected: _mode == m.$1, onSelected: (_) => setState(() => _mode = m.$1)),
            ]),
            if (_mode == 'PERCENT') ...[
              const SizedBox(height: 8),
              Wrap(spacing: 6, children: [
                for (final p in [20.0, 30.0, 50.0])
                  ChoiceChip(label: Text('${p.toStringAsFixed(0)}%'), selected: _pct == p, onSelected: (_) => setState(() => _pct = p)),
              ]),
            ],
            if (_mode == 'AMOUNT') ...[
              const SizedBox(height: 8),
              TextField(
                controller: _amount,
                keyboardType: const TextInputType.numberWithOptions(decimal: true),
                decoration: InputDecoration(labelText: s.t('Amount', 'ចំនួនទឹកប្រាក់'), prefixText: cur == 'KHR' ? '៛ ' : '\$ '),
                onChanged: (_) => setState(() {}),
              ),
            ],
            if (_mode != 'NONE') ...[
              const SizedBox(height: 10),
              Wrap(spacing: 6, runSpacing: 6, children: [
                for (final m in const [('CASH', 'Cash'), ('KHQR', 'KHQR'), ('BANK_TRANSFER', 'Bank'), ('CARD', 'Card')])
                  ChoiceChip(label: Text(m.$2), selected: _method == m.$1, onSelected: (_) => setState(() => _method = m.$1)),
              ]),
              const SizedBox(height: 8),
              TextField(controller: _ref, decoration: InputDecoration(labelText: s.t('Reference (optional)', 'លេខយោង (ស្រេចចិត្ត)'))),
            ],
            if (payNow > 0) ...[
              const SizedBox(height: 10),
              Text(
                '${s.t('Receive now', 'ទទួលឥឡូវ')} ${fmtMoney(payNow, cur)}'
                '${payNow < _owed - 0.009 ? ' · ${s.t('balance later', 'នៅសល់ពេលក្រោយ')} ${fmtMoney(_owed - payNow, cur)}' : ''}',
                style: const TextStyle(fontWeight: FontWeight.w600),
              ),
            ],
            const SizedBox(height: 16),
            FilledButton(
              key: const Key('quote-sell-submit'),
              style: FilledButton.styleFrom(backgroundColor: NexoraColors.success, minimumSize: const Size.fromHeight(50)),
              onPressed: _busy || (_mode == 'AMOUNT' && payNow <= 0) || (_collecting && payNow <= 0) ? null : _submit,
              child: _busy
                  ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                  : Text(_collecting
                      ? '${s.t('Record', 'កត់ត្រា')} ${fmtMoney(payNow, cur)}'
                      : (_confirm || !pending ? s.t('Confirm sale', 'បញ្ជាក់ការលក់') : s.t('Save as pending', 'រក្សាទុកជារង់ចាំ')) +
                          (payNow > 0 ? ' + ${fmtMoney(payNow, cur)}' : '')),
            ),
          ],
        ),
      ),
    );
  }
}
