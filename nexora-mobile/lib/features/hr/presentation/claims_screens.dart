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

/// Staff expense claims (money an employee spent for work), the manager's approval list, leave balance and
/// the team's who's-off calendar.

final myClaimsProvider = FutureProvider.autoDispose<Map<String, dynamic>>((ref) => scopedApi(ref).getJson('/ess/expense-claims'));
final teamClaimsProvider = FutureProvider.autoDispose.family<Map<String, dynamic>, String>((ref, status) {
  return scopedApi(ref).getJson('/ess/team/expense-claims', queryParameters: {'status': status == 'ALL' ? null : status});
});
final leaveBalanceProvider = FutureProvider.autoDispose<Map<String, dynamic>>((ref) => scopedApi(ref).getJson('/ess/leave-balance'));
final leaveCalendarProvider = FutureProvider.autoDispose.family<Map<String, dynamic>, String>((ref, month) {
  return scopedApi(ref).getJson('/ess/team/leave-calendar', queryParameters: {'month': month});
});

const claimCategories = ['TRAVEL', 'FUEL', 'MEALS', 'SUPPLIES', 'PHONE', 'OTHER'];

String claimCategoryName(AppStrings s, String c) => switch (c) {
      'TRAVEL' => s.t('Travel', 'ធ្វើដំណើរ'),
      'FUEL' => s.t('Fuel', 'សាំង'),
      'MEALS' => s.t('Meals', 'អាហារ'),
      'SUPPLIES' => s.t('Supplies', 'សម្ភារៈ'),
      'PHONE' => s.t('Phone & internet', 'ទូរស័ព្ទ និងអ៊ីនធឺណិត'),
      _ => s.t('Other', 'ផ្សេងៗ'),
    };

IconData claimCategoryIcon(String c) => switch (c) {
      'TRAVEL' => Icons.directions_car_outlined,
      'FUEL' => Icons.local_gas_station_outlined,
      'MEALS' => Icons.restaurant_outlined,
      'SUPPLIES' => Icons.inventory_2_outlined,
      'PHONE' => Icons.phone_iphone,
      _ => Icons.receipt_long_outlined,
    };

/// Where a claim stands, in words an employee understands.
(String, Color) claimState(AppStrings s, Map<String, dynamic> c) {
  switch (c.str('status')) {
    case 'PENDING':
      return (s.t('Waiting approval', 'រង់ចាំអនុម័ត'), NexoraColors.warning);
    case 'REJECTED':
      return (s.t('Rejected', 'បានបដិសេធ'), NexoraColors.danger);
    case 'PAID':
      return (s.t('Paid in cash', 'បានបង់ជាសាច់ប្រាក់'), NexoraColors.success);
    default:
      return c.flag('inPayroll')
          ? (s.t('Paid with salary', 'បានបង់ជាមួយប្រាក់ខែ'), NexoraColors.success)
          : (s.t('Approved · with ${c.str('periodKey')} salary', 'បានអនុម័ត · ជាមួយប្រាក់ខែ ${c.str('periodKey')}'), NexoraColors.primaryBlue);
  }
}

// ───────────────────────── My claims ─────────────────────────

