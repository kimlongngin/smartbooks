import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../../core/l10n/app_strings.dart';
import '../../../core/network/api_client.dart';
import '../../../core/theme/app_theme.dart';
import '../../../core/widgets/pdf_view.dart';
import '../../../core/widgets/ui.dart';
import '../../auth/presentation/auth_provider.dart';

/// Payroll on the phone: see each month's run, move it through HR review → finance review → approve → pay,
/// and open any employee's payslip. The same steps and checks as the web (another person must review or
/// approve what you prepared when there is more than one person).

final payrollRunsProvider = FutureProvider.autoDispose<Map<String, dynamic>>((ref) => scopedApi(ref).getJson('/payroll/runs'));

String payrollStatusName(AppStrings s, String st) => switch (st) {
      'DRAFT' => s.t('Draft', 'ព្រាង'),
      'HR_REVIEWED' => s.t('HR checked', 'HR បានពិនិត្យ'),
      'FINANCE_REVIEWED' => s.t('Finance checked', 'ហិរញ្ញវត្ថុបានពិនិត្យ'),
      'APPROVED' => s.t('Approved · to pay', 'អនុម័ត · ត្រូវបង់'),
      'PAID' => s.t('Paid', 'បានបង់'),
      'LOCKED' => s.t('Locked', 'បានចាក់សោ'),
      'REVERSED' => s.t('Reversed', 'បានត្រឡប់'),
      _ => humanize(st),
    };

Color payrollStatusColor(String st) => switch (st) {
      'DRAFT' || 'HR_REVIEWED' || 'FINANCE_REVIEWED' => NexoraColors.warning,
      'APPROVED' => NexoraColors.primaryBlue,
      'PAID' || 'LOCKED' => NexoraColors.success,
      _ => NexoraColors.mutedText,
    };

String _empName(Map<String, dynamic> e) => '${e.str('firstName')} ${e.str('lastName')}'.trim();

class PayrollRunsScreen extends ConsumerWidget {
  const PayrollRunsScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final async = ref.watch(payrollRunsProvider);
    return Scaffold(
      appBar: AppBar(title: Text(s.t('Payroll', 'បញ្ជីប្រាក់ខែ'))),
      body: RefreshIndicator(
        onRefresh: () => ref.refresh(payrollRunsProvider.future),
        child: AsyncView(
          value: async,
          onRetry: () => ref.invalidate(payrollRunsProvider),
          builder: (data) {
            final runs = data.list('items').where((r) => r.str('status') != 'REVERSED').toList();
            final toAct = runs.where((r) => !['PAID', 'LOCKED'].contains(r.str('status'))).toList();
            return ListView(
              padding: const EdgeInsets.all(16),
              children: [
                if (runs.isEmpty)
                  EmptyState(
                    icon: Icons.payments_outlined,
                    title: s.t('No payroll yet', 'មិនទាន់មានបញ្ជីប្រាក់ខែ'),
                    message: s.t('Prepare the month\'s payroll on the web (Payroll → Run payroll); approve and pay it here.', 'រៀបចំបញ្ជីប្រាក់ខែលើវេប ហើយអនុម័ត និងបង់នៅទីនេះ។'),
                  ),
                if (toAct.isNotEmpty) SectionTitle(s.t('Needs action', 'ត្រូវចាត់ការ')),
                for (final r in toAct) _RunTile(run: r),
                if (runs.length > toAct.length) SectionTitle(s.t('Done', 'រួចរាល់')),
                for (final r in runs.where((r) => !toAct.contains(r))) _RunTile(run: r),
              ],
            );
          },
        ),
      ),
    );
  }
}

class _RunTile extends ConsumerWidget {
  final Map<String, dynamic> run;
  const _RunTile({required this.run});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final st = run.str('status');
    return Card(
      margin: const EdgeInsets.only(bottom: 8),
      child: ListTile(
        onTap: () => context.push('/payroll/${run.str('id')}'),
        leading: CircleAvatar(
          backgroundColor: payrollStatusColor(st).withValues(alpha: 0.12),
          child: Icon(Icons.payments_outlined, color: payrollStatusColor(st)),
        ),
        title: Text('${run.str('periodKey')} · ${fmtMoney(run.dbl('totalNetUsd'))}', style: const TextStyle(fontWeight: FontWeight.w700)),
        subtitle: Text('${run.str('runNumber')} · ${run.integer('employeeCount')} ${s.t('staff', 'បុគ្គលិក')} · ${s.t('pay day', 'ថ្ងៃបើក')} ${fmtDate(run.date('payDate'))}'),
        trailing: StatusPill(payrollStatusName(s, st), color: payrollStatusColor(st)),
      ),
    );
  }
}

