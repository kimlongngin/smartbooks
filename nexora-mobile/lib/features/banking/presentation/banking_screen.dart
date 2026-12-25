import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../core/l10n/app_strings.dart';
import '../../../core/network/api_client.dart';
import '../../../core/theme/app_theme.dart';
import '../../../core/widgets/ui.dart';
import '../data/banking_api.dart';

/// Smart Banking & Treasury Management — responsive for both smartphones and tablets.
/// Tabs: Overview, Register, Write Check / Pay, Deposits, Transfer, Loans & Payees.
class BankingScreen extends ConsumerStatefulWidget {
  final int initialTab;
  const BankingScreen({super.key, this.initialTab = 0});

  @override
  ConsumerState<BankingScreen> createState() => _BankingScreenState();
}

class _BankingScreenState extends ConsumerState<BankingScreen> with SingleTickerProviderStateMixin {
  late final TabController _tabs;
  String? _selectedAccountId;
  String _registerSearch = '';

  @override
  void initState() {
    super.initState();
    _tabs = TabController(length: 6, vsync: this, initialIndex: widget.initialTab.clamp(0, 5));
  }

  @override
  void dispose() {
    _tabs.dispose();
    super.dispose();
  }

  void _refreshAll() {
    ref.invalidate(bankingDashboardProvider);
    ref.invalidate(undepositedFundsProvider);
    ref.invalidate(bankingLoansProvider);
    ref.invalidate(bankingOtherNamesProvider);
    if (_selectedAccountId != null) {
      ref.invalidate(bankingRegisterProvider((accountId: _selectedAccountId!, search: _registerSearch)));
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final dashAsync = ref.watch(bankingDashboardProvider);

    return Scaffold(
      appBar: AppBar(
        title: Text(s.t('Smart Banking', 'ធនាគារ និងហិរញ្ញវត្ថុ'), style: const TextStyle(fontWeight: FontWeight.w800)),
        actions: [
          IconButton(
            tooltip: s.t('Refresh', 'ផ្ទុកឡើងវិញ'),
            onPressed: _refreshAll,
            icon: const Icon(Icons.refresh_rounded),
          ),
        ],
        bottom: TabBar(
          controller: _tabs,
          isScrollable: true,
          tabAlignment: TabAlignment.start,
          indicatorColor: NexoraColors.primaryBlue,
          labelColor: NexoraColors.primaryBlue,
          labelStyle: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13),
          tabs: [
            Tab(text: s.t('Overview', 'ទិដ្ឋភាពរួម')),
            Tab(text: s.t('Register', 'បញ្ជីធនាគារ')),
            Tab(text: s.t('Write Check', 'សរសេរមូលប្បទានប័ត្រ')),
            Tab(text: s.t('Deposits', 'ដាក់ប្រាក់')),
            Tab(text: s.t('Transfer', 'ផ្ទេរប្រាក់')),
            Tab(text: s.t('Loans & Payees', 'កម្ចី & ឈ្មោះផ្សេង')),
          ],
        ),
      ),
      body: AsyncView(
        value: dashAsync,
        onRetry: _refreshAll,
        builder: (data) {
          final accounts = data.list('accounts');
          final coa = data.list('chartOfAccounts');
          if (_selectedAccountId == null && accounts.isNotEmpty) {
            final primary = accounts.firstWhere(
              (a) => a.str('accountType') == 'BANK' && a.flag('isActive'),
              orElse: () => accounts.first,
            );
            _selectedAccountId = primary.str('id');
          }

          return TabBarView(
            controller: _tabs,
            children: [
              _OverviewTab(
                data: data,
                onRefresh: _refreshAll,
                onOpenRegister: (accId) {
                  setState(() => _selectedAccountId = accId);
                  _tabs.animateTo(1);
                },
                onJumpTab: (idx) => _tabs.animateTo(idx),
              ),
              _RegisterTab(
                accounts: accounts,
                selectedAccountId: _selectedAccountId,
                search: _registerSearch,
                onSelectAccount: (id) => setState(() => _selectedAccountId = id),
                onSearchChanged: (q) => setState(() => _registerSearch = q),
                onRefresh: _refreshAll,
              ),
              _WriteCheckTab(
                accounts: accounts,
                coa: coa,
                onPosted: () {
                  _refreshAll();
                  _tabs.animateTo(1);
                },
              ),
              _DepositsTab(
                accounts: accounts,
                onPosted: _refreshAll,
              ),
              _TransferTab(
                accounts: accounts,
                onPosted: () {
                  _refreshAll();
                  _tabs.animateTo(0);
                },
              ),
              _LoansAndPayeesTab(
                accounts: accounts,
                onChanged: _refreshAll,
              ),
            ],
          );
        },
      ),
    );
  }
}

// ───────────────────────── 1. Overview Tab ─────────────────────────

class _OverviewTab extends ConsumerWidget {
  final Map<String, dynamic> data;
  final VoidCallback onRefresh;
  final void Function(String accountId) onOpenRegister;
  final void Function(int tabIndex) onJumpTab;

  const _OverviewTab({
    required this.data,
    required this.onRefresh,
    required this.onOpenRegister,
    required this.onJumpTab,
  });

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final kpis = data.obj('kpis');
    final accounts = data.list('accounts');
    final recent = data.list('recentTransactions');
    final isTablet = MediaQuery.sizeOf(context).width >= 700;

