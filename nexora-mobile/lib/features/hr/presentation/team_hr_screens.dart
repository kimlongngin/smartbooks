import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:url_launcher/url_launcher.dart';
import '../../../core/l10n/app_strings.dart';
import '../../../core/network/api_client.dart';
import '../../../core/theme/app_theme.dart';
import '../../../core/widgets/pdf_view.dart';
import '../../../core/widgets/ui.dart';
import '../../auth/presentation/auth_provider.dart';

/// HR for owners and managers on a phone or tablet: the staff directory (with today's attendance, call/SMS,
/// profile, leave balances, add a new employee) and the daily attendance board (mark who came, approve
/// corrections and overtime, print the monthly register). On a tablet the directory shows list and profile side
/// by side.

const _tabletWidth = 840.0;

typedef _StaffQuery = ({String q, String status});

final _staffProvider = FutureProvider.autoDispose.family<Map<String, dynamic>, _StaffQuery>(
  (ref, q) => scopedApi(ref).getJson('/mobile/hr/employees', queryParameters: {'q': q.q.isEmpty ? null : q.q, 'status': q.status}),
);

final _employeeProvider = FutureProvider.autoDispose.family<Map<String, dynamic>, String>(
  (ref, id) => scopedApi(ref).getJson('/mobile/hr/employees/$id'),
);

final _dayProvider = FutureProvider.autoDispose.family<Map<String, dynamic>, String>(
  (ref, date) => scopedApi(ref).getJson('/mobile/hr/attendance/day', queryParameters: {'date': date}),
);

String _initials(String name) {
  final parts = name.trim().split(RegExp(r'\s+')).where((p) => p.isNotEmpty).toList();
  if (parts.isEmpty) return '?';
  return (parts.first[0] + (parts.length > 1 ? parts.last[0] : '')).toUpperCase();
}

String _statusLabel(AppStrings s, String? status, {String? leaveType}) {
  switch (status) {
    case 'PRESENT':
      return s.t('Present', 'មានវត្តមាន');
    case 'LATE':
      return s.t('Late', 'យឺត');
    case 'ABSENT':
      return s.t('Absent', 'អវត្តមាន');
    case 'ON_LEAVE':
      return s.t('On leave', 'ឈប់សម្រាក');
    case 'MISSING_CHECKIN':
      return s.t('No check-in', 'មិនបានចុះឈ្មោះចូល');
    case 'MISSING_CHECKOUT':
      return s.t('No check-out', 'មិនបានចុះឈ្មោះចេញ');
    case 'HOLIDAY_WORK':
      return s.t('Holiday work', 'ធ្វើការថ្ងៃឈប់');
    case null:
      return leaveType != null ? s.t('Leave: ${humanize(leaveType)}', 'ច្បាប់៖ ${humanize(leaveType)}') : s.t('Not marked', 'មិនទាន់កត់');
    default:
      return humanize(status);
  }
}

Color _statusColor(String? status, {String? leaveType}) {
  if (status == null) return leaveType != null ? NexoraColors.accentPurple : NexoraColors.mutedText;
  if (status == 'ON_LEAVE') return NexoraColors.accentPurple;
  return statusColor(status);
}

Future<void> _launch(BuildContext context, Uri uri) async {
  try {
    final ok = await launchUrl(uri);
    if (!ok && context.mounted) showSnack(context, uri.path, error: true);
  } catch (_) {
    if (context.mounted) showSnack(context, uri.path, error: true);
  }
}

class _Avatar extends StatelessWidget {
  final String name;
  final Color color;
  final double size;
  const _Avatar(this.name, {required this.color, this.size = 42});

  @override
  Widget build(BuildContext context) {
    return Stack(
      clipBehavior: Clip.none,
      children: [
        CircleAvatar(
          radius: size / 2,
          backgroundColor: NexoraColors.primaryBlue.withValues(alpha: 0.12),
          child: Text(_initials(name), style: TextStyle(fontWeight: FontWeight.w800, color: NexoraColors.primaryBlue, fontSize: size * 0.34)),
        ),
        Positioned(
          right: -1,
          bottom: -1,
          child: Container(
            width: size * 0.3,
            height: size * 0.3,
            decoration: BoxDecoration(color: color, shape: BoxShape.circle, border: Border.all(color: Colors.white, width: 2)),
          ),
        ),
      ],
    );
  }
}

// ───────────────────────── Staff directory ─────────────────────────

class EmployeesScreen extends ConsumerStatefulWidget {
  const EmployeesScreen({super.key});

  @override
  ConsumerState<EmployeesScreen> createState() => _EmployeesScreenState();
}

class _EmployeesScreenState extends ConsumerState<EmployeesScreen> {
  String _q = '';
  String _status = 'CURRENT';
  String? _dept;
  String? _selected; // tablet: the profile shown on the right

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final query = (q: _q, status: _status);
    final async = ref.watch(_staffProvider(query));
    final wide = MediaQuery.sizeOf(context).width >= _tabletWidth;
    final canWrite = async.valueOrNull?.flag('canWrite') ?? false;