class MyClaimsScreen extends ConsumerWidget {
  const MyClaimsScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final async = ref.watch(myClaimsProvider);
    final canClaim = async.valueOrNull?.flag('canClaim') ?? false;
    return Scaffold(
      appBar: AppBar(title: Text(s.t('My expense claims', 'ការទាមទារចំណាយរបស់ខ្ញុំ'))),
      floatingActionButton: canClaim
          ? FloatingActionButton.extended(
              key: const Key('claims-new'),
              onPressed: () async {
                final ok = await Navigator.of(context).push<bool>(MaterialPageRoute(builder: (_) => const NewClaimScreen()));
                if (ok == true) ref.invalidate(myClaimsProvider);
              },
              icon: const Icon(Icons.add),
              label: Text(s.t('New claim', 'ទាមទារថ្មី')),
            )
          : null,
      body: RefreshIndicator(
        onRefresh: () => ref.refresh(myClaimsProvider.future),
        child: AsyncView(
          value: async,
          onRetry: () => ref.invalidate(myClaimsProvider),
          builder: (data) {
            final items = data.list('items');
            final t = data.obj('totals');
            return ListView(
              padding: const EdgeInsets.fromLTRB(16, 16, 16, 96),
              children: [
                StatGrid(children: [
                  StatCard(label: s.t('Waiting', 'រង់ចាំ'), value: fmtMoney(t.dbl('waiting')), icon: Icons.hourglass_top, color: NexoraColors.warning),
                  StatCard(label: s.t('Approved, to be paid', 'អនុម័ត រង់ចាំបង់'), value: fmtMoney(t.dbl('approved')), icon: Icons.verified_outlined, color: NexoraColors.primaryBlue),
                ]),
                const SizedBox(height: 12),
                if (items.isEmpty)
                  EmptyState(
                    icon: Icons.receipt_long_outlined,
                    title: s.t('No claims yet', 'មិនទាន់មានការទាមទារ'),
                    message: s.t('Spent your own money for work? Take a photo of the receipt and claim it back.', 'បានចំណាយលុយខ្លួនឯងសម្រាប់ការងារ? ថតវិក្កយបត្រ ហើយទាមទារវិញ។'),
                  ),
                for (final c in items) _ClaimCard(claim: c, mine: true),
              ],
            );
          },
        ),
      ),
    );
  }
}

class _ClaimCard extends ConsumerWidget {
  final Map<String, dynamic> claim;
  final bool mine;
  final Widget? actions;
  const _ClaimCard({required this.claim, this.mine = false, this.actions});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final (label, color) = claimState(s, claim);
    final cat = claim.str('category');
    return Card(
      margin: const EdgeInsets.only(bottom: 8),
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            claim.strOrNull('receiptUrl') != null
                ? ReceiptThumb(url: claim.str('receiptUrl'), size: 52)
                : Container(
                    width: 52,
                    height: 52,
                    decoration: BoxDecoration(color: NexoraColors.primaryBlue.withValues(alpha: 0.08), borderRadius: BorderRadius.circular(10)),
                    child: Icon(claimCategoryIcon(cat), color: NexoraColors.primaryBlue),
                  ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(mine ? (claim.strOrNull('description') ?? claimCategoryName(s, cat)) : (claim.strOrNull('employeeName') ?? ''),
                    maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w700)),
                const SizedBox(height: 2),
                Text(
                  [
                    claimCategoryName(s, cat),
                    fmtDate(claim.date('expenseDate')),
                    if (claim.strOrNull('merchant') != null) claim.str('merchant'),
                    if (!mine && claim.strOrNull('description') != null) claim.str('description'),
                  ].join(' · '),
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(fontSize: 12, color: NexoraColors.mutedText),
                ),
                const SizedBox(height: 4),
                StatusPill(label, color: color),
                if (claim.str('status') == 'REJECTED' && claim.strOrNull('rejectReason') != null)
                  Padding(padding: const EdgeInsets.only(top: 4), child: Text(claim.str('rejectReason'), style: const TextStyle(fontSize: 12, color: NexoraColors.danger))),
              ]),
            ),
            const SizedBox(width: 8),
            Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
              Text(fmtMoney(claim.dbl('amountUsd')), style: const TextStyle(fontWeight: FontWeight.w800)),
              if (mine && claim.str('status') == 'PENDING')
                TextButton(
                  onPressed: () async {
                    final ok = await confirmDialog(context, title: s.t('Withdraw this claim?', 'ដកការទាមទារនេះ?'), confirmLabel: s.t('Withdraw', 'ដក'), danger: true);
                    if (!ok || !context.mounted) return;
                    final done = await runAction(context, () => ref.read(apiClientProvider).deleteJson('/ess/expense-claims/${claim.str('id')}'));
                    if (done) ref.invalidate(myClaimsProvider);
                  },
                  child: Text(s.t('Withdraw', 'ដក')),
                ),
            ]),
          ]),
          ?actions,
        ]),
      ),
    );
  }
}