    return RefreshIndicator(
      onRefresh: () async => onRefresh(),
      child: CenteredPageBody(
        child: ListView(
          padding: const EdgeInsets.fromLTRB(16, 14, 16, 28),
          children: [
            HeroPanel(
              colors: const [Color(0xFF0F172A), Color(0xFF1D4ED8), Color(0xFF4338CA)],
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              s.t('Total Book Balance', 'សមតុល្យសៀវភៅសរុប'),
                              style: const TextStyle(color: Colors.white70, fontSize: 12.5, fontWeight: FontWeight.w600),
                            ),
                            const SizedBox(height: 4),
                            FittedBox(
                              fit: BoxFit.scaleDown,
                              alignment: Alignment.centerLeft,
                              child: Text(
                                fmtMoney(kpis.dbl('totalBookBalance')),
                                style: const TextStyle(fontSize: 30, fontWeight: FontWeight.w900, color: Colors.white),
                              ),
                            ),
                          ],
                        ),
                      ),
                      FilledButton.tonalIcon(
                        style: FilledButton.styleFrom(
                          backgroundColor: Colors.white.withValues(alpha: 0.16),
                          foregroundColor: Colors.white,
                          minimumSize: const Size(44, 40),
                          padding: const EdgeInsets.symmetric(horizontal: 12),
                        ),
                        onPressed: () => _showAddAccountSheet(context, ref, onRefresh),
                        icon: const Icon(Icons.add_rounded, size: 18),
                        label: Text(s.t('Account', 'គណនី'), style: const TextStyle(fontSize: 12.5)),
                      ),
                    ],
                  ),
                  const SizedBox(height: 12),
                  Wrap(
                    spacing: 8,
                    runSpacing: 6,
                    children: [
                      HeroChip('${s.t('Cleared', 'បានផ្ទៀងផ្ទាត់')}: ${fmtCompactMoney(kpis.dbl('clearedBalance'))}', icon: Icons.verified_outlined),
                      HeroChip('${s.t('Undeposited', 'មិនទាន់ដាក់ធនាគារ')}: ${fmtCompactMoney(kpis.dbl('undepositedFundsBalance'))}', icon: Icons.savings_outlined),
                      if (kpis.integer('unreconciledCount') > 0)
                        HeroChip('${kpis.integer('unreconciledCount')} ${s.t('unreconciled', 'មិនទាន់ផ្គូផ្គង')}', icon: Icons.compare_arrows_rounded),
                    ],
                  ),
                ],
              ),
            ),
            const SizedBox(height: 14),
            // Quick Banking Actions
            SizedBox(
              height: 44,
              child: ListView(
                scrollDirection: Axis.horizontal,
                children: [
                  _QuickPill(
                    icon: Icons.edit_document,
                    label: s.t('Write Check', 'សរសេរមូលប្បទានប័ត្រ'),
                    color: NexoraColors.primaryBlue,
                    onTap: () => onJumpTab(2),
                  ),
                  const SizedBox(width: 8),
                  _QuickPill(
                    icon: Icons.savings_rounded,
                    label: s.t('Make Deposit', 'ដាក់ប្រាក់'),
                    color: NexoraColors.success,
                    onTap: () => onJumpTab(3),
                  ),
                  const SizedBox(width: 8),
                  _QuickPill(
                    icon: Icons.swap_horiz_rounded,
                    label: s.t('Transfer Funds', 'ផ្ទេរប្រាក់'),
                    color: NexoraColors.accentPurple,
                    onTap: () => onJumpTab(4),
                  ),
                  const SizedBox(width: 8),
                  _QuickPill(
                    icon: Icons.account_balance_wallet_outlined,
                    label: s.t('Loans & Payees', 'កម្ចី & ឈ្មោះផ្សេង'),
                    color: const Color(0xFFD97706),
                    onTap: () => onJumpTab(5),
                  ),
                ],
              ),
            ),
            const SizedBox(height: 14),
            AutoGrid(
              columns: isTablet ? 4 : 2,
              spacing: 10,
              children: [
                StatCard(
                  label: s.t('Bank Accounts', 'គណនីធនាគារ'),
                  value: fmtCompactMoney(kpis.dbl('bankBalance')),
                  icon: Icons.account_balance_rounded,
                  color: NexoraColors.primaryBlue,
                ),
                StatCard(
                  label: s.t('Cash on Hand', 'សាច់ប្រាក់ក្នុងដៃ'),
                  value: fmtCompactMoney(kpis.dbl('cashOnHand')),
                  icon: Icons.payments_outlined,
                  color: NexoraColors.success,
                ),
                StatCard(
                  label: s.t('Monthly Inflows', 'ចំណូលប្រចាំខែ'),
                  value: fmtCompactMoney(kpis.dbl('monthlyInflows')),
                  icon: Icons.south_west_rounded,
                  color: const Color(0xFF059669),
                ),
                StatCard(
                  label: s.t('Monthly Outflows', 'ចំណាយប្រចាំខែ'),
                  value: fmtCompactMoney(kpis.dbl('monthlyOutflows')),
                  icon: Icons.north_east_rounded,
                  color: NexoraColors.danger,
                ),
              ],
            ),
            SectionTitle(
              s.t('Financial Accounts', 'គណនីហិរញ្ញវត្ថុ'),
              trailing: Text('${accounts.length}', style: const TextStyle(color: NexoraColors.mutedText, fontWeight: FontWeight.w700)),
            ),
            if (accounts.isEmpty)
              EmptyState(
                icon: Icons.account_balance_outlined,
                title: s.t('No bank accounts yet', 'មិនទាន់មានគណនីធនាគារ'),
              )
            else
              AutoGrid(
                columns: isTablet ? 2 : 1,
                spacing: 10,
                children: [
                  for (final acc in accounts)
                    Card(
                      child: InkWell(
                        borderRadius: BorderRadius.circular(18),
                        onTap: () => onOpenRegister(acc.str('id')),
                        child: Padding(
                          padding: const EdgeInsets.all(14),
                          child: Row(
                            children: [
                              Container(
                                width: 42,
                                height: 42,
                                decoration: BoxDecoration(
                                  color: _accountColor(acc.str('accountType')).withValues(alpha: 0.12),
                                  borderRadius: BorderRadius.circular(12),
                                ),
                                child: Icon(_accountIcon(acc.str('accountType')), color: _accountColor(acc.str('accountType')), size: 22),
                              ),
                              const SizedBox(width: 12),
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text(acc.str('name'), maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 14)),
                                    const SizedBox(height: 2),
                                    Text(
                                      '${acc.str('bankName')} · ${humanize(acc.str('accountType'))}',
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                      style: const TextStyle(fontSize: 12, color: NexoraColors.mutedText),
                                    ),
                                  ],
                                ),
                              ),
                              const SizedBox(width: 8),
                              Column(
                                crossAxisAlignment: CrossAxisAlignment.end,
                                children: [
                                  Text(
                                    fmtMoney(acc.dbl('bookBalance'), acc.str('currency', 'USD')),
                                    style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 14.5),
                                  ),
                                  Text(
                                    acc.str('currency', 'USD'),
                                    style: const TextStyle(fontSize: 11, color: NexoraColors.mutedText, fontWeight: FontWeight.w600),
                                  ),
                                ],
                              ),
                              const SizedBox(width: 4),
                              const Icon(Icons.chevron_right_rounded, color: NexoraColors.mutedText, size: 18),
                            ],
                          ),
                        ),
                      ),
                    ),
                ],
              ),
            if (recent.isNotEmpty) ...[
              SectionTitle(s.t('Recent Activity', 'សកម្មភាពថ្មីៗ')),
              AutoBooksTableCard(
                headers: [
                  s.t('Date', 'ថ្ងៃទី'),
                  s.t('Account / Payee', 'គណនី / អ្នកទទួល'),
                  s.t('Amount', 'ចំនួន'),
                ],
                numericColumns: const {2},
                rows: [
                  for (final tx in recent.take(10))
                    [
                      fmtDateShort(tx.date('txDate')),
                      '${tx.str('accountName')}\n${tx.strOrNull('payeeName') ?? tx.str('description')}',
                      '${tx.dbl('amount') >= 0 ? '+' : ''}${fmtMoney(tx.dbl('amount'), tx.str('currency', 'USD'))}',
                    ],
                ],
              ),
            ],
          ],
        ),
      ),
    );
  }
}