    final list = AsyncView<Map<String, dynamic>>(
      value: async,
      onRetry: () => ref.invalidate(_staffProvider(query)),
      builder: (d) {
        final all = d.list('employees');
        final rows = _dept == null ? all : all.where((e) => e.str('department') == _dept).toList();
        final depts = d.list('departments');
        final inToday = all.where((e) => ['PRESENT', 'LATE', 'HOLIDAY_WORK'].contains(e.obj('today').strOrNull('status'))).length;
        return RefreshIndicator(
          onRefresh: () async {
            final _ = await ref.refresh(_staffProvider(query).future);
          },
          child: ListView(
            padding: const EdgeInsets.fromLTRB(12, 8, 12, 96),
            children: [
              TextField(
                key: const Key('staff-search'),
                decoration: InputDecoration(
                  prefixIcon: const Icon(Icons.search),
                  hintText: s.t('Name, code, phone, department', 'ឈ្មោះ លេខកូដ ទូរស័ព្ទ ផ្នែក'),
                  border: const OutlineInputBorder(),
                  isDense: true,
                ),
                onSubmitted: (v) => setState(() => _q = v.trim()),
                onChanged: (v) {
                  if (v.isEmpty) setState(() => _q = '');
                },
              ),
              const SizedBox(height: 8),
              SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                child: Row(
                  children: [
                    for (final st in [('CURRENT', s.t('Current', 'បច្ចុប្បន្ន')), ('FORMER', s.t('Left', 'បានឈប់')), ('ALL', s.t('All', 'ទាំងអស់'))]) ...[
                      ChoiceChip(label: Text(st.$2), selected: _status == st.$1, onSelected: (_) => setState(() => _status = st.$1)),
                      const SizedBox(width: 6),
                    ],
                    const SizedBox(width: 6),
                    for (final dp in depts) ...[
                      FilterChip(
                        label: Text('${dp.str('name')} ${dp.integer('count')}'),
                        selected: _dept == dp.str('name'),
                        onSelected: (on) => setState(() => _dept = on ? dp.str('name') : null),
                      ),
                      const SizedBox(width: 6),
                    ],
                  ],
                ),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(4, 8, 4, 4),
                child: Text(
                  '${rows.length} ${s.t('staff', 'បុគ្គលិក')} · $inToday ${s.t('at work today', 'កំពុងធ្វើការថ្ងៃនេះ')}',
                  style: const TextStyle(color: NexoraColors.mutedText, fontWeight: FontWeight.w600),
                ),
              ),
              if (rows.isEmpty)
                EmptyState(icon: Icons.badge_outlined, title: s.t('No staff found', 'រកមិនឃើញបុគ្គលិក')),
              for (final e in rows)
                Card(
                  margin: const EdgeInsets.only(bottom: 6),
                  color: wide && _selected == e.str('id') ? NexoraColors.primaryBlue.withValues(alpha: 0.06) : null,
                  child: ListTile(
                    key: Key('staff-${e.str('id')}'),
                    onTap: () => wide ? setState(() => _selected = e.str('id')) : context.push('/hr/employees/${e.str('id')}'),
                    leading: _Avatar(
                      e.str('name'),
                      color: _statusColor(e.obj('today').strOrNull('status'), leaveType: e.strOrNull('onLeaveToday')),
                    ),
                    title: Text(e.str('name'), style: const TextStyle(fontWeight: FontWeight.w700)),
                    subtitle: Text(
                      [e.str('position'), e.str('department'), e.str('employeeCode')].where((x) => x.isNotEmpty).join(' · '),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                    trailing: Column(
                      mainAxisAlignment: MainAxisAlignment.center,
                      crossAxisAlignment: CrossAxisAlignment.end,
                      children: [
                        StatusPill(
                          _statusLabel(s, e.obj('today').strOrNull('status'), leaveType: e.strOrNull('onLeaveToday')),
                          color: _statusColor(e.obj('today').strOrNull('status'), leaveType: e.strOrNull('onLeaveToday')),
                        ),
                        if (e.obj('today').date('firstCheckIn') != null)
                          Text(fmtTime(e.obj('today').date('firstCheckIn')), style: const TextStyle(fontSize: 11, color: NexoraColors.mutedText)),
                      ],
                    ),
                  ),
                ),
            ],
          ),
        );
      },
    );

    return Scaffold(
      appBar: AppBar(
        title: Text(s.t('Employees', 'បុគ្គលិក')),
        actions: [
          IconButton(
            tooltip: s.t('Attendance today', 'វត្តមានថ្ងៃនេះ'),
            onPressed: () => context.push('/hr/attendance'),
            icon: const Icon(Icons.how_to_reg_outlined),
          ),
        ],
      ),
      floatingActionButton: canWrite
          ? FloatingActionButton.extended(
              key: const Key('staff-add'),
              onPressed: () async {
                final id = await Navigator.of(context, rootNavigator: true).push<String>(
                  MaterialPageRoute(fullscreenDialog: true, builder: (_) => const AddEmployeeScreen()),
                );
                ref.invalidate(_staffProvider);
                if (id == null || !mounted) return;
                if (wide) {
                  setState(() => _selected = id);
                } else {
                  this.context.push('/hr/employees/$id');
                }
              },
              icon: const Icon(Icons.person_add_alt_1),
              label: Text(s.t('Add employee', 'បន្ថែមបុគ្គលិក')),
            )
          : null,
      body: wide
          ? Row(
              children: [
                SizedBox(width: 400, child: list),
                const VerticalDivider(width: 1),
                Expanded(
                  child: _selected == null
                      ? EmptyState(icon: Icons.badge_outlined, title: s.t('Choose a person', 'ជ្រើសបុគ្គលិកម្នាក់'))
                      : EmployeeProfileView(key: ValueKey(_selected), id: _selected!),
                ),
              ],
            )
          : list,
    );
  }
}

/// Full-screen profile (phone).
class EmployeeDetailScreen extends ConsumerWidget {
  final String id;
  const EmployeeDetailScreen({super.key, required this.id});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    return Scaffold(
      appBar: AppBar(title: Text(s.t('Employee', 'បុគ្គលិក'))),
      body: EmployeeProfileView(id: id),
    );
  }
}

class EmployeeProfileView extends ConsumerWidget {
  final String id;
  const EmployeeProfileView({super.key, required this.id});