class NewClaimScreen extends ConsumerStatefulWidget {
  const NewClaimScreen({super.key});

  @override
  ConsumerState<NewClaimScreen> createState() => _NewClaimScreenState();
}

class _NewClaimScreenState extends ConsumerState<NewClaimScreen> {
  final _amount = TextEditingController();
  final _merchant = TextEditingController();
  final _desc = TextEditingController();
  DateTime _date = DateTime.now();
  String _category = 'OTHER';
  ReceiptResult? _receipt;
  bool _reading = false;
  bool _saving = false;

  @override
  void dispose() {
    _amount.dispose();
    _merchant.dispose();
    _desc.dispose();
    super.dispose();
  }

  Future<void> _pick() async {
    setState(() => _reading = true);
    try {
      final r = await captureReceipt(context, ref);
      if (r == null || !mounted) return;
      final read = r.read;
      setState(() {
        _receipt = r;
        if (read != null) {
          if (read['totalUsd'] != null) _amount.text = read.dbl('totalUsd').toStringAsFixed(2);
          if (read.strOrNull('supplierName') != null) _merchant.text = read.str('supplierName');
          final d = read.date('date');
          if (d != null && d.isBefore(DateTime.now().add(const Duration(days: 1)))) _date = d;
          if (claimCategories.contains(read.str('claimCategory'))) _category = read.str('claimCategory');
        }
      });
    } catch (e) {
      if (mounted) showSnack(context, e.toString(), error: true);
    } finally {
      if (mounted) setState(() => _reading = false);
    }
  }

  Future<void> _save() async {
    final s = AppStrings.of(ref);
    final amount = double.tryParse(_amount.text.trim()) ?? 0;
    if (amount <= 0) return showSnack(context, s.t('Enter the amount', 'បញ្ចូលចំនួនទឹកប្រាក់'), error: true);
    if (_desc.text.trim().length < 2) return showSnack(context, s.t('Say what it was for', 'សូមបញ្ជាក់ថាសម្រាប់អ្វី'), error: true);
    setState(() => _saving = true);
    final d = _date;
    final ok = await runAction(
      context,
      () => ref.read(apiClientProvider).postJson('/ess/expense-claims', data: {
        'expenseDate': '${d.year}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}',
        'category': _category,
        'amountUsd': amount,
        'description': _desc.text.trim(),
        if (_merchant.text.trim().isNotEmpty) 'merchant': _merchant.text.trim(),
        if (_receipt != null) 'receiptUrl': _receipt!.url,
      }),
      success: s.t('Claim sent to your manager', 'បានផ្ញើការទាមទារទៅអ្នកគ្រប់គ្រង'),
    );
    if (!mounted) return;
    setState(() => _saving = false);
    if (ok) Navigator.pop(context, true);
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    return Scaffold(
      appBar: AppBar(title: Text(s.t('New expense claim', 'ទាមទារចំណាយថ្មី'))),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          ReceiptPickerBox(result: _receipt, busy: _reading, onPick: _pick, onRemove: () => setState(() => _receipt = null)),
          const SizedBox(height: 16),
          TextField(
            key: const Key('claim-amount'),
            controller: _amount,
            keyboardType: const TextInputType.numberWithOptions(decimal: true),
            inputFormatters: [FilteringTextInputFormatter.allow(RegExp(r'[0-9.]'))],
            decoration: InputDecoration(labelText: s.t('Amount (USD)', 'ចំនួន (USD)'), prefixText: '\$ '),
          ),
          const SizedBox(height: 12),
          TextField(
            key: const Key('claim-desc'),
            controller: _desc,
            maxLines: 2,
            decoration: InputDecoration(labelText: s.t('What was it for?', 'សម្រាប់អ្វី?'), hintText: s.t('e.g. Taxi to deliver order to customer', 'ឧ. តាក់ស៊ីដឹកទំនិញទៅអតិថិជន')),
          ),
          const SizedBox(height: 12),
          TextField(controller: _merchant, decoration: InputDecoration(labelText: s.t('Shop (optional)', 'ហាង (ស្រេចចិត្ត)'))),
          ListTile(
            contentPadding: EdgeInsets.zero,
            leading: const Icon(Icons.event_outlined),
            title: Text(s.t('Date spent', 'ថ្ងៃចំណាយ')),
            trailing: Text(fmtDate(_date), style: const TextStyle(fontWeight: FontWeight.w700)),
            onTap: () async {
              final d = await showDatePicker(context: context, initialDate: _date, firstDate: DateTime.now().subtract(const Duration(days: 120)), lastDate: DateTime.now());
              if (d != null) setState(() => _date = d);
            },
          ),
          SectionTitle(s.t('Type', 'ប្រភេទ')),
          Wrap(spacing: 8, runSpacing: 6, children: [
            for (final c in claimCategories)
              ChoiceChip(
                avatar: Icon(claimCategoryIcon(c), size: 16),
                label: Text(claimCategoryName(s, c)),
                selected: _category == c,
                onSelected: (_) => setState(() => _category = c),
              ),
          ]),
          const SizedBox(height: 20),
          Text(
            s.t('Your manager approves it. You get the money with your next salary, or in cash.', 'អ្នកគ្រប់គ្រងអនុម័ត។ អ្នកទទួលលុយជាមួយប្រាក់ខែបន្ទាប់ ឬជាសាច់ប្រាក់។'),
            style: const TextStyle(fontSize: 12.5, color: NexoraColors.mutedText),
          ),
          const SizedBox(height: 12),
          FilledButton.icon(
            key: const Key('claim-save'),
            onPressed: _saving || _reading ? null : _save,
            icon: const Icon(Icons.send),
            label: Text(_saving ? s.t('Sending…', 'កំពុងផ្ញើ…') : s.t('Send claim', 'ផ្ញើការទាមទារ')),
          ),
        ],
      ),
    );
  }
}

