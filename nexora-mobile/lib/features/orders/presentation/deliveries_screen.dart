import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../../core/l10n/app_strings.dart';
import '../../../core/network/api_client.dart';
import '../../../core/theme/app_theme.dart';
import '../../../core/widgets/ui.dart';

/// Deliveries board: Ready to send, On the way, Not received, and Delivered.
class DeliveriesScreen extends ConsumerStatefulWidget {
  const DeliveriesScreen({super.key});

  @override
  ConsumerState<DeliveriesScreen> createState() => _DeliveriesScreenState();
}

class _DeliveriesScreenState extends ConsumerState<DeliveriesScreen> with SingleTickerProviderStateMixin {
  late final TabController _tabs = TabController(length: 4, vsync: this);
  bool _loading = true;
  String? _error;
  bool _canWrite = false;
  Map<String, dynamic> _counts = const {};
  List<Map<String, dynamic>> _ready = const [];
  List<Map<String, dynamic>> _onTheWay = const [];
  List<Map<String, dynamic>> _problem = const [];
  List<Map<String, dynamic>> _delivered = const [];
  String? _busyOrderId;

  AppStrings get s => AppStrings.of(ref);

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _tabs.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final res = await ref.read(apiClientProvider).getJson('/mobile/deliveries');
      if (!mounted) return;
      setState(() {
        _canWrite = res['canWrite'] == true;
        _counts = res.obj('counts');
        _ready = res.list('ready');
        _onTheWay = res.list('onTheWay');
        _problem = res.list('problem');
        _delivered = res.list('delivered');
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

  Future<void> _openDispatchSheet(Map<String, dynamic> row, {required bool isEdit}) async {
    final orderId = row.str('id');
    final methodCtl = ValueNotifier<String>(row.strOrNull('deliveryMethod') ?? 'DRIVER');
    final courierCtl = TextEditingController(text: row.strOrNull('courierName') ?? '');
    final trackingCtl = TextEditingController(text: row.strOrNull('trackingNumber') ?? '');
    final driverCtl = TextEditingController(text: row.strOrNull('driverName') ?? '');
    final phoneCtl = TextEditingController(text: row.strOrNull('driverPhone') ?? '');
    final expectedRaw = row.strOrNull('expectedAt');
    final expectedCtl = TextEditingController(
      text: expectedRaw != null && expectedRaw.length >= 10 ? expectedRaw.substring(0, 10) : '',
    );
    final notesCtl = TextEditingController();

    final confirmed = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      useSafeArea: true,
      builder: (ctx) => Padding(
        padding: EdgeInsets.fromLTRB(16, 4, 16, MediaQuery.of(ctx).viewInsets.bottom + 16),
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                isEdit
                    ? s.t('Edit delivery details · ${row.str('orderNumber')}', 'កែព័ត៌មានដឹកជញ្ជូន · ${row.str('orderNumber')}')
                    : s.t('Send order · ${row.str('orderNumber')}', 'ផ្ញើការបញ្ជាទិញ · ${row.str('orderNumber')}'),
                style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w800),
              ),
              const SizedBox(height: 4),
              Text(
                '${row.str('customerName')}${row.strOrNull('customerPhone') != null ? ' · ${row.str('customerPhone')}' : ''}',
                style: const TextStyle(fontSize: 12.5, color: NexoraColors.mutedText),
              ),
              const SizedBox(height: 12),
              Text(s.t('Delivery method', 'វិធីដឹកជញ្ជូន'), style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w700)),
              const SizedBox(height: 6),
              ValueListenableBuilder<String>(
                valueListenable: methodCtl,
                builder: (_, current, _) => Wrap(
                  spacing: 8,
                  runSpacing: 6,
                  children: [
                    for (final entry in [
                      ('DRIVER', s.t('Driver', 'អ្នកដឹក')),
                      ('COURIER', s.t('Courier', 'ក្រុមហ៊ុនដឹក')),
                      ('TAXI', s.t('Taxi / Bus', 'តាក់ស៊ី')),
                      ('PICKUP', s.t('Pickup', 'មកយកផ្ទាល់')),
                    ])
                      ChoiceChip(
                        label: Text(entry.$2),
                        selected: current == entry.$1,
                        onSelected: (_) => methodCtl.value = entry.$1,
                      ),
                  ],
                ),
              ),
              const SizedBox(height: 10),
              TextField(
                controller: courierCtl,
                decoration: InputDecoration(
                  labelText: s.t('Courier / Company (e.g. J&T, Virak Buntham)', 'ក្រុមហ៊ុនដឹកជញ្ជូន (ឧ. J&T, វីរៈប៊ុនថាំ)'),
                  isDense: true,
                ),
              ),
              const SizedBox(height: 10),
              TextField(
                controller: trackingCtl,
                decoration: InputDecoration(
                  labelText: s.t('Tracking number', 'លេខតាមដាន'),
                  isDense: true,
                ),
              ),
              const SizedBox(height: 10),
              Row(
                children: [
                  Expanded(
                    child: TextField(
                      controller: driverCtl,
                      decoration: InputDecoration(labelText: s.t('Driver name', 'ឈ្មោះអ្នកដឹក'), isDense: true),
                    ),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: TextField(
                      controller: phoneCtl,
                      keyboardType: TextInputType.phone,
                      decoration: InputDecoration(labelText: s.t('Driver phone', 'ទូរស័ព្ទអ្នកដឹក'), isDense: true),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 10),
              TextField(
                controller: expectedCtl,
                readOnly: true,
                onTap: () async {
                  final now = DateTime.now();
                  final picked = await showDatePicker(
                    context: ctx,
                    initialDate: DateTime.tryParse(expectedCtl.text) ?? now,
                    firstDate: now.subtract(const Duration(days: 30)),
                    lastDate: now.add(const Duration(days: 365)),
                  );
                  if (picked != null) {
                    expectedCtl.text =
                        '${picked.year.toString().padLeft(4, '0')}-${picked.month.toString().padLeft(2, '0')}-${picked.day.toString().padLeft(2, '0')}';
                  }
                },
                decoration: InputDecoration(
                  labelText: s.t('Expected date (YYYY-MM-DD)', 'ថ្ងៃរំពឹងដល់ (YYYY-MM-DD)'),
                  suffixIcon: const Icon(Icons.calendar_today_outlined, size: 18),
                  isDense: true,
                ),
              ),
              if (!isEdit) ...[
                const SizedBox(height: 10),
                TextField(
                  controller: notesCtl,
                  decoration: InputDecoration(labelText: s.t('Notes (optional)', 'កំណត់ចំណាំ (ស្រេចចិត្ត)'), isDense: true),
                ),
              ],
              const SizedBox(height: 16),
              SizedBox(
                width: double.infinity,
                child: FilledButton.icon(
                  onPressed: () => Navigator.pop(ctx, true),
                  icon: Icon(isEdit ? Icons.save_outlined : Icons.local_shipping_outlined),
                  label: Text(isEdit ? s.t('Save changes', 'រក្សាទុកការផ្លាស់ប្តូរ') : s.t('Mark as Sent', 'បញ្ជាក់ថាបានផ្ញើ')),
                ),
              ),
            ],
          ),
        ),
      ),
    );

    if (confirmed != true || !mounted) {
      methodCtl.dispose();
      courierCtl.dispose();
      trackingCtl.dispose();
      driverCtl.dispose();
      phoneCtl.dispose();
      expectedCtl.dispose();
      notesCtl.dispose();
      return;
    }

    final payload = <String, dynamic>{
      'method': methodCtl.value,
      'courierName': courierCtl.text.trim().isEmpty ? null : courierCtl.text.trim(),
      'trackingNumber': trackingCtl.text.trim().isEmpty ? null : trackingCtl.text.trim(),
      'driverName': driverCtl.text.trim().isEmpty ? null : driverCtl.text.trim(),
      'driverPhone': phoneCtl.text.trim().isEmpty ? null : phoneCtl.text.trim(),
      'expectedAt': expectedCtl.text.trim().isEmpty ? null : expectedCtl.text.trim(),
      if (!isEdit && notesCtl.text.trim().isNotEmpty) 'notes': notesCtl.text.trim(),
    };

    methodCtl.dispose();
    courierCtl.dispose();
    trackingCtl.dispose();
    driverCtl.dispose();
    phoneCtl.dispose();
    expectedCtl.dispose();
    notesCtl.dispose();

    setState(() => _busyOrderId = orderId);
    try {
      final api = ref.read(apiClientProvider);
      if (isEdit) {
        await api.patchJson('/mobile/deliveries/$orderId', data: payload);
      } else {
        await api.postJson('/mobile/deliveries/$orderId/send', data: payload);
      }
      if (!mounted) return;
      showSnack(context, isEdit ? s.t('Delivery details updated', 'បានកែព័ត៌មានដឹកជញ្ជូន') : s.t('Marked as sent', 'បានបញ្ជាក់ថាបានផ្ញើ'));
      await _load();
    } on ApiException catch (e) {
      if (mounted) showSnack(context, e.message, error: true);
    } finally {
      if (mounted) setState(() => _busyOrderId = null);
    }
  }

  Future<void> _runSimpleAction(String orderId, String endpoint, String successMsg, {String? notes}) async {
    setState(() => _busyOrderId = orderId);
    try {
      await ref.read(apiClientProvider).postJson('/mobile/deliveries/$orderId/$endpoint', data: {
        if (notes != null && notes.trim().isNotEmpty) 'notes': notes.trim(),
      });
      if (!mounted) return;
      showSnack(context, successMsg);
      await _load();
    } on ApiException catch (e) {
      if (mounted) showSnack(context, e.message, error: true);
    } finally {
      if (mounted) setState(() => _busyOrderId = null);
    }
  }

  Future<void> _markNotReceived(Map<String, dynamic> row) async {
    final ctl = TextEditingController();
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(s.t('Not received · ${row.str('orderNumber')}', 'មិនទាន់ទទួល · ${row.str('orderNumber')}')),
        content: TextField(
          controller: ctl,
          maxLines: 2,
          decoration: InputDecoration(
            labelText: s.t('What happened? (e.g. phone off, wrong address)', 'មានបញ្ហាអ្វី? (ឧ. បិទទូរស័ព្ទ ខុសអាសយដ្ឋាន)'),
          ),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(s.t('Cancel', 'បោះបង់'))),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: NexoraColors.danger),
            onPressed: () => Navigator.pop(ctx, true),
            child: Text(s.t('Save issue', 'រក្សាទុក')),
          ),
        ],
      ),
    );
    final note = ctl.text.trim();
    ctl.dispose();
    if (ok == true && mounted) {
      await _runSimpleAction(row.str('id'), 'not-received', s.t('Marked as not received', 'បានកត់ត្រាថាមិនទាន់ទទួល'), notes: note);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final lateCount = _counts.integer('late');
    final codTotal = _counts.dbl('codTotal');

    return Scaffold(
      appBar: AppBar(
        title: Text(s.t('Deliveries', 'ដឹកជញ្ជូន'), style: const TextStyle(fontWeight: FontWeight.w800)),
        actions: [
          IconButton(
            tooltip: s.t('Refresh', 'ផ្ទុកឡើងវិញ'),
            onPressed: _load,
            icon: const Icon(Icons.refresh_rounded),
          ),
        ],
        bottom: TabBar(
          controller: _tabs,
          isScrollable: true,
          tabAlignment: TabAlignment.start,
          tabs: [
            Tab(text: '${s.t('Ready', 'ត្រៀមផ្ញើ')} (${_ready.length})'),
            Tab(text: '${s.t('On the way', 'កំពុងដឹក')} (${_onTheWay.length})'),
            Tab(text: '${s.t('Issues', 'មានបញ្ហា')} (${_problem.length})'),
            Tab(text: '${s.t('Delivered', 'បានដឹក')} (${_delivered.length})'),
          ],
        ),
      ),
      body: _loading
          ? const Center(child: CircularProgressIndicator())
          : _error != null
              ? ErrorState(error: _error!, onRetry: _load)
              : Column(
                  children: [
                    if (lateCount > 0 || codTotal > 0)
                      Container(
                        width: double.infinity,
                        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
                        color: Theme.of(context).cardColor,
                        child: Wrap(
                          spacing: 8,
                          runSpacing: 6,
                          children: [
                            if (lateCount > 0)
                              _SummaryPill(
                                icon: Icons.schedule_rounded,
                                color: NexoraColors.danger,
                                text: s.t('$lateCount late', 'យឺត $lateCount'),
                              ),
                            if (codTotal > 0)
                              _SummaryPill(
                                icon: Icons.payments_outlined,
                                color: NexoraColors.warning,
                                text: '${s.t('COD to collect', 'ប្រាក់ COD')}: ${fmtMoney(codTotal, 'USD')}',
                              ),
                          ],
                        ),
                      ),
                    Expanded(
                      child: TabBarView(
                        controller: _tabs,
                        children: [
                          _buildList(_ready, 'READY'),
                          _buildList(_onTheWay, 'SENT'),
                          _buildList(_problem, 'PROBLEM'),
                          _buildList(_delivered, 'DELIVERED'),
                        ],
                      ),
                    ),
                  ],
                ),
    );
  }

  Widget _buildList(List<Map<String, dynamic>> rows, String bucket) {
    if (rows.isEmpty) {
      return RefreshIndicator(
        onRefresh: _load,
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          children: [
            const SizedBox(height: 80),
            EmptyState(
              icon: Icons.local_shipping_outlined,
              title: s.t('No deliveries here', 'មិនមានការដឹកជញ្ជូននៅទីនេះទេ'),
              message: s.t('Pull down to refresh.', 'ទាញចុះក្រោមដើម្បីផ្ទុកឡើងវិញ។'),
            ),
          ],
        ),
      );
    }

    return RefreshIndicator(
      onRefresh: _load,
      child: ListView.separated(
        padding: const EdgeInsets.all(14),
        itemCount: rows.length,
        separatorBuilder: (_, _) => const SizedBox(height: 10),
        itemBuilder: (context, i) => _buildCard(rows[i], bucket),
      ),
    );
  }

  Widget _buildCard(Map<String, dynamic> row, String bucket) {
    final orderId = row.str('id');
    final orderNum = row.str('orderNumber');
    final currency = row.strOrNull('currency') ?? 'USD';
    final codAmount = row.dbl('codAmount');
    final isLate = row['late'] == true;
    final tracking = row.strOrNull('trackingNumber');
    final courier = row.strOrNull('courierName');
    final method = row.strOrNull('deliveryMethod');
    final driver = row.strOrNull('driverName');
    final driverPhone = row.strOrNull('driverPhone');
    final address = row.strOrNull('customerAddress');
    final issue = row.strOrNull('deliveryIssue');
    final expectedRaw = row.strOrNull('expectedAt');
    final busy = _busyOrderId == orderId;

    return Card(
      margin: EdgeInsets.zero,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(14),
        side: BorderSide(color: isLate ? NexoraColors.danger.withValues(alpha: 0.45) : Colors.grey.withValues(alpha: 0.16)),
      ),
      child: InkWell(
        borderRadius: BorderRadius.circular(14),
        onTap: () => context.push('/orders/$orderId'),
        child: Padding(
          padding: const EdgeInsets.all(14),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Expanded(
                    child: Text(
                      '$orderNum · ${row.str('customerName')}',
                      style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 14.5),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                  if (isLate)
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                      decoration: BoxDecoration(color: NexoraColors.danger.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(99)),
                      child: Text(s.t('Late', 'យឺត'), style: const TextStyle(fontSize: 11, fontWeight: FontWeight.w800, color: NexoraColors.danger)),
                    ),
                  if (codAmount > 0) ...[
                    const SizedBox(width: 6),
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                      decoration: BoxDecoration(color: NexoraColors.warning.withValues(alpha: 0.14), borderRadius: BorderRadius.circular(99)),
                      child: Text('COD ${fmtMoney(codAmount, currency)}', style: const TextStyle(fontSize: 11, fontWeight: FontWeight.w800, color: NexoraColors.warning)),
                    ),
                  ],
                ],
              ),
              const SizedBox(height: 4),
              Text(
                [
                  if (row.strOrNull('customerPhone') != null) row.str('customerPhone'),
                  '${row.integer('itemCount')} ${s.t('items', 'មុខ')}',
                  fmtMoney(row.dbl('grandTotal'), currency),
                ].join(' · '),
                style: const TextStyle(fontSize: 12.5, color: NexoraColors.mutedText),
              ),
              if (address != null && address.isNotEmpty) ...[
                const SizedBox(height: 6),
                Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Icon(Icons.location_on_outlined, size: 15, color: NexoraColors.mutedText),
                    const SizedBox(width: 4),
                    Expanded(child: Text(address, style: const TextStyle(fontSize: 12.5))),
                  ],
                ),
              ],
              if (courier != null || tracking != null || driver != null || method != null) ...[
                const SizedBox(height: 8),
                Container(
                  width: double.infinity,
                  padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  decoration: BoxDecoration(
                    color: NexoraColors.primaryBlue.withValues(alpha: 0.05),
                    borderRadius: BorderRadius.circular(10),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      if (courier != null || method != null)
                        Text(
                          [?courier, ?method].join(' · '),
                          style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: NexoraColors.primaryBlue),
                        ),
                      if (tracking != null && tracking.isNotEmpty)
                        Row(
                          children: [
                            Expanded(
                              child: Text(
                                '${s.t('Tracking', 'លេខតាមដាន')}: $tracking',
                                style: const TextStyle(fontSize: 12, fontFamily: 'monospace', fontWeight: FontWeight.w700),
                              ),
                            ),
                            IconButton(
                              visualDensity: VisualDensity.compact,
                              padding: EdgeInsets.zero,
                              constraints: const BoxConstraints(),
                              icon: const Icon(Icons.copy_rounded, size: 15),
                              onPressed: () {
                                Clipboard.setData(ClipboardData(text: tracking));
                                showSnack(context, s.t('Tracking copied', 'បានចម្លងលេខតាមដាន'));
                              },
                            ),
                          ],
                        ),
                      if (driver != null && driver.isNotEmpty)
                        Text(
                          '${s.t('Driver', 'អ្នកដឹក')}: $driver${driverPhone != null && driverPhone.isNotEmpty ? ' ($driverPhone)' : ''}',
                          style: const TextStyle(fontSize: 12, color: NexoraColors.mutedText),
                        ),
                      if (expectedRaw != null && expectedRaw.length >= 10)
                        Text(
                          '${s.t('Expected', 'រំពឹងដល់')}: ${expectedRaw.substring(0, 10)}',
                          style: const TextStyle(fontSize: 11.5, color: NexoraColors.mutedText),
                        ),
                    ],
                  ),
                ),
              ],
              if (issue != null && issue.isNotEmpty) ...[
                const SizedBox(height: 8),
                Container(
                  width: double.infinity,
                  padding: const EdgeInsets.all(8),
                  decoration: BoxDecoration(color: NexoraColors.danger.withValues(alpha: 0.08), borderRadius: BorderRadius.circular(8)),
                  child: Text(issue, style: const TextStyle(fontSize: 12, color: NexoraColors.danger, fontWeight: FontWeight.w600)),
                ),
              ],
              if (_canWrite && bucket != 'DELIVERED') ...[
                const SizedBox(height: 10),
                if (busy)
                  const LinearProgressIndicator()
                else
                  Wrap(
                    spacing: 8,
                    runSpacing: 6,
                    children: [
                      if (bucket == 'READY') ...[
                        FilledButton.icon(
                          style: FilledButton.styleFrom(visualDensity: VisualDensity.compact),
                          onPressed: () => _openDispatchSheet(row, isEdit: false),
                          icon: const Icon(Icons.local_shipping_outlined, size: 16),
                          label: Text(s.t('Send', 'ផ្ញើ')),
                        ),
                        OutlinedButton.icon(
                          style: OutlinedButton.styleFrom(visualDensity: VisualDensity.compact),
                          onPressed: () => _runSimpleAction(orderId, 'picked-up', s.t('Marked as picked up', 'បានបញ្ជាក់ថាមកយករួច')),
                          icon: const Icon(Icons.storefront_outlined, size: 16),
                          label: Text(s.t('Picked up', 'មកយករួច')),
                        ),
                      ],
                      if (bucket == 'SENT' || bucket == 'PROBLEM') ...[
                        FilledButton.icon(
                          style: FilledButton.styleFrom(
                            backgroundColor: NexoraColors.success,
                            visualDensity: VisualDensity.compact,
                          ),
                          onPressed: () => _runSimpleAction(orderId, 'delivered', s.t('Marked as delivered', 'បានបញ្ជាក់ថាដឹកដល់')),
                          icon: const Icon(Icons.check_circle_outline, size: 16),
                          label: Text(s.t('Delivered', 'ដឹកដល់ហើយ')),
                        ),
                        OutlinedButton.icon(
                          style: OutlinedButton.styleFrom(visualDensity: VisualDensity.compact),
                          onPressed: () => _openDispatchSheet(row, isEdit: true),
                          icon: const Icon(Icons.edit_outlined, size: 16),
                          label: Text(s.t('Tracking', 'លេខតាមដាន')),
                        ),
                      ],
                      if (bucket == 'SENT')
                        TextButton.icon(
                          style: TextButton.styleFrom(foregroundColor: NexoraColors.danger, visualDensity: VisualDensity.compact),
                          onPressed: () => _markNotReceived(row),
                          icon: const Icon(Icons.report_problem_outlined, size: 16),
                          label: Text(s.t('Not received', 'មិនទាន់ទទួល')),
                        ),
                    ],
                  ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

class _SummaryPill extends StatelessWidget {
  final IconData icon;
  final Color color;
  final String text;
  const _SummaryPill({required this.icon, required this.color, required this.text});

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
      decoration: BoxDecoration(color: color.withValues(alpha: 0.1), borderRadius: BorderRadius.circular(99)),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 14, color: color),
          const SizedBox(width: 5),
          Text(text, style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: color)),
        ],
      ),
    );
  }
}