  Future<void> _editContact(BuildContext context, WidgetRef ref, Map<String, dynamic> e) async {
    final s = AppStrings.of(ref);
    final first = TextEditingController(text: e.str('firstName'));
    final last = TextEditingController(text: e.str('lastName'));
    final km = TextEditingController(text: e.str('fullNameKm'));
    final phone = TextEditingController(text: e.str('phone'));
    final email = TextEditingController(text: e.str('email'));
    final ok = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (ctx) => Padding(
        padding: EdgeInsets.fromLTRB(16, 0, 16, 16 + MediaQuery.viewInsetsOf(ctx).bottom),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(s.t('Edit contact', 'កែទំនាក់ទំនង'), style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w800)),
            const SizedBox(height: 12),
            Row(children: [
              Expanded(child: TextField(controller: first, decoration: InputDecoration(labelText: s.t('First name', 'នាម'), border: const OutlineInputBorder()))),
              const SizedBox(width: 10),
              Expanded(child: TextField(controller: last, decoration: InputDecoration(labelText: s.t('Last name', 'គោត្តនាម'), border: const OutlineInputBorder()))),
            ]),
            const SizedBox(height: 10),
            TextField(controller: km, decoration: InputDecoration(labelText: s.t('Name in Khmer', 'ឈ្មោះជាខ្មែរ'), border: const OutlineInputBorder())),
            const SizedBox(height: 10),
            TextField(controller: phone, keyboardType: TextInputType.phone, decoration: InputDecoration(labelText: s.t('Phone', 'ទូរស័ព្ទ'), border: const OutlineInputBorder())),
            const SizedBox(height: 10),
            TextField(controller: email, keyboardType: TextInputType.emailAddress, decoration: InputDecoration(labelText: 'Email', border: const OutlineInputBorder())),
            const SizedBox(height: 14),
            FilledButton(
              style: FilledButton.styleFrom(minimumSize: const Size(0, 48)),
              onPressed: () => Navigator.pop(ctx, true),
              child: Text(s.t('Save', 'រក្សាទុក')),
            ),
          ],
        ),
      ),
    );
    if (ok != true || !context.mounted) return;
    final saved = await runAction(
      context,
      () => ref.read(apiClientProvider).patchJson('/mobile/hr/employees/$id', data: {
        'firstName': first.text.trim(),
        'lastName': last.text.trim(),
        'fullNameKm': km.text.trim(),
        'phone': phone.text.trim(),
        'email': email.text.trim(),
      }),
      success: s.t('Saved', 'បានរក្សាទុក'),
    );
    if (saved) {
      ref.invalidate(_employeeProvider(id));
      ref.invalidate(_staffProvider);
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final async = ref.watch(_employeeProvider(id));
    return AsyncView<Map<String, dynamic>>(
      value: async,
      onRetry: () => ref.invalidate(_employeeProvider(id)),
      builder: (d) {
        final e = d.obj('employee');
        final m = d.obj('month');
        final days = d.list('days');
        final leaves = d.list('leaves');
        final ot = d.list('overtime');
        final phone = e.strOrNull('phone');
        final email = e.strOrNull('email');
        final today = days.isNotEmpty && days.first.str('workDate') == isoDay(DateTime.now()) ? days.first : null;
        return RefreshIndicator(
          onRefresh: () async {
            final _ = await ref.refresh(_employeeProvider(id).future);
          },
          child: ListView(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 32),
            children: [
              Row(
                children: [
                  _Avatar(e.str('name'), color: _statusColor(today?.strOrNull('status')), size: 60),
                  const SizedBox(width: 14),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(e.str('name'), style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w800)),
                        if (e.strOrNull('fullNameKm') != null) Text(e.str('fullNameKm'), style: const TextStyle(color: NexoraColors.mutedText)),
                        Text('${e.str('position')} · ${e.str('department')}', style: const TextStyle(fontWeight: FontWeight.w600)),
                        const SizedBox(height: 4),
                        Wrap(spacing: 6, children: [
                          StatusPill.forStatus(e.str('status')),
                          StatusPill(humanize(e.str('employmentType')), color: NexoraColors.primaryBlue),
                          StatusPill(e.str('employeeCode'), color: NexoraColors.mutedText),
                        ]),
                      ],
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 12),
              Row(
                children: [
                  if (phone != null) ...[
                    Expanded(
                      child: FilledButton.tonalIcon(
                        onPressed: () => _launch(context, Uri(scheme: 'tel', path: phone)),
                        icon: const Icon(Icons.call),
                        label: Text(s.t('Call', 'ហៅ')),
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: FilledButton.tonalIcon(
                        onPressed: () => _launch(context, Uri(scheme: 'sms', path: phone)),
                        icon: const Icon(Icons.sms_outlined),
                        label: const Text('SMS'),
                      ),
                    ),
                    const SizedBox(width: 8),
                  ],
                  if (email != null) ...[
                    IconButton.filledTonal(onPressed: () => _launch(context, Uri(scheme: 'mailto', path: email)), icon: const Icon(Icons.mail_outline)),
                    const SizedBox(width: 8),
                  ],
                  IconButton.outlined(
                    key: const Key('staff-edit'),
                    tooltip: s.t('Edit contact', 'កែទំនាក់ទំនង'),
                    onPressed: () => _editContact(context, ref, e),
                    icon: const Icon(Icons.edit_outlined),
                  ),
                ],
              ),
              SectionTitle(s.t('Last 31 days', '៣១ ថ្ងៃចុងក្រោយ')),
              AutoGrid(columns: MediaQuery.sizeOf(context).width >= 600 ? 4 : 2, children: [
                StatCard(label: s.t('Present', 'មានវត្តមាន'), value: '${m.integer('present') + m.integer('late')}', icon: Icons.how_to_reg, color: NexoraColors.success),
                StatCard(label: s.t('Late', 'យឺត'), value: '${m.integer('late')}', hint: '${m.integer('lateMinutes')} ${s.t('min', 'នាទី')}', icon: Icons.schedule, color: NexoraColors.warning),
                StatCard(label: s.t('Absent', 'អវត្តមាន'), value: '${m.integer('absent')}', icon: Icons.person_off_outlined, color: NexoraColors.danger),
                StatCard(label: s.t('Leave', 'ច្បាប់'), value: '${m.integer('leave')}', hint: '${m.dbl('hours').toStringAsFixed(0)} h ${s.t('worked', 'ធ្វើការ')}', icon: Icons.event_busy, color: NexoraColors.accentPurple),
              ]),
              SectionTitle(s.t('Leave balance', 'ច្បាប់នៅសល់')),
              Card(
                margin: EdgeInsets.zero,
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
                  child: Column(children: [
                    InfoRow(s.t('Annual leave', 'ច្បាប់ប្រចាំឆ្នាំ'), '${e.dbl('annualLeaveBalance').toStringAsFixed(1)} ${s.t('days', 'ថ្ងៃ')}', bold: true),
                    InfoRow(s.t('Sick leave', 'ច្បាប់ឈឺ'), '${e.dbl('sickLeaveBalance').toStringAsFixed(1)} ${s.t('days', 'ថ្ងៃ')}'),
                  ]),
                ),
              ),
              SectionTitle(s.t('Job', 'ការងារ')),
              Card(
                margin: EdgeInsets.zero,
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
                  child: Column(children: [
                    InfoRow(s.t('Started', 'ចាប់ផ្តើម'), fmtDate(e.date('hireDate'))),
                    if (e.strOrNull('managerName') != null) InfoRow(s.t('Manager', 'អ្នកគ្រប់គ្រង'), e.str('managerName')),
                    InfoRow(s.t('App login', 'គណនីកម្មវិធី'), e.strOrNull('appLogin') ?? s.t('Not linked', 'មិនទាន់ភ្ជាប់')),
                    if (phone != null) InfoRow(s.t('Phone', 'ទូរស័ព្ទ'), phone),
                    if (e.containsKey('baseSalary')) ...[
                      InfoRow(s.t('Base pay', 'ប្រាក់ខែគោល'), '${fmtMoney(e.dbl('baseSalary'), e.str('currency', 'USD'))} / ${humanize(e.str('payBasis'))}', bold: true),
                      InfoRow(s.t('Paid by', 'បង់តាម'), [humanize(e.str('paymentMethod')), if (e.strOrNull('bankName') != null) e.str('bankName'), if (e.strOrNull('bankAccountLast4') != null) '••${e.str('bankAccountLast4')}'].join(' · ')),
                    ],
                  ]),
                ),
              ),
              if (days.isNotEmpty) ...[
                SectionTitle(s.t('Attendance', 'វត្តមាន')),
                Card(
                  margin: EdgeInsets.zero,
                  child: Column(children: [
                    for (final day in days.take(14))
                      ListTile(
                        dense: true,
                        title: Text(fmtDate(DateTime.tryParse(day.str('workDate')))),
                        subtitle: Text('${fmtTime(day.date('firstCheckIn'))} → ${fmtTime(day.date('lastCheckOut'))} · ${day.dbl('actualHours').toStringAsFixed(1)} h'
                            '${day.integer('lateMinutes') > 0 ? ' · ${day.integer('lateMinutes')} ${s.t('min late', 'នាទីយឺត')}' : ''}'),
                        trailing: StatusPill(_statusLabel(s, day.str('status')), color: _statusColor(day.str('status'))),
                      ),
                  ]),
                ),
              ],
              if (leaves.isNotEmpty) ...[
                SectionTitle(s.t('Leave requests', 'សំណើច្បាប់')),
                for (final l in leaves)
                  ActionTile(
                    icon: Icons.event_busy_outlined,
                    color: statusColor(l.str('status')),
                    title: '${humanize(l.str('leaveType'))} · ${l.dbl('days').toStringAsFixed(1)} ${s.t('days', 'ថ្ងៃ')}',
                    subtitle: '${fmtDateShort(l.date('startDate'))} → ${fmtDate(l.date('endDate'))}${l.strOrNull('reason') == null ? '' : ' · ${l.str('reason')}'}',
                    trailing: StatusPill.forStatus(l.str('status')),
                  ),
              ],
              if (ot.isNotEmpty) ...[
                SectionTitle(s.t('Overtime', 'ថែមម៉ោង')),
                for (final o in ot)
                  ActionTile(
                    icon: Icons.more_time,
                    color: statusColor(o.str('status')),
                    title: '${fmtDate(o.date('workDate'))} · ${o.dbl('requestedHours').toStringAsFixed(1)} h',
                    subtitle: o.strOrNull('reason'),
                    trailing: StatusPill.forStatus(o.str('status')),
                  ),
              ],
            ],
          ),
        );
      },
    );
  }
}