// ───────────────────────── Team claims (manager) ─────────────────────────

class TeamClaimsScreen extends ConsumerStatefulWidget {
  const TeamClaimsScreen({super.key});

  @override
  ConsumerState<TeamClaimsScreen> createState() => _TeamClaimsScreenState();
}

class _TeamClaimsScreenState extends ConsumerState<TeamClaimsScreen> {
  String _status = 'PENDING';

  Future<void> _decide(Map<String, dynamic> c, String nextPeriod) async {
    final s = AppStrings.of(ref);
    final choice = await showModalBottomSheet<String>(
      context: context,
      showDragHandle: true,
      builder: (ctx) => SafeArea(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Text('${c.str('employeeName')} · ${fmtMoney(c.dbl('amountUsd'))}', style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 16)),
          const SizedBox(height: 8),
          ListTile(
            leading: const Icon(Icons.account_balance_wallet_outlined, color: NexoraColors.primaryBlue),
            title: Text(s.t('Approve · pay with salary', 'អនុម័ត · បង់ជាមួយប្រាក់ខែ')),
            subtitle: Text(s.t('Added to the $nextPeriod payroll', 'បញ្ចូលក្នុងបញ្ជីប្រាក់ខែ $nextPeriod')),
            onTap: () => Navigator.pop(ctx, 'PAYROLL'),
          ),
          ListTile(
            leading: const Icon(Icons.payments_outlined, color: NexoraColors.success),
            title: Text(s.t('Approve · paid in cash now', 'អនុម័ត · បង់សាច់ប្រាក់ឥឡូវ')),
            subtitle: Text(s.t('You give the money from the cash box', 'អ្នកឲ្យលុយពីប្រអប់សាច់ប្រាក់')),
            onTap: () => Navigator.pop(ctx, 'CASH'),
          ),
          ListTile(
            leading: const Icon(Icons.close, color: NexoraColors.danger),
            title: Text(s.t('Reject', 'បដិសេធ')),
            onTap: () => Navigator.pop(ctx, 'REJECT'),
          ),
          const SizedBox(height: 8),
        ]),
      ),
    );
    if (choice == null || !mounted) return;
    String? reason;
    if (choice == 'REJECT') {
      final ctl = TextEditingController();
      reason = await showDialog<String>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text(s.t('Why reject?', 'ហេតុអ្វីបដិសេធ?')),
          content: TextField(controller: ctl, autofocus: true, maxLines: 2, decoration: InputDecoration(hintText: s.t('The employee sees this', 'បុគ្គលិកនឹងឃើញ'))),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx), child: Text(s.t('Cancel', 'បោះបង់'))),
            FilledButton(onPressed: () => Navigator.pop(ctx, ctl.text.trim()), child: Text(s.t('Reject', 'បដិសេធ'))),
          ],
        ),
      );
      ctl.dispose();
      if (reason == null || reason.isEmpty || !mounted) return;
    }
    final ok = await runAction(
      context,
      () => ref.read(apiClientProvider).postJson('/ess/team/expense-claims/${c.str('id')}/decide', data: {
        'decision': choice == 'REJECT' ? 'REJECT' : 'APPROVE',
        if (choice != 'REJECT') 'payVia': choice,
        'reason': ?reason,
      }),
      success: switch (choice) {
        'PAYROLL' => s.t('Approved — paid with salary', 'បានអនុម័ត — បង់ជាមួយប្រាក់ខែ'),
        'CASH' => s.t('Approved — marked paid in cash', 'បានអនុម័ត — បង់ជាសាច់ប្រាក់'),
        _ => s.t('Rejected', 'បានបដិសេធ'),
      },
    );
    if (ok) {
      for (final st in ['PENDING', 'ALL']) {
        ref.invalidate(teamClaimsProvider(st));
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final async = ref.watch(teamClaimsProvider(_status));
    return Scaffold(
      appBar: AppBar(
        title: Text(s.t('Staff expense claims', 'ការទាមទារចំណាយបុគ្គលិក')),
        bottom: PreferredSize(
          preferredSize: const Size.fromHeight(52),
          child: Padding(
            padding: const EdgeInsets.fromLTRB(12, 0, 12, 10),
            child: SizedBox(
              width: double.infinity,
              child: SegmentedButton<String>(
                showSelectedIcon: false,
                segments: [
                  ButtonSegment(value: 'PENDING', label: Text(s.t('To approve', 'ត្រូវអនុម័ត'))),
                  ButtonSegment(value: 'ALL', label: Text(s.t('All', 'ទាំងអស់'))),
                ],
                selected: {_status},
                onSelectionChanged: (v) => setState(() => _status = v.first),
              ),
            ),
          ),
        ),
      ),
      body: RefreshIndicator(
        onRefresh: () => ref.refresh(teamClaimsProvider(_status).future),
        child: AsyncView(
          value: async,
          onRetry: () => ref.invalidate(teamClaimsProvider(_status)),
          builder: (data) {
            final items = data.list('items');
            final w = data.obj('waiting');
            final next = data.str('nextPayrollPeriod');
            return ListView(
              padding: const EdgeInsets.all(16),
              children: [
                if (w.integer('count') > 0)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 12),
                    child: Text(s.t('${w.integer('count')} claims waiting · ${fmtMoney(w.dbl('amountUsd'))}', 'ការទាមទារ ${w.integer('count')} រង់ចាំ · ${fmtMoney(w.dbl('amountUsd'))}'),
                        style: const TextStyle(fontWeight: FontWeight.w700)),
                  ),
                if (items.isEmpty) EmptyState(icon: Icons.check_circle_outline, title: s.t('No claims to approve', 'គ្មានការទាមទារត្រូវអនុម័ត')),
                for (final c in items)
                  _ClaimCard(
                    claim: c,
                    actions: c.str('status') == 'PENDING'
                        ? Padding(
                            padding: const EdgeInsets.only(top: 8),
                            child: FilledButton.tonalIcon(
                              key: Key('claim-decide-${c.str('id')}'),
                              onPressed: () => _decide(c, next),
                              icon: const Icon(Icons.gavel, size: 18),
                              label: Text(s.t('Approve or reject', 'អនុម័ត ឬបដិសេធ')),
                            ),
                          )
                        : null,
                  ),
              ],
            );
          },
        ),
      ),
    );
  }
}

