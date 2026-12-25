import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../../core/l10n/app_strings.dart';
import '../../../core/network/api_client.dart';
import '../../../core/theme/app_theme.dart';
import '../../../core/widgets/ui.dart';

/// AutoBooks Customer Center (Phone + Tablet): Customers directory, CRM Leads, and quick links to Quotations, Deliveries & A/R.
class CustomerCenterScreen extends ConsumerStatefulWidget {
  const CustomerCenterScreen({super.key});

  @override
  ConsumerState<CustomerCenterScreen> createState() => _CustomerCenterScreenState();
}

class _CustomerCenterScreenState extends ConsumerState<CustomerCenterScreen> with SingleTickerProviderStateMixin {
  late final TabController _tabs = TabController(length: 2, vsync: this);
  final _searchCtl = TextEditingController();
  bool _loading = true;
  String? _error;
  List<Map<String, dynamic>> _customers = const [];
  List<Map<String, dynamic>> _leads = const [];
  int _newLeadsCount = 0;

  AppStrings get s => AppStrings.of(ref);

  @override
  void initState() {
    super.initState();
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
      final q = _searchCtl.text.trim();
      final results = await Future.wait([
        api.getJson('/commerce/customers', queryParameters: {if (q.isNotEmpty) 'q': q}),
        api.getJson('/crm/leads', queryParameters: {'status': 'NEW,CONTACTED,QUALIFIED', if (q.isNotEmpty) 'q': q}).catchError((_) => <String, dynamic>{}),
      ]);
      if (!mounted) return;
      final leads = results[1].list('items');
      final counts = results[1].obj('counts');
      setState(() {
        _customers = results[0].list('items');
        _leads = leads;
        _newLeadsCount = counts.integer('NEW');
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

  Future<void> _addCustomer() async {
    final nameCtl = TextEditingController();
    final phoneCtl = TextEditingController();
    final addressCtl = TextEditingController();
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
            Text(s.t('New Customer', 'អតិថិជនថ្មី'), style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w800)),
            const SizedBox(height: 12),
            TextField(controller: nameCtl, decoration: InputDecoration(labelText: s.t('Customer name *', 'ឈ្មោះអតិថិជន *'), isDense: true)),
            const SizedBox(height: 10),
            TextField(controller: phoneCtl, keyboardType: TextInputType.phone, decoration: InputDecoration(labelText: s.t('Phone', 'លេខទូរស័ព្ទ'), isDense: true)),
            const SizedBox(height: 10),
            TextField(controller: addressCtl, decoration: InputDecoration(labelText: s.t('Address (optional)', 'អាសយដ្ឋាន (ស្រេចចិត្ត)'), isDense: true)),
            const SizedBox(height: 14),
            SizedBox(
              width: double.infinity,
              child: FilledButton(
                onPressed: () => Navigator.pop(ctx, true),
                child: Text(s.t('Save Customer', 'រក្សាទុកអតិថិជន')),
              ),
            ),
          ],
        ),
      ),
    );
    final name = nameCtl.text.trim();
    final phone = phoneCtl.text.trim();
    final address = addressCtl.text.trim();
    nameCtl.dispose();
    phoneCtl.dispose();
    addressCtl.dispose();
    if (ok != true || name.isEmpty || !mounted) return;
    try {
      await ref.read(apiClientProvider).postJson('/commerce/customers', data: {
        'name': name,
        if (phone.isNotEmpty) 'phone': phone,
        if (address.isNotEmpty) 'address': address,
      });
      if (!mounted) return;
      showSnack(context, s.t('Customer added', 'បានបន្ថែមអតិថិជន'));
      await _load();
    } on ApiException catch (e) {
      if (mounted) showSnack(context, e.message, error: true);
    }
  }

  Future<void> _addLead() async {
    final nameCtl = TextEditingController();
    final phoneCtl = TextEditingController();
    final interestCtl = TextEditingController();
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
            Text(s.t('New Lead', 'លីដថ្មី'), style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w800)),
            const SizedBox(height: 12),
            TextField(controller: nameCtl, decoration: InputDecoration(labelText: s.t('Prospect name *', 'ឈ្មោះអតិថិជនសក្តានុពល *'), isDense: true)),
            const SizedBox(height: 10),
            TextField(controller: phoneCtl, keyboardType: TextInputType.phone, decoration: InputDecoration(labelText: s.t('Phone', 'លេខទូរស័ព្ទ'), isDense: true)),
            const SizedBox(height: 10),
            TextField(controller: interestCtl, decoration: InputDecoration(labelText: s.t('Interested in (optional)', 'ចំណាប់អារម្មណ៍ (ស្រេចចិត្ត)'), isDense: true)),
            const SizedBox(height: 14),
            SizedBox(
              width: double.infinity,
              child: FilledButton(
                onPressed: () => Navigator.pop(ctx, true),
                child: Text(s.t('Save Lead', 'រក្សាទុកលីដ')),
              ),
            ),
          ],
        ),
      ),
    );
    final name = nameCtl.text.trim();
    final phone = phoneCtl.text.trim();
    final interest = interestCtl.text.trim();
    nameCtl.dispose();
    phoneCtl.dispose();
    interestCtl.dispose();
    if (ok != true || name.isEmpty || !mounted) return;
    try {
      await ref.read(apiClientProvider).postJson('/crm/leads', data: {
        'name': name,
        'source': 'MANUAL',
        if (phone.isNotEmpty) 'phone': phone,
        if (interest.isNotEmpty) 'interest': interest,
      });
      if (!mounted) return;
      showSnack(context, s.t('Lead created', 'បានបង្កើតលីដ'));
      await _load();
    } on ApiException catch (e) {
      if (mounted) showSnack(context, e.message, error: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final isTablet = MediaQuery.sizeOf(context).width >= 700;

    return Scaffold(
      appBar: AppBar(
        title: Text(s.t('Customer Center', 'មជ្ឈមណ្ឌលអតិថិជន'), style: const TextStyle(fontWeight: FontWeight.w800)),
        actions: [
          IconButton(onPressed: _load, icon: const Icon(Icons.refresh_rounded)),
        ],
        bottom: TabBar(
          controller: _tabs,
          tabs: [
            Tab(text: '${s.t('Customers', 'អតិថិជន')} (${_customers.length})'),
            Tab(
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text('${s.t('Leads', 'លីដ')} (${_leads.length})'),
                  if (_newLeadsCount > 0) ...[
                    const SizedBox(width: 6),
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
                      decoration: BoxDecoration(color: NexoraColors.danger, borderRadius: BorderRadius.circular(99)),
                      child: Text('$_newLeadsCount', style: const TextStyle(fontSize: 10.5, fontWeight: FontWeight.w800, color: Colors.white)),
                    ),
                  ],
                ],
              ),
            ),
          ],
        ),
      ),
      floatingActionButton: FloatingActionButton.extended(
        onPressed: () => _tabs.index == 0 ? _addCustomer() : _addLead(),
        icon: const Icon(Icons.person_add_outlined),
        label: Text(_tabs.index == 0 ? s.t('Add Customer', 'បន្ថែមអតិថិជន') : s.t('New Lead', 'លីដថ្មី')),
      ),
      body: Column(
        children: [
          // Quick links + search bar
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
                        avatar: const Icon(Icons.request_quote_outlined, size: 16, color: NexoraColors.primaryBlue),
                        label: Text(s.t('Quotations', 'សម្រង់តម្លៃ')),
                        onPressed: () => context.push('/quotations'),
                      ),
                      const SizedBox(width: 8),
                      ActionChip(
                        avatar: const Icon(Icons.local_shipping_outlined, size: 16, color: Color(0xFF0284C7)),
                        label: Text(s.t('Deliveries', 'ដឹកជញ្ជូន')),
                        onPressed: () => context.push('/deliveries'),
                      ),
                      const SizedBox(width: 8),
                      ActionChip(
                        avatar: const Icon(Icons.account_balance_wallet_outlined, size: 16, color: NexoraColors.warning),
                        label: Text(s.t('Customers Owe', 'អតិថិជនជំពាក់')),
                        onPressed: () => context.push('/finance/receivables'),
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 8),
                TextField(
                  controller: _searchCtl,
                  onSubmitted: (_) => _load(),
                  decoration: InputDecoration(
                    hintText: s.t('Search customer or lead by name / phone…', 'ស្វែងរកអតិថិជន ឬលីដតាមឈ្មោះ / ទូរស័ព្ទ…'),
                    prefixIcon: const Icon(Icons.search, size: 20),
                    suffixIcon: _searchCtl.text.isNotEmpty
                        ? IconButton(
                            icon: const Icon(Icons.close, size: 18),
                            onPressed: () {
                              _searchCtl.clear();
                              _load();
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
                          _buildCustomers(isTablet),
                          _buildLeads(isTablet),
                        ],
                      ),
          ),
        ],
      ),
    );
  }

  Widget _buildCustomers(bool isTablet) {
    if (_customers.isEmpty) {
      return EmptyState(icon: Icons.groups_outlined, title: s.t('No customers yet', 'មិនទាន់មានអតិថិជនទេ'));
    }
    if (isTablet) {
      return RefreshIndicator(
        onRefresh: _load,
        child: GridView.builder(
          padding: const EdgeInsets.all(14),
          gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(crossAxisCount: 2, mainAxisSpacing: 10, crossAxisSpacing: 10, childAspectRatio: 2.9),
          itemCount: _customers.length,
          itemBuilder: (_, i) => _customerCard(_customers[i]),
        ),
      );
    }
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView.separated(
        padding: const EdgeInsets.all(14),
        itemCount: _customers.length,
        separatorBuilder: (_, _) => const SizedBox(height: 10),
        itemBuilder: (_, i) => _customerCard(_customers[i]),
      ),
    );
  }

  Widget _customerCard(Map<String, dynamic> c) {
    final owed = c.dbl('outstanding') > 0 ? c.dbl('outstanding') : c.dbl('outstandingBalance');
    final spent = c.dbl('totalSpent');
    final phone = c.strOrNull('phone');
    final type = c.strOrNull('customerType') ?? 'RETAIL';
    return Card(
      margin: EdgeInsets.zero,
      child: ListTile(
        onTap: () => _openCustomerDetail(c),
        leading: CircleAvatar(
          backgroundColor: NexoraColors.primaryBlue.withValues(alpha: 0.12),
          child: Text(
            (c.str('name').isNotEmpty ? c.str('name')[0] : '?').toUpperCase(),
            style: const TextStyle(fontWeight: FontWeight.w800, color: NexoraColors.primaryBlue),
          ),
        ),
        title: Text(c.str('name'), style: const TextStyle(fontWeight: FontWeight.w800), maxLines: 1, overflow: TextOverflow.ellipsis),
        subtitle: Text([if (phone != null && phone.isNotEmpty) phone, type].join(' · '), maxLines: 1, overflow: TextOverflow.ellipsis),
        trailing: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Column(
              mainAxisAlignment: MainAxisAlignment.center,
              crossAxisAlignment: CrossAxisAlignment.end,
              children: [
                if (spent > 0) Text(fmtMoney(spent, 'USD'), style: const TextStyle(fontWeight: FontWeight.w800)),
                if (owed > 0.009)
                  Text('${s.t('Owed', 'ជំពាក់')} ${fmtMoney(owed, 'USD')}', style: const TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: NexoraColors.danger)),
              ],
            ),
            const SizedBox(width: 4),
            const Icon(Icons.chevron_right, size: 18, color: NexoraColors.mutedText),
          ],
        ),
      ),
    );
  }

  Future<void> _openCustomerDetail(Map<String, dynamic> c) async {
    final id = c.str('id');
    final owed = c.dbl('outstanding') > 0 ? c.dbl('outstanding') : c.dbl('outstandingBalance');
    final spent = c.dbl('totalSpent');
    final ordersCount = c.integer('ordersCount');
    final phone = c.strOrNull('phone');
    final email = c.strOrNull('email');
    final address = c.strOrNull('address');
    final type = c.strOrNull('customerType') ?? 'RETAIL';

    final detailFuture = id.isEmpty
        ? Future.value(<String, dynamic>{})
        : ref.read(apiClientProvider).getJson('/crm/customers/$id').catchError((_) => <String, dynamic>{});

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
          future: detailFuture,
          builder: (_, snap) {
            final d = snap.data ?? const <String, dynamic>{};
            final timeline = d.list('timeline');
            final quotations = d.list('quotations');
            return ListView(
              controller: scrollCtl,
              padding: const EdgeInsets.fromLTRB(20, 4, 20, 28),
              children: [
                Row(
                  children: [
                    CircleAvatar(
                      radius: 24,
                      backgroundColor: NexoraColors.primaryBlue.withValues(alpha: 0.12),
                      child: Text(
                        (c.str('name').isNotEmpty ? c.str('name')[0] : '?').toUpperCase(),
                        style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800, color: NexoraColors.primaryBlue),
                      ),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(c.str('name'), style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
                          Text(type, style: const TextStyle(fontSize: 12.5, color: NexoraColors.mutedText)),
                        ],
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 14),
                Row(
                  children: [
                    Expanded(
                      child: _kpiBox(s.t('Total Spent', 'ចំណាយសរុប'), fmtMoney(spent, 'USD'), NexoraColors.primaryBlue),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: _kpiBox(s.t('Balance Owed', 'នៅជំពាក់'), fmtMoney(owed, 'USD'), owed > 0.009 ? NexoraColors.danger : NexoraColors.success),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: _kpiBox(s.t('Orders', 'ការបញ្ជាទិញ'), '$ordersCount', const Color(0xFF0284C7)),
                    ),
                  ],
                ),
                const SizedBox(height: 14),
                Card(
                  margin: EdgeInsets.zero,
                  child: Padding(
                    padding: const EdgeInsets.all(14),
                    child: Column(
                      children: [
                        if (phone != null && phone.isNotEmpty) _infoRow(Icons.phone_outlined, s.t('Phone', 'ទូរស័ព្ទ'), phone),
                        if (email != null && email.isNotEmpty) _infoRow(Icons.email_outlined, s.t('Email', 'អ៊ីមែល'), email),
                        if (address != null && address.isNotEmpty) _infoRow(Icons.location_on_outlined, s.t('Address', 'អាសយដ្ឋាន'), address),
                        if ((phone == null || phone.isEmpty) && (email == null || email.isEmpty) && (address == null || address.isEmpty))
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
                          context.push('/sell');
                        },
                        icon: const Icon(Icons.point_of_sale_outlined, size: 18),
                        label: Text(s.t('New Sale', 'លក់ថ្មី')),
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: OutlinedButton.icon(
                        onPressed: () {
                          Navigator.pop(ctx);
                          context.push('/finance/receivables');
                        },
                        icon: const Icon(Icons.account_balance_wallet_outlined, size: 18),
                        label: Text(s.t('Customers Owe', 'អតិថិជនជំពាក់')),
                      ),
                    ),
                  ],
                ),
                if (snap.connectionState == ConnectionState.waiting) ...[
                  const SizedBox(height: 20),
                  const Center(child: CircularProgressIndicator()),
                ] else if (timeline.isNotEmpty || quotations.isNotEmpty) ...[
                  const SizedBox(height: 18),
                  Text(s.t('Recent Activity & Orders', 'សកម្មភាព & ការបញ្ជាទិញថ្មីៗ'), style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 14)),
                  const SizedBox(height: 8),
                  for (final ev in timeline.take(12))
                    Card(
                      margin: const EdgeInsets.only(bottom: 8),
                      child: ListTile(
                        dense: true,
                        leading: const Icon(Icons.history_rounded, size: 18, color: NexoraColors.primaryBlue),
                        title: Text(ev.strOrNull('title') ?? ev.strOrNull('type') ?? 'Activity', maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w700)),
                        subtitle: Text(
                          [if (ev.strOrNull('summary') != null) ev.str('summary'), fmtDate(ev.date('at') ?? ev.date('createdAt'))].join(' · '),
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                        ),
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

  Widget _kpiBox(String label, String value, Color color) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 10),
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
              child: Text(value, style: TextStyle(fontSize: 15, fontWeight: FontWeight.w800, color: color)),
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

  Widget _buildLeads(bool isTablet) {
    if (_leads.isEmpty) {
      return EmptyState(icon: Icons.person_search_outlined, title: s.t('No active leads', 'មិនមានលីដកំពុងដំណើរការទេ'));
    }
    if (isTablet) {
      return RefreshIndicator(
        onRefresh: _load,
        child: GridView.builder(
          padding: const EdgeInsets.all(14),
          gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(crossAxisCount: 2, mainAxisSpacing: 10, crossAxisSpacing: 10, childAspectRatio: 2.9),
          itemCount: _leads.length,
          itemBuilder: (_, i) => _leadCard(_leads[i]),
        ),
      );
    }
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView.separated(
        padding: const EdgeInsets.all(14),
        itemCount: _leads.length,
        separatorBuilder: (_, _) => const SizedBox(height: 10),
        itemBuilder: (_, i) => _leadCard(_leads[i]),
      ),
    );
  }

  Widget _leadCard(Map<String, dynamic> l) {
    final status = l.str('status');
    final isNew = status == 'NEW';
    final est = l.dbl('estimatedValue');
    return Card(
      margin: EdgeInsets.zero,
      child: ListTile(
        leading: CircleAvatar(
          backgroundColor: (isNew ? NexoraColors.danger : NexoraColors.accentPurple).withValues(alpha: 0.12),
          child: Icon(Icons.person_search_outlined, color: isNew ? NexoraColors.danger : NexoraColors.accentPurple, size: 20),
        ),
        title: Text(l.str('name'), style: const TextStyle(fontWeight: FontWeight.w800), maxLines: 1, overflow: TextOverflow.ellipsis),
        subtitle: Text(
          [if (l.strOrNull('phone') != null) l.str('phone'), l.strOrNull('source') ?? 'MANUAL', if (l.strOrNull('interest') != null) l.str('interest')].join(' · '),
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
        ),
        trailing: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          crossAxisAlignment: CrossAxisAlignment.end,
          children: [
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
              decoration: BoxDecoration(
                color: (isNew ? NexoraColors.danger : NexoraColors.primaryBlue).withValues(alpha: 0.12),
                borderRadius: BorderRadius.circular(99),
              ),
              child: Text(status, style: TextStyle(fontSize: 10.5, fontWeight: FontWeight.w800, color: isNew ? NexoraColors.danger : NexoraColors.primaryBlue)),
            ),
            if (est > 0) ...[
              const SizedBox(height: 2),
              Text(fmtMoney(est, 'USD'), style: const TextStyle(fontSize: 11.5, fontWeight: FontWeight.w700)),
            ],
          ],
        ),
      ),
    );
  }
}