class PayrollRunScreen extends ConsumerWidget {
  final String id;
  const PayrollRunScreen({super.key, required this.id});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final async = ref.watch(payrollRunsProvider);
    return Scaffold(
      appBar: AppBar(title: Text(s.t('Payroll run', 'បញ្ជីប្រាក់ខែ'))),
      body: RefreshIndicator(
        onRefresh: () => ref.refresh(payrollRunsProvider.future),
        child: AsyncView(
          value: async,
          onRetry: () => ref.invalidate(payrollRunsProvider),
          builder: (data) {
            final run = data.list('items').where((r) => r.str('id') == id).firstOrNull;
            if (run == null) return EmptyState(icon: Icons.search_off, title: s.t('Payroll run not found', 'រកមិនឃើញ'));
            final st = run.str('status');
            final isAdmin = data.flag('isAdmin');
            final me = data.str('currentUserId');
            final items = run.list('items')..sort((a, b) => b.dbl('netSalaryUsd').compareTo(a.dbl('netSalaryUsd')));
            final api = ref.read(apiClientProvider);

            Future<void> step(String path, String done, {Map<String, dynamic>? body}) async {
              final ok = await runAction(context, () => api.postJson('/payroll/runs/$id/$path', data: body), success: done);
              if (ok) ref.invalidate(payrollRunsProvider);
            }

            final preparedByMe = run.strOrNull('preparedById') == me;
            final List<Widget> actions = [];
            if (st == 'DRAFT') {
              actions.add(OutlinedButton.icon(
                onPressed: () => step('hr-review', s.t('Marked as HR checked', 'HR បានពិនិត្យ')),
                icon: const Icon(Icons.badge_outlined),
                label: Text(s.t('HR checked', 'HR បានពិនិត្យ')),
              ));
            }
            if (st == 'DRAFT' || st == 'HR_REVIEWED') {
              actions.add(OutlinedButton.icon(
                onPressed: data.flag('enforceReviewSod') && preparedByMe
                    ? null
                    : () => step('review', s.t('Marked as finance checked', 'ហិរញ្ញវត្ថុបានពិនិត្យ')),
                icon: const Icon(Icons.fact_check_outlined),
                label: Text(s.t('Finance checked', 'ហិរញ្ញវត្ថុបានពិនិត្យ')),
              ));
            }
            if (isAdmin && ['DRAFT', 'HR_REVIEWED', 'FINANCE_REVIEWED'].contains(st)) {
              final blocked = data.flag('enforceApprovalSod') && preparedByMe;
              actions.add(FilledButton.icon(
                key: const Key('payroll-approve'),
                onPressed: blocked
                    ? null
                    : () async {
                        final ok = await confirmDialog(
                          context,
                          title: s.t('Approve ${run.str('periodKey')} payroll?', 'អនុម័តបញ្ជីប្រាក់ខែ ${run.str('periodKey')}?'),
                          message: s.t(
                            '${items.length} staff · net ${fmtMoney(run.dbl('totalNetUsd'))}. It is posted to the books and can then be paid.',
                            'បុគ្គលិក ${items.length} · សុទ្ធ ${fmtMoney(run.dbl('totalNetUsd'))}។ វានឹងកត់ត្រាក្នុងសៀវភៅ ហើយអាចបង់បាន។',
                          ),
                          confirmLabel: s.t('Approve', 'អនុម័ត'),
                        );
                        if (ok) await step('approve', s.t('Payroll approved', 'បានអនុម័តបញ្ជីប្រាក់ខែ'));
                      },
                icon: const Icon(Icons.verified),
                label: Text(blocked ? s.t('Another admin must approve', 'អ្នកគ្រប់គ្រងម្នាក់ទៀតត្រូវអនុម័ត') : s.t('Approve payroll', 'អនុម័តបញ្ជីប្រាក់ខែ')),
              ));
            }
            if (isAdmin && st == 'APPROVED' && run.str('postingStatus') == 'FAILED') {
              actions.add(OutlinedButton.icon(
                onPressed: () => step('retry-post', s.t('Posted to the books', 'បានកត់ត្រាក្នុងសៀវភៅ')),
                icon: const Icon(Icons.refresh),
                label: Text(s.t('Retry posting to the books', 'ព្យាយាមកត់ត្រាម្តងទៀត')),
              ));
            }
            if (isAdmin && st == 'APPROVED' && run.str('postingStatus') == 'POSTED') {
              actions.add(FilledButton.icon(
                key: const Key('payroll-pay'),
                onPressed: () async {
                  final body = await showModalBottomSheet<Map<String, dynamic>>(
                    context: context,
                    isScrollControlled: true,
                    showDragHandle: true,
                    builder: (_) => _PaySalarySheet(net: run.dbl('totalNetUsd') - run.dbl('paidTotalUsd')),
                  );
                  if (body != null) await step('pay', s.t('Salaries marked paid', 'បានបង់ប្រាក់ខែ'), body: body);
                },
                icon: const Icon(Icons.payments),
                label: Text('${s.t('Pay salaries', 'បង់ប្រាក់ខែ')} ${fmtMoney(run.dbl('totalNetUsd') - run.dbl('paidTotalUsd'))}'),
              ));
            }

            return ListView(
              padding: const EdgeInsets.all(16),
              children: [
                HeroPanel(
                  colors: const [Color(0xFF1E3A8A), NexoraColors.primaryBlue],
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text('${run.str('periodKey')} · ${run.str('runNumber')}', style: const TextStyle(color: Colors.white70)),
                    const SizedBox(height: 4),
                    Text(fmtMoney(run.dbl('totalNetUsd')), style: const TextStyle(fontSize: 30, fontWeight: FontWeight.w800)),
                    Text(s.t('net pay for ${items.length} staff', 'ប្រាក់សុទ្ធសម្រាប់បុគ្គលិក ${items.length}'), style: const TextStyle(color: Colors.white70)),
                    const SizedBox(height: 10),
                    Wrap(spacing: 8, runSpacing: 6, children: [
                      HeroChip(payrollStatusName(s, st), icon: Icons.flag_outlined),
                      HeroChip('${s.t('Pay day', 'ថ្ងៃបើក')} ${fmtDate(run.date('payDate'))}', icon: Icons.event),
                      if (run.str('postingStatus') == 'FAILED') HeroChip(s.t('Not in the books yet', 'មិនទាន់ក្នុងសៀវភៅ'), icon: Icons.warning_amber),
                    ]),
                  ]),
                ),
                const SizedBox(height: 12),
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(14),
                    child: Column(children: [
                      InfoRow(s.t('Gross salaries', 'ប្រាក់ខែដុល'), fmtMoney(run.dbl('totalGrossUsd'))),
                      InfoRow(s.t('Tax on salary', 'ពន្ធលើប្រាក់បៀវត្សរ៍'), fmtMoney(run.dbl('totalTaxUsd'))),
                      InfoRow(s.t('NSSF (staff)', 'ប.ស.ស (បុគ្គលិក)'), fmtMoney(run.dbl('totalEmployeeNssfUsd'))),
                      InfoRow(s.t('NSSF (company)', 'ប.ស.ស (ក្រុមហ៊ុន)'), fmtMoney(run.dbl('totalEmployerNssfUsd'))),
                      const Divider(),
                      InfoRow(s.t('Net to pay', 'សុទ្ធត្រូវបង់'), fmtMoney(run.dbl('totalNetUsd')), bold: true),
                      if (run.dbl('paidTotalUsd') > 0) InfoRow(s.t('Paid so far', 'បានបង់រួច'), fmtMoney(run.dbl('paidTotalUsd'))),
                      if (run.strOrNull('preparedByName') != null) InfoRow(s.t('Prepared by', 'រៀបចំដោយ'), run.str('preparedByName')),
                      if (run.strOrNull('reviewedByName') != null) InfoRow(s.t('Checked by', 'ពិនិត្យដោយ'), run.str('reviewedByName')),
                      if (run.strOrNull('approvedByName') != null) InfoRow(s.t('Approved by', 'អនុម័តដោយ'), run.str('approvedByName')),
                    ]),
                  ),
                ),
                if (run.strOrNull('postingError') != null)
                  Padding(padding: const EdgeInsets.only(top: 8), child: Text(run.str('postingError'), style: const TextStyle(color: NexoraColors.danger, fontSize: 12.5))),
                if (actions.isNotEmpty) ...[
                  const SizedBox(height: 12),
                  for (final a in actions) Padding(padding: const EdgeInsets.only(bottom: 8), child: a),
                ],
                if (!isAdmin && ['DRAFT', 'HR_REVIEWED', 'FINANCE_REVIEWED', 'APPROVED'].contains(st))
                  Text(s.t('An owner or admin approves and pays payroll.', 'ម្ចាស់ ឬអ្នកគ្រប់គ្រងជាអ្នកអនុម័ត និងបង់។'), style: const TextStyle(fontSize: 12.5, color: NexoraColors.mutedText)),
                SectionTitle(s.t('Staff', 'បុគ្គលិក')),
                for (final it in items)
                  Card(
                    margin: const EdgeInsets.only(bottom: 8),
                    child: ExpansionTile(
                      shape: const Border(),
                      title: Text(_empName(it.obj('employee')), style: const TextStyle(fontWeight: FontWeight.w700)),
                      subtitle: Text([it.obj('employee').strOrNull('position'), it.obj('employee').strOrNull('department')].whereType<String>().join(' · ')),
                      trailing: Text(fmtMoney(it.dbl('netSalaryUsd')), style: const TextStyle(fontWeight: FontWeight.w800)),
                      childrenPadding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
                      children: [
                        InfoRow(s.t('Base salary', 'ប្រាក់ខែគោល'), fmtMoney(it.dbl('proratedBaseUsd'))),
                        if (it.dbl('allowancesUsd') > 0) InfoRow(s.t('Allowances', 'ប្រាក់ឧបត្ថម្ភ'), fmtMoney(it.dbl('allowancesUsd'))),
                        if (it.dbl('overtimeUsd') > 0) InfoRow(s.t('Overtime', 'ថែមម៉ោង'), fmtMoney(it.dbl('overtimeUsd'))),
                        if (it.dbl('bonusUsd') > 0) InfoRow(s.t('Bonus', 'ប្រាក់រង្វាន់'), fmtMoney(it.dbl('bonusUsd'))),
                        if (it.dbl('commissionUsd') > 0) InfoRow(s.t('Commission', 'កម្រៃជើងសារ'), fmtMoney(it.dbl('commissionUsd'))),
                        if (it.dbl('reimbursementsUsd') > 0) InfoRow(s.t('Expense claims paid back', 'សងចំណាយ'), fmtMoney(it.dbl('reimbursementsUsd'))),
                        if (it.dbl('unpaidLeaveDeductionUsd') > 0) InfoRow(s.t('Unpaid leave', 'ច្បាប់គ្មានប្រាក់ខែ'), '− ${fmtMoney(it.dbl('unpaidLeaveDeductionUsd'))}'),
                        InfoRow(s.t('Tax on salary', 'ពន្ធលើប្រាក់បៀវត្សរ៍'), '− ${fmtMoney(it.dbl('taxOnSalaryUsd'))}'),
                        InfoRow(s.t('NSSF', 'ប.ស.ស'), '− ${fmtMoney(it.dbl('employeeNssfUsd'))}'),
                        InfoRow(s.t('Net pay', 'ប្រាក់សុទ្ធ'), fmtMoney(it.dbl('netSalaryUsd')), bold: true),
                        Align(
                          alignment: Alignment.centerRight,
                          child: TextButton.icon(
                            onPressed: () => openPdf(
                              context,
                              title: '${s.t('Payslip', 'ប័ណ្ណបើកប្រាក់ខែ')} · ${_empName(it.obj('employee'))}',
                              path: '/payroll/runs/$id/payslip/${it.str('id')}/pdf',
                              fileName: 'payslip-${run.str('periodKey')}-${it.obj('employee').str('employeeCode')}.pdf',
                            ),
                            icon: const Icon(Icons.picture_as_pdf_outlined, size: 18),
                            label: Text(s.t('Payslip', 'ប័ណ្ណបើកប្រាក់ខែ')),
                          ),
                        ),
                      ],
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

class _PaySalarySheet extends ConsumerStatefulWidget {
  final double net;
  const _PaySalarySheet({required this.net});

  @override
  ConsumerState<_PaySalarySheet> createState() => _PaySalarySheetState();
}

class _PaySalarySheetState extends ConsumerState<_PaySalarySheet> {
  String _method = 'BANK_TRANSFER';
  final _ref = TextEditingController();

  @override
  void dispose() {
    _ref.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    return Padding(
      padding: EdgeInsets.fromLTRB(16, 0, 16, MediaQuery.of(context).viewInsets.bottom + 20),
      child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Text('${s.t('Pay salaries', 'បង់ប្រាក់ខែ')} · ${fmtMoney(widget.net)}', style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
        const SizedBox(height: 12),
        Wrap(spacing: 8, children: [
          for (final (m, label) in [('BANK_TRANSFER', s.t('Bank transfer', 'ផ្ទេរតាមធនាគារ')), ('CASH', s.t('Cash', 'សាច់ប្រាក់')), ('KHQR', 'KHQR')])
            ChoiceChip(label: Text(label), selected: _method == m, onSelected: (_) => setState(() => _method = m)),
        ]),
        const SizedBox(height: 12),
        TextField(
          controller: _ref,
          autofocus: true,
          decoration: InputDecoration(labelText: s.t('Payment reference', 'លេខយោងការបង់'), hintText: s.t('e.g. ABA batch no. or "cash envelopes"', 'ឧ. លេខបាច់ ABA')),
        ),
        const SizedBox(height: 16),
        FilledButton(
          onPressed: () {
            if (_ref.text.trim().length < 2) {
              showSnack(context, s.t('Type a payment reference', 'វាយលេខយោងការបង់'), error: true);
              return;
            }
            Navigator.pop(context, {'method': _method, 'paymentRef': _ref.text.trim()});
          },
          child: Text(s.t('Mark salaries paid', 'កត់ថាបានបង់ប្រាក់ខែ')),
        ),
      ]),
    );
  }
}