// ───────────────────────── Leave balance card ─────────────────────────

String leaveTypeName(AppStrings s, String t) => switch (t) {
      'ANNUAL' => s.t('Annual', 'ប្រចាំឆ្នាំ'),
      'SICK' => s.t('Sick', 'ឈឺ'),
      'SPECIAL' => s.t('Special', 'ពិសេស'),
      'MATERNITY' => s.t('Maternity', 'មាតុភាព'),
      'UNPAID' => s.t('Unpaid', 'គ្មានប្រាក់ខែ'),
      _ => humanize(t),
    };

class LeaveBalanceCard extends ConsumerWidget {
  const LeaveBalanceCard({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final data = ref.watch(leaveBalanceProvider).valueOrNull;
    if (data == null) return const SizedBox.shrink();
    final types = data.list('types');
    String n(double v) => v % 1 == 0 ? v.toInt().toString() : v.toStringAsFixed(1);
    return Card(
      margin: const EdgeInsets.only(bottom: 12),
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(s.t('Leave left in ${data.str('year')}', 'ច្បាប់នៅសល់ក្នុងឆ្នាំ ${data.str('year')}'), style: const TextStyle(fontWeight: FontWeight.w800)),
          const SizedBox(height: 10),
          for (final t in types) ...[
            Row(children: [
              Expanded(child: Text(leaveTypeName(s, t.str('type')), style: const TextStyle(fontWeight: FontWeight.w600))),
              if (t['left'] != null)
                Text('${n(t.dbl('left'))} ${s.t('days left', 'ថ្ងៃនៅសល់')}', style: const TextStyle(fontWeight: FontWeight.w800))
              else
                Text('${n(t.dbl('used'))} ${s.t('days used', 'ថ្ងៃបានប្រើ')}', style: const TextStyle(fontWeight: FontWeight.w700)),
            ]),
            if (t['entitlement'] != null && t.dbl('entitlement') > 0) ...[
              const SizedBox(height: 4),
              ClipRRect(
                borderRadius: BorderRadius.circular(6),
                child: LinearProgressIndicator(
                  minHeight: 7,
                  value: (t.dbl('left') / t.dbl('entitlement')).clamp(0.0, 1.0),
                  color: t.str('type') == 'SICK' ? NexoraColors.accentPurple : NexoraColors.success,
                  backgroundColor: NexoraColors.borderLight,
                ),
              ),
            ],
            Padding(
              padding: const EdgeInsets.only(top: 2, bottom: 8),
              child: Text(
                [
                  '${n(t.dbl('used'))} ${s.t('used', 'បានប្រើ')}',
                  if (t.dbl('pending') > 0) '${n(t.dbl('pending'))} ${s.t('waiting approval', 'រង់ចាំអនុម័ត')}',
                  if (t['entitlement'] != null) '${n(t.dbl('entitlement'))} ${s.t('a year', 'ក្នុងមួយឆ្នាំ')}',
                ].join(' · '),
                style: const TextStyle(fontSize: 12, color: NexoraColors.mutedText),
              ),
            ),
          ],
        ]),
      ),
    );
  }
}