// ───────────────────────── Add employee ─────────────────────────

class AddEmployeeScreen extends ConsumerStatefulWidget {
  const AddEmployeeScreen({super.key});

  @override
  ConsumerState<AddEmployeeScreen> createState() => _AddEmployeeScreenState();
}

class _AddEmployeeScreenState extends ConsumerState<AddEmployeeScreen> {
  final _form = GlobalKey<FormState>();
  final _first = TextEditingController();
  final _last = TextEditingController();
  final _km = TextEditingController();
  final _phone = TextEditingController();
  final _email = TextEditingController();
  final _dept = TextEditingController(text: 'Operations');
  final _position = TextEditingController(text: 'Staff');
  final _salary = TextEditingController();
  final _bank = TextEditingController();
  final _account = TextEditingController();
  String _type = 'FULL_TIME';
  String _basis = 'MONTHLY';
  String _currency = 'USD';
  String _payBy = 'CASH';
  DateTime _hired = DateTime.now();
  bool _saving = false;

  AppStrings get s => AppStrings.of(ref);

  @override
  void dispose() {
    for (final c in [_first, _last, _km, _phone, _email, _dept, _position, _salary, _bank, _account]) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _save() async {
    if (!(_form.currentState?.validate() ?? false) || _saving) return;
    setState(() => _saving = true);
    try {
      final res = await ref.read(apiClientProvider).postJson('/payroll/employees', data: {
        'firstName': _first.text.trim(),
        'lastName': _last.text.trim(),
        'fullNameKm': _km.text.trim().isEmpty ? null : _km.text.trim(),
        'phone': _phone.text.trim().isEmpty ? null : _phone.text.trim(),
        'email': _email.text.trim(),
        'department': _dept.text.trim().isEmpty ? 'Operations' : _dept.text.trim(),
        'position': _position.text.trim().isEmpty ? 'Staff' : _position.text.trim(),
        'employmentType': _type,
        'payBasis': _basis,
        'baseSalary': double.tryParse(_salary.text.trim()) ?? 0,
        'currency': _currency,
        'hireDate': isoDay(_hired),
        'paymentMethod': _payBy,
        'bankName': _bank.text.trim().isEmpty ? null : _bank.text.trim(),
        'bankAccountNumber': _account.text.trim().isEmpty ? null : _account.text.trim(),
      });
      if (!mounted) return;
      final emp = res.obj('employee');
      showSnack(context, s.t('Added ${emp.str('firstName')} (${emp.str('employeeCode')})', 'បានបន្ថែម ${emp.str('firstName')} (${emp.str('employeeCode')})'));
      Navigator.pop(context, emp.str('id'));
    } on ApiException catch (e) {
      if (mounted) showSnack(context, e.message, error: true);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  InputDecoration _dec(String label) => InputDecoration(labelText: label, border: const OutlineInputBorder());

  @override
  Widget build(BuildContext context) {
    final req = s.t('Required', 'ត្រូវបំពេញ');
    final wide = MediaQuery.sizeOf(context).width >= 600;
    Widget pair(Widget a, Widget b) => wide
        ? Row(crossAxisAlignment: CrossAxisAlignment.start, children: [Expanded(child: a), const SizedBox(width: 10), Expanded(child: b)])
        : Column(children: [a, const SizedBox(height: 12), b]);
    return Scaffold(
      appBar: AppBar(title: Text(s.t('New employee', 'បុគ្គលិកថ្មី'))),
      body: Form(
        key: _form,
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 760),
            child: ListView(
              padding: const EdgeInsets.fromLTRB(16, 12, 16, 32),
              children: [
                pair(
                  TextFormField(key: const Key('emp-first'), controller: _first, decoration: _dec(s.t('First name', 'នាម')), validator: (v) => (v ?? '').trim().isEmpty ? req : null),
                  TextFormField(key: const Key('emp-last'), controller: _last, decoration: _dec(s.t('Last name', 'គោត្តនាម')), validator: (v) => (v ?? '').trim().isEmpty ? req : null),
                ),
                const SizedBox(height: 12),
                TextFormField(controller: _km, decoration: _dec(s.t('Full name in Khmer', 'ឈ្មោះពេញជាខ្មែរ'))),
                const SizedBox(height: 12),
                pair(
                  TextFormField(controller: _phone, keyboardType: TextInputType.phone, decoration: _dec(s.t('Phone', 'ទូរស័ព្ទ'))),
                  TextFormField(
                    controller: _email,
                    keyboardType: TextInputType.emailAddress,
                    decoration: _dec('Email'),
                    validator: (v) => (v ?? '').trim().isEmpty || (v ?? '').contains('@') ? null : s.t('Check the email', 'ពិនិត្យអ៊ីមែល'),
                  ),
                ),
                SectionTitle(s.t('Job', 'ការងារ')),
                pair(
                  TextFormField(controller: _dept, decoration: _dec(s.t('Department', 'ផ្នែក'))),
                  TextFormField(controller: _position, decoration: _dec(s.t('Position', 'តួនាទី'))),
                ),
                const SizedBox(height: 12),
                pair(
                  DropdownButtonFormField<String>(
                    initialValue: _type,
                    decoration: _dec(s.t('Type', 'ប្រភេទ')),
                    items: [
                      DropdownMenuItem(value: 'FULL_TIME', child: Text(s.t('Full time', 'ពេញម៉ោង'))),
                      DropdownMenuItem(value: 'PART_TIME', child: Text(s.t('Part time', 'ក្រៅម៉ោង'))),
                      DropdownMenuItem(value: 'CONTRACT', child: Text(s.t('Contract', 'កិច្ចសន្យា'))),
                      DropdownMenuItem(value: 'INTERN', child: Text(s.t('Intern', 'កម្មសិក្សា'))),
                    ],
                    onChanged: (v) => setState(() => _type = v ?? 'FULL_TIME'),
                  ),
                  OutlinedButton.icon(
                    style: OutlinedButton.styleFrom(minimumSize: const Size(double.infinity, 56)),
                    onPressed: () async {
                      final d = await showDatePicker(context: context, initialDate: _hired, firstDate: DateTime(2000), lastDate: DateTime.now().add(const Duration(days: 120)));
                      if (d != null) setState(() => _hired = d);
                    },
                    icon: const Icon(Icons.event),
                    label: Text('${s.t('Start date', 'ថ្ងៃចាប់ផ្តើម')}: ${fmtDate(_hired)}'),
                  ),
                ),
                SectionTitle(s.t('Pay', 'ប្រាក់ខែ')),
                pair(
                  TextFormField(
                    key: const Key('emp-salary'),
                    controller: _salary,
                    keyboardType: const TextInputType.numberWithOptions(decimal: true),
                    decoration: _dec(s.t('Base pay', 'ប្រាក់ខែគោល')),
                    validator: (v) => double.tryParse((v ?? '').trim()) == null ? req : null,
                  ),
                  Row(children: [
                    Expanded(
                      child: DropdownButtonFormField<String>(
                        initialValue: _basis,
                        decoration: _dec(s.t('Per', 'ក្នុងមួយ')),
                        items: [
                          DropdownMenuItem(value: 'MONTHLY', child: Text(s.t('Month', 'ខែ'))),
                          DropdownMenuItem(value: 'DAILY', child: Text(s.t('Day', 'ថ្ងៃ'))),
                          DropdownMenuItem(value: 'HOURLY', child: Text(s.t('Hour', 'ម៉ោង'))),
                        ],
                        onChanged: (v) => setState(() => _basis = v ?? 'MONTHLY'),
                      ),
                    ),
                    const SizedBox(width: 8),
                    SegmentedButton<String>(
                      segments: const [ButtonSegment(value: 'USD', label: Text('\$')), ButtonSegment(value: 'KHR', label: Text('៛'))],
                      selected: {_currency},
                      showSelectedIcon: false,
                      onSelectionChanged: (v) => setState(() => _currency = v.first),
                    ),
                  ]),
                ),
                const SizedBox(height: 12),
                DropdownButtonFormField<String>(
                  initialValue: _payBy,
                  decoration: _dec(s.t('Paid by', 'បង់តាម')),
                  items: [
                    DropdownMenuItem(value: 'CASH', child: Text(s.t('Cash', 'សាច់ប្រាក់'))),
                    DropdownMenuItem(value: 'BANK_TRANSFER', child: Text(s.t('Bank transfer', 'ផ្ទេរតាមធនាគារ'))),
                    const DropdownMenuItem(value: 'KHQR', child: Text('KHQR')),
                  ],
                  onChanged: (v) => setState(() => _payBy = v ?? 'CASH'),
                ),
                if (_payBy != 'CASH') ...[
                  const SizedBox(height: 12),
                  pair(
                    TextFormField(controller: _bank, decoration: _dec(s.t('Bank', 'ធនាគារ'))),
                    TextFormField(controller: _account, keyboardType: TextInputType.number, decoration: _dec(s.t('Account number (stored encrypted)', 'លេខគណនី (រក្សាទុកដោយសុវត្ថិភាព)'))),
                  ),
                ],
                const SizedBox(height: 20),
                FilledButton.icon(
                  key: const Key('emp-save'),
                  style: FilledButton.styleFrom(minimumSize: const Size(0, 52)),
                  onPressed: _saving ? null : _save,
                  icon: _saving
                      ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                      : const Icon(Icons.check),
                  label: Text(s.t('Add employee', 'បន្ថែមបុគ្គលិក')),
                ),
                const SizedBox(height: 8),
                Text(
                  s.t('ID numbers, NSSF, tax reliefs and the app login can be added on the web HR screens.',
                      'លេខអត្តសញ្ញាណ ប.ស.ស ការបន្ធូរពន្ធ និងគណនីកម្មវិធី អាចបន្ថែមនៅលើ Web HR។'),
                  textAlign: TextAlign.center,
                  style: const TextStyle(fontSize: 12, color: NexoraColors.mutedText),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

// ───────────────────────── Attendance board ─────────────────────────

class AttendanceBoardScreen extends ConsumerStatefulWidget {
  const AttendanceBoardScreen({super.key});

  @override
  ConsumerState<AttendanceBoardScreen> createState() => _AttendanceBoardScreenState();
}

class _AttendanceBoardScreenState extends ConsumerState<AttendanceBoardScreen> {
  DateTime _date = DateTime.now();
  String _filter = 'ALL'; // ALL | UNMARKED | PRESENT | LATE | ABSENT | LEAVE
  bool _busy = false;

  AppStrings get s => AppStrings.of(ref);
  String get _day => isoDay(_date);

  void _reload() {
    ref.invalidate(_dayProvider(_day));
    ref.invalidate(_staffProvider);
  }

  Future<bool> _mark(String employeeId, String status, {int? lateMinutes}) async {
    try {
      await ref.read(apiClientProvider).postJson('/attendance/mark', data: {
        'employeeId': employeeId,
        'workDate': _day,
        'status': status,
        'lateMinutes': ?lateMinutes,
      });
      return true;
    } on ApiException catch (e) {
      if (mounted) showSnack(context, e.message, error: true);
      return false;
    }
  }

  /// Phnom Penh wall-clock time (what the server and the register use) of a stored moment.
  TimeOfDay? _pp(DateTime? at) {
    if (at == null) return null;
    final t = at.toUtc().add(const Duration(hours: 7));
    return TimeOfDay(hour: t.hour, minute: t.minute);
  }

  TimeOfDay? _hhmm(String? v) {
    final m = RegExp(r'^(\d{1,2}):(\d{2})').firstMatch(v ?? '');
    return m == null ? null : TimeOfDay(hour: int.parse(m.group(1)!), minute: int.parse(m.group(2)!));
  }

  String _fmt(TimeOfDay t) => '${t.hour.toString().padLeft(2, '0')}:${t.minute.toString().padLeft(2, '0')}';

  /// HR fixes a person's time-in / time-out for the day. Kept with the original punches, with the reason, in the log.
  Future<void> _editTimes(Map<String, dynamic> e, Map<String, dynamic>? shift) async {
    TimeOfDay? inT = _pp(e.date('firstCheckIn')) ?? _hhmm(shift?.strOrNull('startTime')) ?? const TimeOfDay(hour: 8, minute: 0);
    TimeOfDay? outT = _pp(e.date('lastCheckOut')) ?? _hhmm(shift?.strOrNull('endTime')) ?? const TimeOfDay(hour: 17, minute: 0);
    final reason = TextEditingController();
    String? error;
    final saved = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setSheet) {
          Future<void> pick(bool isIn) async {
            final t = await showTimePicker(
              context: ctx,
              initialTime: (isIn ? inT : outT) ?? TimeOfDay.now(),
              builder: (c, child) => MediaQuery(data: MediaQuery.of(c).copyWith(alwaysUse24HourFormat: true), child: child!),
            );
            if (t != null) setSheet(() => isIn ? inT = t : outT = t);
          }

          Widget timeBox(String key, String label, IconData icon, TimeOfDay? t, bool isIn) => Expanded(
                child: InkWell(
                  key: Key(key),
                  borderRadius: BorderRadius.circular(12),
                  onTap: () => pick(isIn),
                  child: InputDecorator(
                    decoration: InputDecoration(labelText: label, prefixIcon: Icon(icon), border: const OutlineInputBorder()),
                    child: Text(t == null ? '--:--' : _fmt(t), style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w800)),
                  ),
                ),
              );

          final nextDay = inT != null && outT != null && (outT!.hour * 60 + outT!.minute) < (inT!.hour * 60 + inT!.minute);
          return Padding(
            padding: EdgeInsets.fromLTRB(16, 0, 16, MediaQuery.of(ctx).viewInsets.bottom + 16),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(s.t('Edit time-in / time-out', 'កែម៉ោងចូល / ម៉ោងចេញ'), style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w800)),
                Text('${e.str('name')} · ${fmtDate(_date)}', style: const TextStyle(color: NexoraColors.mutedText)),
                const SizedBox(height: 14),
                Row(children: [
                  timeBox('edit-time-in', s.t('Time in', 'ម៉ោងចូល'), Icons.login, inT, true),
                  const SizedBox(width: 10),
                  timeBox('edit-time-out', s.t('Time out', 'ម៉ោងចេញ'), Icons.logout, outT, false),
                ]),
                if (nextDay)
                  Padding(
                    padding: const EdgeInsets.only(top: 6),
                    child: Text(s.t('Time out is the next morning (night shift).', 'ម៉ោងចេញជាព្រឹកថ្ងៃបន្ទាប់ (វេនយប់)។'),
                        style: const TextStyle(fontSize: 12, color: NexoraColors.mutedText)),
                  ),
                const SizedBox(height: 12),
                TextField(
                  key: const Key('edit-time-reason'),
                  controller: reason,
                  maxLength: 300,
                  decoration: InputDecoration(
                    labelText: s.t('Reason (required)', 'មូលហេតុ (ចាំបាច់)'),
                    hintText: s.t('e.g. Forgot to scan, fingerprint device down', 'ឧ. ភ្លេចស្កេន ម៉ាស៊ីនស្នាមម្រាមដៃខូច'),
                    errorText: error,
                    border: const OutlineInputBorder(),
                  ),
                ),
                Text(
                  s.t('The original scans are kept. This change and the reason go in the attendance log.',
                      'ការស្កេនដើមនៅរក្សាទុក។ ការកែ និងមូលហេតុត្រូវកត់ក្នុងកំណត់ហេតុវត្តមាន។'),
                  style: const TextStyle(fontSize: 11.5, color: NexoraColors.mutedText),
                ),
                const SizedBox(height: 12),
                FilledButton.icon(
                  key: const Key('edit-time-save'),
                  style: FilledButton.styleFrom(minimumSize: const Size(0, 50)),
                  onPressed: () async {
                    if (reason.text.trim().length < 3) {
                      setSheet(() => error = s.t('Say why the time is changed', 'សូមប្រាប់មូលហេតុ'));
                      return;
                    }
                    try {
                      await ref.read(apiClientProvider).postJson('/attendance/edit-times', data: {
                        'employeeId': e.str('id'),
                        'workDate': _day,
                        'checkIn': inT == null ? null : _fmt(inT!),
                        'checkOut': outT == null ? null : _fmt(outT!),
                        'reason': reason.text.trim(),
                      });
                      if (ctx.mounted) Navigator.pop(ctx, true);
                    } on ApiException catch (err) {
                      setSheet(() => error = err.message);
                    }
                  },
                  icon: const Icon(Icons.save_outlined),
                  label: Text(s.t('Save times', 'រក្សាម៉ោង')),
                ),
              ],
            ),
          );
        },
      ),
    );
    reason.dispose();
    if (saved == true && mounted) {
      showSnack(context, s.t('${e.str('name')}: times updated', '${e.str('name')}៖ បានកែម៉ោង'));
      _reload();
    }
  }

  Future<void> _markSheet(Map<String, dynamic> e, Map<String, dynamic>? shift) async {
    final picked = await showModalBottomSheet<(String, int?)>(
      context: context,
      showDragHandle: true,
      builder: (ctx) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(e.str('name'), style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w800)),
              Text('${fmtDate(_date)} · ${e.str('position')}', style: const TextStyle(color: NexoraColors.mutedText)),
              const SizedBox(height: 14),
              FilledButton.icon(
                key: const Key('mark-present'),
                style: FilledButton.styleFrom(minimumSize: const Size(0, 50), backgroundColor: NexoraColors.success),
                onPressed: () => Navigator.pop(ctx, ('PRESENT', null)),
                icon: const Icon(Icons.check_circle_outline),
                label: Text(s.t('On time', 'ទាន់ពេល')),
              ),
              const SizedBox(height: 10),
              Text(s.t('Late by', 'យឺត'), style: const TextStyle(fontWeight: FontWeight.w700)),
              const SizedBox(height: 6),
              Wrap(spacing: 8, children: [
                for (final m in [10, 15, 30, 60, 120])
                  ActionChip(
                    key: Key('mark-late-$m'),
                    avatar: const Icon(Icons.schedule, size: 16, color: NexoraColors.warning),
                    label: Text(m >= 60 ? '${m ~/ 60} h' : '$m min'),
                    onPressed: () => Navigator.pop(ctx, ('LATE', m)),
                  ),
              ]),
              const SizedBox(height: 10),
              Row(children: [
                Expanded(
                  child: OutlinedButton.icon(
                    key: const Key('mark-absent'),
                    style: OutlinedButton.styleFrom(minimumSize: const Size(0, 48), foregroundColor: NexoraColors.danger),
                    onPressed: () => Navigator.pop(ctx, ('ABSENT', null)),
                    icon: const Icon(Icons.person_off_outlined),
                    label: Text(s.t('Absent', 'អវត្តមាន')),
                  ),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: OutlinedButton.icon(
                    key: const Key('mark-permission'),
                    style: OutlinedButton.styleFrom(minimumSize: const Size(0, 48), foregroundColor: NexoraColors.accentPurple),
                    onPressed: () => Navigator.pop(ctx, ('PERMISSION', null)),
                    icon: const Icon(Icons.event_busy_outlined),
                    label: Text(s.t('Permission / leave', 'ច្បាប់')),
                  ),
                ),
              ]),
              const Divider(height: 24),
              OutlinedButton.icon(
                key: const Key('mark-edit-times'),
                style: OutlinedButton.styleFrom(minimumSize: const Size(0, 48)),
                onPressed: () => Navigator.pop(ctx, ('EDIT_TIMES', null)),
                icon: const Icon(Icons.edit_calendar_outlined),
                label: Text(e.date('firstCheckIn') != null
                    ? s.t('Edit time-in / time-out (${_fmt(_pp(e.date('firstCheckIn'))!)} → ${e.date('lastCheckOut') == null ? '…' : _fmt(_pp(e.date('lastCheckOut'))!)})',
                        'កែម៉ោងចូល / ចេញ (${_fmt(_pp(e.date('firstCheckIn'))!)} → ${e.date('lastCheckOut') == null ? '…' : _fmt(_pp(e.date('lastCheckOut'))!)})')
                    : s.t('Enter time-in / time-out', 'បញ្ចូលម៉ោងចូល / ចេញ')),
              ),
            ],
          ),
        ),
      ),
    );
    if (picked == null) return;
    if (picked.$1 == 'EDIT_TIMES') return _editTimes(e, shift);
    if (await _mark(e.str('id'), picked.$1, lateMinutes: picked.$2) && mounted) {
      showSnack(context, '${e.str('name')}: ${_statusLabel(s, picked.$1 == 'PERMISSION' ? 'ON_LEAVE' : picked.$1)}');
      _reload();
    }
  }

  /// Everyone not marked yet: people with approved leave → on leave, the others → on time.
  Future<void> _markRest(List<Map<String, dynamic>> rows) async {
    final todo = rows.where((r) => r.strOrNull('status') == null).toList();
    if (todo.isEmpty) return;
    final present = todo.where((r) => r.strOrNull('leaveType') == null).length;
    final ok = await confirmDialog(
      context,
      title: s.t('Mark ${todo.length} people?', 'កត់ ${todo.length} នាក់?'),
      message: s.t('$present on time, ${todo.length - present} on approved leave. You can change anyone after.',
          '$present ទាន់ពេល ${todo.length - present} មានច្បាប់។ អ្នកអាចកែម្នាក់ៗបានពេលក្រោយ។'),
      confirmLabel: s.t('Mark', 'កត់'),
      cancelLabel: s.t('Cancel', 'បោះបង់'),
    );
    if (!ok || !mounted) return;
    setState(() => _busy = true);
    var done = 0;
    for (final r in todo) {
      if (!mounted) break;
      if (await _mark(r.str('id'), r.strOrNull('leaveType') == null ? 'PRESENT' : 'ON_LEAVE')) done++;
    }
    if (mounted) {
      setState(() => _busy = false);
      showSnack(context, s.t('Marked $done', 'បានកត់ $done'));
    }
    _reload();
  }

  Future<void> _decideException(Map<String, dynamic> x, bool approve) async {
    final ok = await runAction(
      context,
      () => ref.read(apiClientProvider).postJson('/attendance/exceptions/${x.str('id')}/decide', data: {'status': approve ? 'APPROVED' : 'REJECTED'}),
      success: approve ? s.t('Correction approved', 'បានអនុម័តការកែ') : s.t('Correction rejected', 'បានបដិសេធការកែ'),
    );
    if (ok) _reload();
  }

  Future<void> _decideOt(Map<String, dynamic> o, bool approve) async {
    final next = !approve ? 'REJECTED' : (o.str('status') == 'SUPERVISOR_APPROVED' ? 'HR_VERIFIED' : 'SUPERVISOR_APPROVED');
    final ok = await runAction(
      context,
      () => ref.read(apiClientProvider).postJson('/attendance/overtime/${o.str('id')}/decide', data: {'status': next}),
      success: approve ? s.t('Overtime approved', 'បានអនុម័តថែមម៉ោង') : s.t('Overtime rejected', 'បានបដិសេធថែមម៉ោង'),
    );
    if (ok) _reload();
  }

  bool _matches(Map<String, dynamic> r) {
    final st = r.strOrNull('status');
    return switch (_filter) {
      'UNMARKED' => st == null && r.strOrNull('leaveType') == null,
      'PRESENT' => st == 'PRESENT' || st == 'HOLIDAY_WORK',
      'LATE' => st == 'LATE' || r.integer('lateMinutes') > 0,
      'ABSENT' => st == 'ABSENT',
      'LEAVE' => st == 'ON_LEAVE' || (st == null && r.strOrNull('leaveType') != null),
      _ => true,
    };
  }

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(_dayProvider(_day));
    final width = MediaQuery.sizeOf(context).width;
    final cols = width >= 1100 ? 3 : (width >= _tabletWidth ? 2 : 1);
    final isToday = _day == isoDay(DateTime.now());
    return Scaffold(
      appBar: AppBar(
        title: Text(s.t('Attendance', 'វត្តមាន')),
        actions: [
          IconButton(
            tooltip: s.t('Monthly register (PDF)', 'បញ្ជីវត្តមានប្រចាំខែ (PDF)'),
            onPressed: () => openPdf(
              context,
              title: s.t('Attendance register', 'បញ្ជីវត្តមាន'),
              path: '/attendance/reports/register/pdf',
              query: {'month': _day.substring(0, 7)},
              fileName: 'Attendance-${_day.substring(0, 7)}',
            ),
            icon: const Icon(Icons.picture_as_pdf_outlined),
          ),
          IconButton(
            tooltip: s.t('Employees', 'បុគ្គលិក'),
            onPressed: () => context.push('/hr/employees'),
            icon: const Icon(Icons.badge_outlined),
          ),
        ],
      ),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(8, 4, 8, 0),
            child: Row(
              children: [
                IconButton(onPressed: () => setState(() => _date = _date.subtract(const Duration(days: 1))), icon: const Icon(Icons.chevron_left)),
                Expanded(
                  child: TextButton.icon(
                    onPressed: () async {
                      final d = await showDatePicker(context: context, initialDate: _date, firstDate: DateTime(2020), lastDate: DateTime.now());
                      if (d != null) setState(() => _date = d);
                    },
                    icon: const Icon(Icons.event),
                    label: Text(isToday ? '${s.t('Today', 'ថ្ងៃនេះ')} · ${fmtDate(_date)}' : fmtDate(_date),
                        style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 16)),
                  ),
                ),
                IconButton(
                  onPressed: isToday ? null : () => setState(() => _date = _date.add(const Duration(days: 1))),
                  icon: const Icon(Icons.chevron_right),
                ),
              ],
            ),
          ),
          Expanded(
            child: AsyncView<Map<String, dynamic>>(
              value: async,
              onRetry: () => ref.invalidate(_dayProvider(_day)),
              builder: (d) {
                final c = d.obj('counts');
                final rows = d.list('employees');
                final shown = rows.where(_matches).toList();
                final exceptions = d.list('exceptions');
                final overtime = d.list('overtime');
                final canManage = d.flag('canManage');
                final shift = d.objOrNull('shift');
                Widget chip(String key, String label, int n, Color color) => Padding(
                      padding: const EdgeInsets.only(right: 6),
                      child: ChoiceChip(
                        key: Key('att-filter-$key'),
                        label: Text('$label $n'),
                        selected: _filter == key,
                        selectedColor: color.withValues(alpha: 0.18),
                        onSelected: (_) => setState(() => _filter = _filter == key ? 'ALL' : key),
                      ),
                    );
                final cards = [
                  for (final r in shown)
                    Card(
                      margin: EdgeInsets.zero,
                      child: ListTile(
                        key: Key('att-${r.str('id')}'),
                        onTap: canManage ? () => _markSheet(r, shift) : null,
                        leading: _Avatar(r.str('name'), color: _statusColor(r.strOrNull('status'), leaveType: r.strOrNull('leaveType'))),
                        title: Text(r.str('name'), maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w700)),
                        subtitle: Text(
                          r.date('firstCheckIn') != null
                              ? '${fmtTime(r.date('firstCheckIn'))} → ${r.date('lastCheckOut') == null ? '…' : fmtTime(r.date('lastCheckOut'))}'
                                  '${r.integer('lateMinutes') > 0 ? ' · ${r.integer('lateMinutes')} ${s.t('min late', 'នាទីយឺត')}' : ''}'
                              : '${r.str('position')} · ${r.str('department')}',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                        trailing: StatusPill(
                          _statusLabel(s, r.strOrNull('status'), leaveType: r.strOrNull('leaveType')),
                          color: _statusColor(r.strOrNull('status'), leaveType: r.strOrNull('leaveType')),
                        ),
                      ),
                    ),
                ];
                return RefreshIndicator(
                  onRefresh: () async {
                    final _ = await ref.refresh(_dayProvider(_day).future);
                  },
                  child: ListView(
                    padding: const EdgeInsets.fromLTRB(12, 4, 12, 32),
                    children: [
                      if (shift != null)
                        Padding(
                          padding: const EdgeInsets.fromLTRB(4, 0, 4, 6),
                          child: Text(
                            '${shift.str('name')}: ${shift.str('startTime')}–${shift.str('endTime')} · ${s.t('late after', 'យឺតក្រោយ')} ${shift.integer('graceLateMinutes')} ${s.t('min', 'នាទី')}',
                            style: const TextStyle(color: NexoraColors.mutedText, fontSize: 12.5),
                          ),
                        ),
                      SingleChildScrollView(
                        scrollDirection: Axis.horizontal,
                        child: Row(children: [
                          chip('PRESENT', s.t('Present', 'មាន'), c.integer('present'), NexoraColors.success),
                          chip('LATE', s.t('Late', 'យឺត'), c.integer('late'), NexoraColors.warning),
                          chip('ABSENT', s.t('Absent', 'អវត្តមាន'), c.integer('absent'), NexoraColors.danger),
                          chip('LEAVE', s.t('Leave', 'ច្បាប់'), c.integer('leave'), NexoraColors.accentPurple),
                          chip('UNMARKED', s.t('Not marked', 'មិនទាន់កត់'), c.integer('unmarked'), NexoraColors.mutedText),
                        ]),
                      ),
                      if (canManage && rows.any((r) => r.strOrNull('status') == null)) ...[
                        const SizedBox(height: 8),
                        FilledButton.tonalIcon(
                          key: const Key('att-mark-rest'),
                          style: FilledButton.styleFrom(minimumSize: const Size(0, 46)),
                          onPressed: _busy ? null : () => _markRest(rows),
                          icon: _busy ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)) : const Icon(Icons.done_all),
                          label: Text(s.t('Mark everyone not marked as on time', 'កត់អ្នកមិនទាន់កត់ទាំងអស់ថាទាន់ពេល')),
                        ),
                      ],
                      if (exceptions.isNotEmpty) ...[
                        SectionTitle(s.t('Corrections waiting (${exceptions.length})', 'ការកែត្រូវអនុម័ត (${exceptions.length})')),
                        for (final x in exceptions)
                          Card(
                            margin: const EdgeInsets.only(bottom: 8),
                            child: Padding(
                              padding: const EdgeInsets.fromLTRB(14, 10, 8, 6),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text('${x.str('employeeName')} · ${humanize(x.str('exceptionType'))}', style: const TextStyle(fontWeight: FontWeight.w800)),
                                  Text([
                                    fmtDate(DateTime.tryParse(x.str('workDate'))),
                                    if (x.date('requestedCheckIn') != null) '${s.t('in', 'ចូល')} ${fmtTime(x.date('requestedCheckIn'))}',
                                    if (x.date('requestedCheckOut') != null) '${s.t('out', 'ចេញ')} ${fmtTime(x.date('requestedCheckOut'))}',
                                  ].join(' · ')),
                                  Text(x.str('reason'), style: const TextStyle(color: NexoraColors.mutedText)),
                                  if (canManage)
                                    Row(mainAxisAlignment: MainAxisAlignment.end, children: [
                                      if (x.flag('mine'))
                                        Text(s.t('Your own request: another admin decides', 'សំណើរបស់អ្នក៖ អ្នកគ្រប់គ្រងផ្សេងសម្រេច'),
                                            style: const TextStyle(fontSize: 12, color: NexoraColors.mutedText))
                                      else ...[
                                        TextButton(onPressed: () => _decideException(x, false), child: Text(s.t('Reject', 'បដិសេធ'))),
                                        FilledButton(onPressed: () => _decideException(x, true), child: Text(s.t('Approve', 'អនុម័ត'))),
                                      ],
                                    ]),
                                ],
                              ),
                            ),
                          ),
                      ],
                      if (overtime.isNotEmpty) ...[
                        SectionTitle(s.t('Overtime waiting (${overtime.length})', 'ថែមម៉ោងត្រូវអនុម័ត (${overtime.length})')),
                        for (final o in overtime)
                          Card(
                            margin: const EdgeInsets.only(bottom: 8),
                            child: ListTile(
                              title: Text('${o.str('employeeName')} · ${o.dbl('requestedHours').toStringAsFixed(1)} h', style: const TextStyle(fontWeight: FontWeight.w700)),
                              subtitle: Text('${fmtDate(DateTime.tryParse(o.str('workDate')))}${o.strOrNull('reason') == null ? '' : ' · ${o.str('reason')}'}'
                                  '${o.str('status') == 'SUPERVISOR_APPROVED' ? ' · ${s.t('supervisor OK, HR to verify', 'ប្រធានយល់ព្រម HR ត្រូវផ្ទៀងផ្ទាត់')}' : ''}'),
                              trailing: canManage
                                  ? Row(mainAxisSize: MainAxisSize.min, children: [
                                      IconButton(tooltip: s.t('Reject', 'បដិសេធ'), onPressed: () => _decideOt(o, false), icon: const Icon(Icons.close, color: NexoraColors.danger)),
                                      IconButton(tooltip: s.t('Approve', 'អនុម័ត'), onPressed: () => _decideOt(o, true), icon: const Icon(Icons.check, color: NexoraColors.success)),
                                    ])
                                  : null,
                            ),
                          ),
                      ],
                      SectionTitle('${s.t('Staff', 'បុគ្គលិក')} (${shown.length}/${rows.length})'),
                      if (shown.isEmpty) EmptyState(icon: Icons.groups_outlined, title: s.t('Nobody here', 'គ្មាននរណាម្នាក់')),
                      if (cols == 1)
                        for (final card in cards) Padding(padding: const EdgeInsets.only(bottom: 6), child: card)
                      else
                        AutoGrid(columns: cols, spacing: 8, children: cards),
                    ],
                  ),
                );
              },
            ),
          ),
        ],
      ),
    );
  }
}