// ───────────────────────── 2. Bank Register Tab ─────────────────────────

class _RegisterTab extends ConsumerWidget {
  final List<Map<String, dynamic>> accounts;
  final String? selectedAccountId;
  final String search;
  final ValueChanged<String> onSelectAccount;
  final ValueChanged<String> onSearchChanged;
  final VoidCallback onRefresh;

  const _RegisterTab({
    required this.accounts,
    required this.selectedAccountId,
    required this.search,
    required this.onSelectAccount,
    required this.onSearchChanged,
    required this.onRefresh,
  });

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    if (accounts.isEmpty || selectedAccountId == null) {
      return EmptyState(icon: Icons.receipt_long_outlined, title: s.t('Select a bank account', 'សូមជ្រើសរើសគណនីធនាគារ'));
    }
    final regAsync = ref.watch(bankingRegisterProvider((accountId: selectedAccountId!, search: search)));

    return CenteredPageBody(
      child: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
            child: Row(
              children: [
                Expanded(
                  child: DropdownButtonFormField<String>(
                    initialValue: selectedAccountId,
                    isExpanded: true,
                    decoration: InputDecoration(
                      labelText: s.t('Account', 'គណនី'),
                      contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                    ),
                    items: [
                      for (final a in accounts)
                        DropdownMenuItem(
                          value: a.str('id'),
                          child: Text('${a.str('name')} (${a.str('currency', 'USD')})', overflow: TextOverflow.ellipsis),
                        ),
                    ],
                    onChanged: (v) {
                      if (v != null) onSelectAccount(v);
                    },
                  ),
                ),
                const SizedBox(width: 8),
                SizedBox(
                  width: MediaQuery.sizeOf(context).width >= 700 ? 240 : 140,
                  child: TextFormField(
                    initialValue: search,
                    decoration: InputDecoration(
                      hintText: s.t('Search...', 'ស្វែងរក...'),
                      prefixIcon: const Icon(Icons.search_rounded, size: 18),
                      contentPadding: const EdgeInsets.symmetric(horizontal: 10, vertical: 10),
                    ),
                    onChanged: onSearchChanged,
                  ),
                ),
              ],
            ),
          ),
          Expanded(
            child: AsyncView(
              value: regAsync,
              onRetry: onRefresh,
              builder: (reg) {
                final rows = reg.list('transactions');
                final acc = reg.obj('account');
                final cur = acc.str('currency', 'USD');
                if (rows.isEmpty) {
                  return EmptyState(icon: Icons.menu_book_outlined, title: s.t('No transactions yet', 'មិនទាន់មានប្រតិបត្តិការទេ'));
                }
                return ListView(
                  padding: const EdgeInsets.fromLTRB(16, 4, 16, 28),
                  children: [
                    AutoBooksTableCard(
                      headers: [
                        s.t('Date', 'ថ្ងៃទី'),
                        s.t('Payee / Description', 'អ្នកទទួល / បរិយាយ'),
                        s.t('In', 'ចូល'),
                        s.t('Out', 'ចេញ'),
                        s.t('Balance', 'សមតុល្យ'),
                      ],
                      numericColumns: const {2, 3, 4},
                      rows: [
                        for (final r in rows)
                          [
                            fmtDateShort(r.date('txDate')),
                            '${r.strOrNull('payeeName') ?? r.str('description')}${r.flag('reconciled') ? ' ✓' : ''}',
                            r.dbl('moneyIn') > 0 ? fmtMoney(r.dbl('moneyIn'), cur) : '—',
                            r.dbl('moneyOut') > 0 ? fmtMoney(r.dbl('moneyOut'), cur) : '—',
                            fmtMoney(r.dbl('runningBalance'), cur),
                          ],
                      ],
                    ),
                  ],
                );
              },
            ),
          ),
        ],
      ),
    );
  }
}