// ───────────────────────── Team leave calendar ─────────────────────────

class LeaveCalendarScreen extends ConsumerStatefulWidget {
  const LeaveCalendarScreen({super.key});

  @override
  ConsumerState<LeaveCalendarScreen> createState() => _LeaveCalendarScreenState();
}

class _LeaveCalendarScreenState extends ConsumerState<LeaveCalendarScreen> {
  DateTime _month = DateTime(DateTime.now().year, DateTime.now().month);
  DateTime? _day = DateTime(DateTime.now().year, DateTime.now().month, DateTime.now().day);

  String get _key => '${_month.year}-${_month.month.toString().padLeft(2, '0')}';

  List<Map<String, dynamic>> _on(List<Map<String, dynamic>> items, DateTime d) {
    return items.where((i) {
      final a = DateTime.parse(i.str('startDate'));
      final b = DateTime.parse(i.str('endDate'));
      return !d.isBefore(DateTime(a.year, a.month, a.day)) && !d.isAfter(DateTime(b.year, b.month, b.day));
    }).toList();
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final async = ref.watch(leaveCalendarProvider(_key));
    return Scaffold(
      appBar: AppBar(
        title: Text(s.t("Who's off", 'អ្នកណាឈប់')),
        actions: [
          IconButton(onPressed: () => setState(() => _month = DateTime(_month.year, _month.month - 1)), icon: const Icon(Icons.chevron_left)),
          Center(child: Text(_key, style: const TextStyle(fontWeight: FontWeight.w700))),
          IconButton(onPressed: () => setState(() => _month = DateTime(_month.year, _month.month + 1)), icon: const Icon(Icons.chevron_right)),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: () => ref.refresh(leaveCalendarProvider(_key).future),
        child: AsyncView(
          value: async,
          onRetry: () => ref.invalidate(leaveCalendarProvider(_key)),
          builder: (data) {
            final items = data.list('items');
            final first = DateTime(_month.year, _month.month, 1);
            final daysIn = DateTime(_month.year, _month.month + 1, 0).day;
            final lead = first.weekday - 1; // Monday first
            final today = DateTime.now();
            final dayItems = _day != null && _day!.month == _month.month ? _on(items, _day!) : const <Map<String, dynamic>>[];
            const wd = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
            return ListView(
              padding: const EdgeInsets.all(16),
              children: [
                if (data.integer('offToday') > 0)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 10),
                    child: StatusPill(s.t('${data.integer('offToday')} off today', '${data.integer('offToday')} នាក់ឈប់ថ្ងៃនេះ'), color: NexoraColors.warning, icon: Icons.beach_access),
                  ),
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(10),
                    child: Column(children: [
                      Row(children: [for (final w in wd) Expanded(child: Center(child: Text(w, style: const TextStyle(fontSize: 12, color: NexoraColors.mutedText))))]),
                      const SizedBox(height: 6),
                      GridView.count(
                        crossAxisCount: 7,
                        shrinkWrap: true,
                        physics: const NeverScrollableScrollPhysics(),
                        children: [
                          for (var i = 0; i < lead; i++) const SizedBox.shrink(),
                          for (var d = 1; d <= daysIn; d++)
                            Builder(builder: (context) {
                              final date = DateTime(_month.year, _month.month, d);
                              final on = _on(items, date);
                              final approved = on.where((x) => x.str('status') == 'APPROVED').length;
                              final pending = on.length - approved;
                              final selected = _day != null && DateUtils.isSameDay(_day, date);
                              final isToday = DateUtils.isSameDay(today, date);
                              return InkWell(
                                borderRadius: BorderRadius.circular(10),
                                onTap: () => setState(() => _day = date),
                                child: Container(
                                  margin: const EdgeInsets.all(2),
                                  decoration: BoxDecoration(
                                    color: selected ? NexoraColors.primaryBlue.withValues(alpha: 0.12) : null,
                                    border: isToday ? Border.all(color: NexoraColors.primaryBlue) : null,
                                    borderRadius: BorderRadius.circular(10),
                                  ),
                                  child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
                                    Text('$d', style: TextStyle(fontWeight: selected ? FontWeight.w800 : FontWeight.w500)),
                                    const SizedBox(height: 2),
                                    Row(mainAxisAlignment: MainAxisAlignment.center, children: [
                                      if (approved > 0) _dot(NexoraColors.success, approved),
                                      if (pending > 0) _dot(NexoraColors.warning, pending),
                                    ]),
                                  ]),
                                ),
                              );
                            }),
                        ],
                      ),
                      const SizedBox(height: 6),
                      Row(mainAxisAlignment: MainAxisAlignment.center, children: [
                        _dot(NexoraColors.success, 1),
                        Text(' ${s.t('Off', 'ឈប់')}   ', style: const TextStyle(fontSize: 12)),
                        _dot(NexoraColors.warning, 1),
                        Text(' ${s.t('Asked, waiting', 'បានស្នើ រង់ចាំ')}', style: const TextStyle(fontSize: 12)),
                      ]),
                    ]),
                  ),
                ),
                if (_day != null && _day!.month == _month.month) ...[
                  SectionTitle(fmtDate(_day)),
                  if (dayItems.isEmpty) Text(s.t('Everyone is working.', 'គ្រប់គ្នាធ្វើការ។'), style: const TextStyle(color: NexoraColors.mutedText)),
                  for (final i in dayItems)
                    ActionTile(
                      icon: Icons.person_outline,
                      color: i.str('status') == 'APPROVED' ? NexoraColors.success : NexoraColors.warning,
                      title: i.str('employeeName'),
                      subtitle: [
                        leaveTypeName(s, i.str('leaveType')),
                        '${fmtDateShort(DateTime.parse(i.str('startDate')))} – ${fmtDateShort(DateTime.parse(i.str('endDate')))}',
                        i.str('status') == 'APPROVED' ? s.t('approved', 'បានអនុម័ត') : s.t('waiting', 'រង់ចាំ'),
                        if (i.strOrNull('department') != null) i.str('department'),
                      ].join(' · '),
                      onTap: i.str('status') == 'PENDING' ? () => context.go('/approvals') : null,
                    ),
                ],
              ],
            );
          },
        ),
      ),
    );
  }

  Widget _dot(Color c, int n) => Container(
        margin: const EdgeInsets.symmetric(horizontal: 1),
        width: n > 1 ? 12 : 6,
        height: 6,
        decoration: BoxDecoration(color: c, borderRadius: BorderRadius.circular(3)),
      );
}