// ───────────────────────── 3. Write Check / Direct Payment Tab ─────────────────────────

class _WriteCheckTab extends ConsumerStatefulWidget {
  final List<Map<String, dynamic>> accounts;
  final List<Map<String, dynamic>> coa;
  final VoidCallback onPosted;
  const _WriteCheckTab({required this.accounts, required this.coa, required this.onPosted});

  @override
  ConsumerState<_WriteCheckTab> createState() => _WriteCheckTabState();
}

class _WriteCheckTabState extends ConsumerState<_WriteCheckTab> {
  final _formKey = GlobalKey<FormState>();
  final _payeeCtrl = TextEditingController();
  final _amountCtrl = TextEditingController();
  final _refCtrl = TextEditingController();
  final _memoCtrl = TextEditingController();
  String _kind = 'WRITE_CHECK';
  String? _bankAccountId;
  String? _debitCode;
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    final usable = widget.accounts.where((a) => a.str('accountType') != 'UNDEPOSITED_FUNDS').toList();
    if (usable.isNotEmpty) _bankAccountId = usable.first.str('id');
    final expenses = widget.coa.where((c) => c.str('accountType') == 'EXPENSE').toList();
    if (expenses.isNotEmpty) _debitCode = expenses.first.str('code');
  }

  @override
  void dispose() {
    _payeeCtrl.dispose();
    _amountCtrl.dispose();
    _refCtrl.dispose();
    _memoCtrl.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (!_formKey.currentState!.validate() || _bankAccountId == null || _debitCode == null) return;
    setState(() => _saving = true);
    final s = AppStrings.of(ref);
    final ok = await runAction(
      context,
      () async {
        await ref.read(apiClientProvider).postJson('/banking/checks', data: {
          'paymentKind': _kind,
          'bankAccountId': _bankAccountId,
          'payeeName': _payeeCtrl.text.trim(),
          'debitAccountCode': _debitCode,
          'amount': double.parse(_amountCtrl.text.trim()),
          if (_refCtrl.text.trim().isNotEmpty) 'reference': _refCtrl.text.trim(),
          if (_memoCtrl.text.trim().isNotEmpty) 'memo': _memoCtrl.text.trim(),
        });
      },
      success: s.t('Payment posted to general ledger', 'បានកត់ត្រាការទូទាត់ទៅសៀវភៅគណនេយ្យ'),
    );
    if (mounted) setState(() => _saving = false);
    if (ok) {
      _payeeCtrl.clear();
      _amountCtrl.clear();
      _refCtrl.clear();
      _memoCtrl.clear();
      widget.onPosted();
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final usable = widget.accounts.where((a) => a.str('accountType') != 'UNDEPOSITED_FUNDS').toList();
    final debitAccounts = widget.coa.where((c) => ['EXPENSE', 'ASSET', 'LIABILITY', 'EQUITY'].contains(c.str('accountType'))).toList();

    return CenteredPageBody(
      maxWidth: 760,
      child: Form(
        key: _formKey,
        child: ListView(
          padding: const EdgeInsets.fromLTRB(16, 14, 16, 32),
          children: [
            Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Text(s.t('Write Check / Smart Payment', 'សរសេរមូលប្បទានប័ត្រ / បង់ប្រាក់'), style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w800)),
                    const SizedBox(height: 14),
                    DropdownButtonFormField<String>(
                      initialValue: _kind,
                      decoration: InputDecoration(labelText: s.t('Payment Type', 'ប្រភេទការទូទាត់')),
                      items: [
                        DropdownMenuItem(value: 'WRITE_CHECK', child: Text(s.t('Write Check / Cash Expense', 'មូលប្បទានប័ត្រ / ចំណាយសាច់ប្រាក់'))),
                        DropdownMenuItem(value: 'CREDIT_CARD_CHARGE', child: Text(s.t('Credit Card Charge', 'ចំណាយតាមកាតឥណទាន'))),
                        DropdownMenuItem(value: 'OWNER_DRAWING', child: Text(s.t('Owner Drawing', 'ការដកប្រាក់ម្ចាស់'))),
                        DropdownMenuItem(value: 'ASSET_PURCHASE', child: Text(s.t('Asset Purchase', 'ទិញទ្រព្យសកម្ម'))),
                        DropdownMenuItem(value: 'TAX_PAYMENT', child: Text(s.t('Tax Payment', 'បង់ពន្ធ'))),
                      ],
                      onChanged: (v) => setState(() => _kind = v ?? 'WRITE_CHECK'),
                    ),
                    const SizedBox(height: 12),
                    DropdownButtonFormField<String>(
                      initialValue: _bankAccountId,
                      isExpanded: true,
                      decoration: InputDecoration(labelText: s.t('Pay From Account', 'បង់ចេញពីគណនី')),
                      items: [
                        for (final a in usable)
                          DropdownMenuItem(value: a.str('id'), child: Text('${a.str('name')} (${fmtMoney(a.dbl('bookBalance'), a.str('currency', 'USD'))})')),
                      ],
                      onChanged: (v) => setState(() => _bankAccountId = v),
                    ),
                    const SizedBox(height: 12),
                    TextFormField(
                      controller: _payeeCtrl,
                      decoration: InputDecoration(labelText: s.t('Payee Name', 'ឈ្មោះអ្នកទទួល')),
                      validator: (v) => (v == null || v.trim().isEmpty) ? s.t('Required', 'ចាំបាច់') : null,
                    ),
                    const SizedBox(height: 12),
                    DropdownButtonFormField<String>(
                      initialValue: _debitCode,
                      isExpanded: true,
                      decoration: InputDecoration(labelText: s.t('Expense / Asset Account (Dr)', 'គណនីចំណាយ / ទ្រព្យ (Dr)')),
                      items: [
                        for (final c in debitAccounts)
                          DropdownMenuItem(value: c.str('code'), child: Text('${c.str('code')} · ${c.str('name')}', overflow: TextOverflow.ellipsis)),
                      ],
                      onChanged: (v) => setState(() => _debitCode = v),
                    ),
                    const SizedBox(height: 12),
                    Row(
                      children: [
                        Expanded(
                          child: TextFormField(
                            controller: _amountCtrl,
                            keyboardType: const TextInputType.numberWithOptions(decimal: true),
                            decoration: InputDecoration(labelText: s.t('Amount', 'ចំនួនទឹកប្រាក់'), prefixText: '\$ '),
                            validator: (v) {
                              final n = double.tryParse(v?.trim() ?? '');
                              return (n == null || n <= 0) ? s.t('Enter valid amount', 'បញ្ចូលចំនួនត្រឹមត្រូវ') : null;
                            },
                          ),
                        ),
                        const SizedBox(width: 10),
                        Expanded(
                          child: TextFormField(
                            controller: _refCtrl,
                            decoration: InputDecoration(labelText: s.t('Check / Ref #', 'លេខយោង')),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 12),
                    TextFormField(
                      controller: _memoCtrl,
                      decoration: InputDecoration(labelText: s.t('Memo', 'កំណត់ចំណាំ')),
                    ),
                    const SizedBox(height: 18),
                    FilledButton.icon(
                      onPressed: _saving ? null : _submit,
                      icon: _saving ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white)) : const Icon(Icons.check_circle_outline_rounded),
                      label: Text(s.t('Post Payment', 'កត់ត្រាការទូទាត់')),
                    ),
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

// ───────────────────────── 4. Make Deposits Tab ─────────────────────────

class _DepositsTab extends ConsumerStatefulWidget {
  final List<Map<String, dynamic>> accounts;
  final VoidCallback onPosted;
  const _DepositsTab({required this.accounts, required this.onPosted});

  @override
  ConsumerState<_DepositsTab> createState() => _DepositsTabState();
}

class _DepositsTabState extends ConsumerState<_DepositsTab> {
  final Set<String> _selectedIds = {};
  String? _destAccountId;
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    final banks = widget.accounts.where((a) => ['BANK', 'DIGITAL_WALLET', 'CASH'].contains(a.str('accountType'))).toList();
    if (banks.isNotEmpty) _destAccountId = banks.first.str('id');
  }

  Future<void> _deposit() async {
    if (_destAccountId == null || _selectedIds.isEmpty) return;
    setState(() => _saving = true);
    final s = AppStrings.of(ref);
    final ok = await runAction(
      context,
      () async {
        await ref.read(apiClientProvider).postJson('/banking/deposits', data: {
          'bankAccountId': _destAccountId,
          'receiptIds': _selectedIds.toList(),
        });
      },
      success: s.t('Deposit posted to bank', 'បានដាក់ប្រាក់ចូលធនាគារ'),
    );
    if (mounted) {
      setState(() {
        _saving = false;
        if (ok) _selectedIds.clear();
      });
    }
    if (ok) widget.onPosted();
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final ufAsync = ref.watch(undepositedFundsProvider);
    final banks = widget.accounts.where((a) => ['BANK', 'DIGITAL_WALLET', 'CASH'].contains(a.str('accountType'))).toList();

    return CenteredPageBody(
      maxWidth: 820,
      child: AsyncView(
        value: ufAsync,
        onRetry: () => ref.invalidate(undepositedFundsProvider),
        builder: (data) {
          final receipts = data.list('receipts');
          final selectedTotal = receipts
              .where((r) => _selectedIds.contains(r.str('id')))
              .fold<double>(0, (sum, r) => sum + r.dbl('amount'));

          return ListView(
            padding: const EdgeInsets.fromLTRB(16, 14, 16, 32),
            children: [
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      DropdownButtonFormField<String>(
                        initialValue: _destAccountId,
                        isExpanded: true,
                        decoration: InputDecoration(labelText: s.t('Deposit To Bank Account', 'ដាក់ចូលគណនីធនាគារ')),
                        items: [
                          for (final b in banks)
                            DropdownMenuItem(value: b.str('id'), child: Text('${b.str('name')} (${b.str('currency', 'USD')})')),
                        ],
                        onChanged: (v) => setState(() => _destAccountId = v),
                      ),
                      const SizedBox(height: 12),
                      Row(
                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                        children: [
                          Text(
                            '${_selectedIds.length} ${s.t('selected', 'បានជ្រើស')} · ${fmtMoney(selectedTotal)}',
                            style: const TextStyle(fontWeight: FontWeight.w800, color: NexoraColors.primaryBlue),
                          ),
                          FilledButton.icon(
                            style: FilledButton.styleFrom(minimumSize: const Size(120, 44)),
                            onPressed: (_saving || _selectedIds.isEmpty) ? null : _deposit,
                            icon: const Icon(Icons.savings_rounded, size: 18),
                            label: Text(s.t('Deposit', 'ដាក់ប្រាក់')),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
              ),
              SectionTitle(s.t('Undeposited Receipts', 'បង្កាន់ដៃមិនទាន់ដាក់ធនាគារ')),
              if (receipts.isEmpty)
                EmptyState(
                  icon: Icons.check_circle_outline_rounded,
                  title: s.t('All receipts deposited', 'បង្កាន់ដៃទាំងអស់ត្រូវបានដាក់ធនាគារហើយ'),
                )
              else
                Card(
                  child: Column(
                    children: [
                      for (final r in receipts)
                        CheckboxListTile(
                          value: _selectedIds.contains(r.str('id')),
                          onChanged: (checked) {
                            setState(() {
                              if (checked == true) {
                                _selectedIds.add(r.str('id'));
                              } else {
                                _selectedIds.remove(r.str('id'));
                              }
                            });
                          },
                          title: Text(r.str('payerName'), style: const TextStyle(fontWeight: FontWeight.w700)),
                          subtitle: Text('${fmtDateShort(r.date('receiptDate'))} · ${r.str('paymentMethod')}'),
                          secondary: Text(fmtMoney(r.dbl('amount'), r.str('currency', 'USD')), style: const TextStyle(fontWeight: FontWeight.w800)),
                        ),
                    ],
                  ),
                ),
            ],
          );
        },
      ),
    );
  }
}

// ───────────────────────── 5. Transfer Funds Tab ─────────────────────────

class _TransferTab extends ConsumerStatefulWidget {
  final List<Map<String, dynamic>> accounts;
  final VoidCallback onPosted;
  const _TransferTab({required this.accounts, required this.onPosted});

  @override
  ConsumerState<_TransferTab> createState() => _TransferTabState();
}

class _TransferTabState extends ConsumerState<_TransferTab> {
  final _formKey = GlobalKey<FormState>();
  final _amountCtrl = TextEditingController();
  final _feeCtrl = TextEditingController(text: '0');
  final _memoCtrl = TextEditingController();
  String? _fromId;
  String? _toId;
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    final list = widget.accounts.where((a) => a.str('accountType') != 'UNDEPOSITED_FUNDS').toList();
    if (list.isNotEmpty) _fromId = list.first.str('id');
    if (list.length > 1) _toId = list[1].str('id');
  }

  @override
  void dispose() {
    _amountCtrl.dispose();
    _feeCtrl.dispose();
    _memoCtrl.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (!_formKey.currentState!.validate() || _fromId == null || _toId == null) return;
    final s = AppStrings.of(ref);
    if (_fromId == _toId) {
      showSnack(context, s.t('Choose two different accounts', 'ជ្រើសរើសគណនីពីរផ្សេងគ្នា'), error: true);
      return;
    }
    setState(() => _saving = true);
    final ok = await runAction(
      context,
      () async {
        await ref.read(apiClientProvider).postJson('/banking/transfers', data: {
          'fromAccountId': _fromId,
          'toAccountId': _toId,
          'amount': double.parse(_amountCtrl.text.trim()),
          'transferFee': double.tryParse(_feeCtrl.text.trim()) ?? 0,
          if (_memoCtrl.text.trim().isNotEmpty) 'memo': _memoCtrl.text.trim(),
        });
      },
      success: s.t('Funds transferred', 'បានផ្ទេរប្រាក់ជោគជ័យ'),
    );
    if (mounted) setState(() => _saving = false);
    if (ok) {
      _amountCtrl.clear();
      _feeCtrl.text = '0';
      _memoCtrl.clear();
      widget.onPosted();
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final list = widget.accounts.where((a) => a.str('accountType') != 'UNDEPOSITED_FUNDS').toList();

    return CenteredPageBody(
      maxWidth: 760,
      child: Form(
        key: _formKey,
        child: ListView(
          padding: const EdgeInsets.fromLTRB(16, 14, 16, 32),
          children: [
            Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Text(s.t('Internal Fund Transfer', 'ផ្ទេរប្រាក់ផ្ទៃក្នុង'), style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w800)),
                    const SizedBox(height: 14),
                    DropdownButtonFormField<String>(
                      initialValue: _fromId,
                      isExpanded: true,
                      decoration: InputDecoration(labelText: s.t('Transfer From', 'ផ្ទេរចេញពី')),
                      items: [
                        for (final a in list)
                          DropdownMenuItem(value: a.str('id'), child: Text('${a.str('name')} (${fmtMoney(a.dbl('bookBalance'), a.str('currency', 'USD'))})')),
                      ],
                      onChanged: (v) => setState(() => _fromId = v),
                    ),
                    const SizedBox(height: 12),
                    DropdownButtonFormField<String>(
                      initialValue: _toId,
                      isExpanded: true,
                      decoration: InputDecoration(labelText: s.t('Transfer To', 'ផ្ទេរចូលទៅ')),
                      items: [
                        for (final a in list)
                          DropdownMenuItem(value: a.str('id'), child: Text('${a.str('name')} (${fmtMoney(a.dbl('bookBalance'), a.str('currency', 'USD'))})')),
                      ],
                      onChanged: (v) => setState(() => _toId = v),
                    ),
                    const SizedBox(height: 12),
                    Row(
                      children: [
                        Expanded(
                          child: TextFormField(
                            controller: _amountCtrl,
                            keyboardType: const TextInputType.numberWithOptions(decimal: true),
                            decoration: InputDecoration(labelText: s.t('Amount', 'ចំនួនទឹកប្រាក់'), prefixText: '\$ '),
                            validator: (v) {
                              final n = double.tryParse(v?.trim() ?? '');
                              return (n == null || n <= 0) ? s.t('Enter valid amount', 'បញ្ចូលចំនួនត្រឹមត្រូវ') : null;
                            },
                          ),
                        ),
                        const SizedBox(width: 10),
                        Expanded(
                          child: TextFormField(
                            controller: _feeCtrl,
                            keyboardType: const TextInputType.numberWithOptions(decimal: true),
                            decoration: InputDecoration(labelText: s.t('Bank Fee', 'ថ្លៃសេវាធនាគារ'), prefixText: '\$ '),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 12),
                    TextFormField(
                      controller: _memoCtrl,
                      decoration: InputDecoration(labelText: s.t('Memo', 'កំណត់ចំណាំ')),
                    ),
                    const SizedBox(height: 18),
                    FilledButton.icon(
                      onPressed: _saving ? null : _submit,
                      icon: const Icon(Icons.swap_horiz_rounded),
                      label: Text(s.t('Transfer Funds', 'ផ្ទេរប្រាក់')),
                    ),
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

// ───────────────────────── 6. Loans & Other Names Tab ─────────────────────────

class _LoansAndPayeesTab extends ConsumerWidget {
  final List<Map<String, dynamic>> accounts;
  final VoidCallback onChanged;
  const _LoansAndPayeesTab({required this.accounts, required this.onChanged});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final loansAsync = ref.watch(bankingLoansProvider);
    final namesAsync = ref.watch(bankingOtherNamesProvider);

    return CenteredPageBody(
      child: ListView(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 32),
        children: [
          SectionTitle(s.t('Active Loans', 'ប្រាក់កម្ចីកំពុងដំណើរការ')),
          loansAsync.when(
            loading: () => const Center(child: Padding(padding: EdgeInsets.all(16), child: CircularProgressIndicator())),
            error: (e, _) => ErrorState(error: e, onRetry: () => ref.invalidate(bankingLoansProvider)),
            data: (d) {
              final loans = d.list('loans');
              if (loans.isEmpty) {
                return Card(
                  child: Padding(
                    padding: const EdgeInsets.all(20),
                    child: Text(s.t('No active loans recorded', 'មិនមានប្រាក់កម្ចីទេ'), textAlign: TextAlign.center, style: const TextStyle(color: NexoraColors.mutedText)),
                  ),
                );
              }
              return Column(
                children: [
                  for (final loan in loans)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 10),
                      child: Card(
                        child: ListTile(
                          leading: Container(
                            width: 40,
                            height: 40,
                            decoration: BoxDecoration(color: NexoraColors.accentPurple.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(10)),
                            child: const Icon(Icons.account_balance_rounded, color: NexoraColors.accentPurple),
                          ),
                          title: Text(loan.str('lenderName'), style: const TextStyle(fontWeight: FontWeight.w800)),
                          subtitle: Text('${loan.dbl('annualInterestRate')}% · ${loan.integer('termMonths')}m'),
                          trailing: Column(
                            mainAxisAlignment: MainAxisAlignment.center,
                            crossAxisAlignment: CrossAxisAlignment.end,
                            children: [
                              Text(fmtMoney(loan.dbl('remainingPrincipal')), style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 14)),
                              Text(s.t('Remaining', 'នៅសល់'), style: const TextStyle(fontSize: 11, color: NexoraColors.mutedText)),
                            ],
                          ),
                        ),
                      ),
                    ),
                ],
              );
            },
          ),
          SectionTitle(s.t('Other Names List', 'បញ្ជីឈ្មោះផ្សេងៗ')),
          namesAsync.when(
            loading: () => const Center(child: Padding(padding: EdgeInsets.all(16), child: CircularProgressIndicator())),
            error: (e, _) => ErrorState(error: e, onRetry: () => ref.invalidate(bankingOtherNamesProvider)),
            data: (d) {
              final items = d.list('items');
              if (items.isEmpty) {
                return Card(
                  child: Padding(
                    padding: const EdgeInsets.all(20),
                    child: Text(s.t('No other payees added', 'មិនទាន់មានឈ្មោះផ្សេងទេ'), textAlign: TextAlign.center, style: const TextStyle(color: NexoraColors.mutedText)),
                  ),
                );
              }
              return Card(
                child: Column(
                  children: [
                    for (final item in items)
                      ListTile(
                        leading: const Icon(Icons.person_outline_rounded, color: NexoraColors.primaryBlue),
                        title: Text(item.str('name'), style: const TextStyle(fontWeight: FontWeight.w700)),
                        subtitle: Text(humanize(item.str('category'))),
                        trailing: item.strOrNull('phone') != null ? Text(item.str('phone'), style: const TextStyle(fontSize: 12, color: NexoraColors.mutedText)) : null,
                      ),
                  ],
                ),
              );
            },
          ),
        ],
      ),
    );
  }
}

// ───────────────────────── Helpers & Add Account Sheet ─────────────────────────

Future<void> _showAddAccountSheet(BuildContext context, WidgetRef ref, VoidCallback onCreated) async {
  final s = AppStrings.of(ref);
  final nameCtrl = TextEditingController();
  final bankCtrl = TextEditingController();
  final balCtrl = TextEditingController(text: '0');
  String type = 'BANK';
  String currency = 'USD';

  await showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    showDragHandle: true,
    builder: (ctx) => StatefulBuilder(
      builder: (ctx, setState) => Padding(
        padding: EdgeInsets.fromLTRB(20, 4, 20, MediaQuery.viewInsetsOf(ctx).bottom + 24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(s.t('New Financial Account', 'គណនីហិរញ្ញវត្ថុថ្មី'), style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w800)),
            const SizedBox(height: 14),
            TextField(controller: nameCtrl, decoration: InputDecoration(labelText: s.t('Account Name (e.g. ABA USD)', 'ឈ្មោះគណនី'))),
            const SizedBox(height: 10),
            TextField(controller: bankCtrl, decoration: InputDecoration(labelText: s.t('Bank / Provider', 'ធនាគារ / អ្នកផ្តល់សេវា'))),
            const SizedBox(height: 10),
            Row(
              children: [
                Expanded(
                  child: DropdownButtonFormField<String>(
                    initialValue: type,
                    decoration: InputDecoration(labelText: s.t('Type', 'ប្រភេទ')),
                    items: const [
                      DropdownMenuItem(value: 'BANK', child: Text('Bank')),
                      DropdownMenuItem(value: 'CASH', child: Text('Cash')),
                      DropdownMenuItem(value: 'PETTY_CASH', child: Text('Petty Cash')),
                      DropdownMenuItem(value: 'DIGITAL_WALLET', child: Text('Digital Wallet')),
                      DropdownMenuItem(value: 'CREDIT_CARD', child: Text('Credit Card')),
                    ],
                    onChanged: (v) => setState(() => type = v ?? 'BANK'),
                  ),
                ),
                const SizedBox(width: 10),
                SizedBox(
                  width: 105,
                  child: DropdownButtonFormField<String>(
                    initialValue: currency,
                    decoration: InputDecoration(labelText: s.t('Currency', 'រូបិយប័ណ្ណ')),
                    items: const [
                      DropdownMenuItem(value: 'USD', child: Text('USD')),
                      DropdownMenuItem(value: 'KHR', child: Text('KHR')),
                    ],
                    onChanged: (v) => setState(() => currency = v ?? 'USD'),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 10),
            TextField(
              controller: balCtrl,
              keyboardType: const TextInputType.numberWithOptions(decimal: true),
              decoration: InputDecoration(labelText: s.t('Opening Balance', 'សមតុល្យដើមគ្រា')),
            ),
            const SizedBox(height: 16),
            FilledButton(
              onPressed: () async {
                if (nameCtrl.text.trim().length < 2 || bankCtrl.text.trim().length < 2) return;
                final ok = await runAction(
                  context,
                  () => ref.read(apiClientProvider).postJson('/banking/accounts', data: {
                    'name': nameCtrl.text.trim(),
                    'bankName': bankCtrl.text.trim(),
                    'accountType': type,
                    'currency': currency,
                    'openingBalance': double.tryParse(balCtrl.text.trim()) ?? 0,
                  }),
                  success: s.t('Account created', 'បានបង្កើតគណនី'),
                );
                if (ok && ctx.mounted) {
                  Navigator.pop(ctx);
                  onCreated();
                }
              },
              child: Text(s.t('Create Account', 'បង្កើតគណនី')),
            ),
          ],
        ),
      ),
    ),
  );
}

class _QuickPill extends StatelessWidget {
  final IconData icon;
  final String label;
  final Color color;
  final VoidCallback onTap;
  const _QuickPill({required this.icon, required this.label, required this.color, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return Material(
      color: color.withValues(alpha: 0.1),
      borderRadius: BorderRadius.circular(14),
      child: InkWell(
        borderRadius: BorderRadius.circular(14),
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 10),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(icon, size: 17, color: color),
              const SizedBox(width: 7),
              Text(label, style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w700, color: color)),
            ],
          ),
        ),
      ),
    );
  }
}

IconData _accountIcon(String type) => switch (type) {
      'CASH' || 'PETTY_CASH' => Icons.payments_outlined,
      'DIGITAL_WALLET' => Icons.qr_code_2_rounded,
      'CREDIT_CARD' => Icons.credit_card_rounded,
      'UNDEPOSITED_FUNDS' => Icons.savings_outlined,
      _ => Icons.account_balance_rounded,
    };

Color _accountColor(String type) => switch (type) {
      'CASH' || 'PETTY_CASH' => NexoraColors.success,
      'DIGITAL_WALLET' => NexoraColors.accentPurple,
      'CREDIT_CARD' => NexoraColors.danger,
      'UNDEPOSITED_FUNDS' => NexoraColors.warning,
      _ => NexoraColors.primaryBlue,
    };