/// Links at the top of the manager's approvals: staff claims waiting, who's off, payroll.
class TeamExtras extends ConsumerWidget {
  const TeamExtras({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final claims = ref.watch(teamClaimsProvider('PENDING'));
    final p = ref.watch(authProvider).bootstrap?.permissions;
    final waiting = claims.valueOrNull?.obj('waiting');
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      if (!claims.hasError)
        ActionTile(
          key: const Key('team-claims'),
          icon: Icons.receipt_long_outlined,
          color: (waiting?.integer('count') ?? 0) > 0 ? NexoraColors.warning : NexoraColors.primaryBlue,
          title: (waiting?.integer('count') ?? 0) > 0
              ? s.t('${waiting!.integer('count')} expense claims · ${fmtMoney(waiting.dbl('amountUsd'))}', 'ការទាមទារចំណាយ ${waiting.integer('count')} · ${fmtMoney(waiting.dbl('amountUsd'))}')
              : s.t('Staff expense claims', 'ការទាមទារចំណាយបុគ្គលិក'),
          subtitle: s.t('Approve: pay with salary or in cash', 'អនុម័ត៖ បង់ជាមួយប្រាក់ខែ ឬសាច់ប្រាក់'),
          onTap: () => context.push('/team/claims'),
        ),
      ActionTile(
        key: const Key('team-leave-calendar'),
        icon: Icons.calendar_month_outlined,
        color: NexoraColors.success,
        title: s.t("Who's off — leave calendar", 'អ្នកណាឈប់ — ប្រតិទិនច្បាប់'),
        subtitle: s.t('Approved and requested leave by day', 'ច្បាប់បានអនុម័ត និងស្នើតាមថ្ងៃ'),
        onTap: () => context.push('/team/leave'),
      ),
      if (p != null && p.isManager && p.canRead('payroll_hr'))
        ActionTile(
          key: const Key('team-payroll'),
          icon: Icons.payments_outlined,
          color: NexoraColors.accentPurple,
          title: s.t('Payroll', 'បញ្ជីប្រាក់ខែ'),
          subtitle: s.t('Check, approve and pay salaries', 'ពិនិត្យ អនុម័ត និងបង់ប្រាក់ខែ'),
          onTap: () => context.push('/payroll'),
        ),
    ]);
  }
}
