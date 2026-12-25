// Staff control for owners and admins: who did what today, a feed of actions (with the ones that move money, stock
// or access flagged), and each person's role, status and module access. The server applies the same rules as the
// web settings page, so the phone can never do more than the web.
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../../core/l10n/app_strings.dart';
import '../../../core/network/api_client.dart';
import '../../../core/theme/app_theme.dart';
import '../../../core/widgets/ui.dart';
import '../../auth/presentation/auth_provider.dart';

final staffListProvider = FutureProvider.autoDispose<Map<String, dynamic>>((ref) => scopedApi(ref).getJson('/mobile/staff'));

String moduleName(AppStrings s, String code) => switch (code) {
      'sales_commerce' => s.t('Sales & counter', 'ការលក់ និងបញ្ជរ'),
      'social_commerce' => s.t('Social selling', 'លក់តាមបណ្តាញសង្គម'),
      'crm' => s.t('Customers', 'អតិថិជន'),
      'accounting_finance' => s.t('Accounting', 'គណនេយ្យ'),
      'payroll_hr' => s.t('HR & payroll', 'ធនធានមនុស្ស និងប្រាក់ខែ'),
      'smart_forms' => s.t('Forms', 'ទម្រង់'),
      _ => humanize(code),
    };

String levelName(AppStrings s, String level) => switch (level) {
      'NONE' => s.t("Can't open", 'មិនអាចបើក'),
      'READ' => s.t('View only', 'មើលប៉ុណ្ណោះ'),
      'WRITE' => s.t('Can edit', 'អាចកែ'),
      'APPROVE' => s.t('Can approve', 'អាចអនុម័ត'),
      _ => humanize(level),
    };

String roleName(AppStrings s, String role) => switch (role) {
      'OWNER' => s.t('Owner', 'ម្ចាស់'),
      'ADMIN' => s.t('Admin', 'អ្នកគ្រប់គ្រង'),
      'MEMBER' => s.t('Staff', 'បុគ្គលិក'),
      'VIEWER' => s.t('Viewer', 'អ្នកមើល'),
      _ => humanize(role),
    };

const _kinds = ['SALE', 'MONEY', 'STOCK', 'CHAT', 'STAFF', 'CUSTOMER', 'FORM', 'SIGN_IN'];

String kindName(AppStrings s, String kind) => switch (kind) {
      'SALE' => s.t('Sales', 'ការលក់'),
      'MONEY' => s.t('Money', 'ប្រាក់'),
      'STOCK' => s.t('Stock', 'ស្តុក'),
      'CHAT' => s.t('Chats', 'ការសន្ទនា'),
      'STAFF' => s.t('Staff', 'បុគ្គលិក'),
      'CUSTOMER' => s.t('Customers', 'អតិថិជន'),
      'FORM' => s.t('Forms', 'ទម្រង់'),
      'SIGN_IN' => s.t('Sign-ins', 'ការចូល'),
      _ => s.t('Other', 'ផ្សេងៗ'),
    };

IconData kindIcon(String kind) => switch (kind) {
      'SALE' => Icons.point_of_sale_rounded,
      'MONEY' => Icons.payments_outlined,
      'STOCK' => Icons.inventory_2_outlined,
      'CHAT' => Icons.forum_outlined,
      'STAFF' => Icons.manage_accounts_outlined,
      'CUSTOMER' => Icons.person_outline,
      'FORM' => Icons.assignment_outlined,
      'SIGN_IN' => Icons.login_rounded,
      'DOCUMENT' => Icons.description_outlined,
      'SETTINGS' => Icons.settings_outlined,
      _ => Icons.history_rounded,
    };

// ───────────────────────── Team + Activity ─────────────────────────

class StaffScreen extends ConsumerWidget {
  const StaffScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    return DefaultTabController(
      length: 3,
      child: Scaffold(
        appBar: AppBar(
          title: Text(s.modStaffControl),
          bottom: TabBar(
            tabs: [
              Tab(text: s.t('Team', 'ក្រុមការងារ')),
              Tab(text: s.t('Attendance & HR', 'វត្តមាន & ច្បាប់')),
              Tab(text: s.t('Activity', 'សកម្មភាព')),
            ],
          ),
        ),
        body: const TabBarView(children: [_TeamTab(), _HrTrackingTab(), ActivityFeed()]),
      ),
    );
  }
}

final _hrTrackingProvider = FutureProvider.autoDispose.family<Map<String, dynamic>, String>((ref, range) {
  return scopedApi(ref).getJson('/mobile/staff/hr-tracking', queryParameters: {'range': range});
});

class _HrTrackingTab extends ConsumerStatefulWidget {
  const _HrTrackingTab();

  @override
  ConsumerState<_HrTrackingTab> createState() => _HrTrackingTabState();
}

class _HrTrackingTabState extends ConsumerState<_HrTrackingTab> {
  String _range = 'week'; // today | week | month
  String _category = 'ALL'; // ALL | ATTENDANCE | LATE | LEAVE | OT

  Future<void> _decideLeave(String id, String action) async {
    try {
      await ref.read(apiClientProvider).postJson(
        '/mobile/approvals/leave/$id',
        data: {'action': action},
      );
      ref.invalidate(_hrTrackingProvider(_range));
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Leave request ${action}d')),
        );
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString())));
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final async = ref.watch(_hrTrackingProvider(_range));

    return RefreshIndicator(
      onRefresh: () async {
        final _ = await ref.refresh(_hrTrackingProvider(_range).future);
      },
      child: AsyncView<Map<String, dynamic>>(
        value: async,
        onRetry: () => ref.invalidate(_hrTrackingProvider(_range)),
        builder: (data) {
          final summary = data.obj('summary');
          final attendance = data.list('attendance');
          final leaves = data.list('leaves');
          final lateRows = attendance.where((a) => a.str('status') == 'LATE' || a.integer('lateMinutes') > 0).toList();
          final otRows = data.list('overtime');

          return ListView(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 28),
            children: [
              // Date range selector
              Row(
                children: [
                  for (final r in [
                    ('today', s.t('Today', 'ថ្ងៃនេះ')),
                    ('week', s.t('7 Days', '៧ ថ្ងៃ')),
                    ('month', s.t('30 Days', '៣០ ថ្ងៃ')),
                  ]) ...[
                    ChoiceChip(
                      label: Text(r.$2, style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w700)),
                      selected: _range == r.$1,
                      onSelected: (_) => setState(() => _range = r.$1),
                    ),
                    const SizedBox(width: 8),
                  ],
                ],
              ),
              const SizedBox(height: 12),

              // Summary KPI Grid
              StatGrid(
                children: [
                  StatCard(
                    label: s.t('Present Today', 'វត្តមានថ្ងៃនេះ'),
                    value: '${summary.integer('presentToday')} / ${summary.integer('totalEmployees')}',
                    hint: s.t('${summary.integer('absentToday')} absent', 'អវត្តមាន ${summary.integer('absentToday')}'),
                    icon: Icons.how_to_reg_rounded,
                    color: NexoraColors.success,
                  ),
                  StatCard(
                    label: s.t('Late', 'យឺត'),
                    value: '${summary.integer('lateToday')}',
                    hint: '${summary.integer('totalLateMinutes')} ${s.t('min total', 'នាទីសរុប')}',
                    icon: Icons.schedule_rounded,
                    color: NexoraColors.warning,
                  ),
                  StatCard(
                    label: s.t('Leave Requests', 'សុំច្បាប់'),
                    value: '${summary.integer('pendingLeaves')}',
                    hint: s.t('${summary.integer('onLeaveToday')} on leave today', 'ឈប់ថ្ងៃនេះ ${summary.integer('onLeaveToday')}'),
                    icon: Icons.event_busy_rounded,
                    color: NexoraColors.accentPurple,
                  ),
                  StatCard(
                    label: s.t('Overtime (OT)', 'ថែមម៉ោង (OT)'),
                    value: '${summary.dbl('totalOvertimeHours').toStringAsFixed(1)}h',
                    hint: '${otRows.length} ${s.t('records', 'កំណត់ត្រា')}',
                    icon: Icons.more_time_rounded,
                    color: NexoraColors.primaryBlue,
                  ),
                ],
              ),
              const SizedBox(height: 14),

              // Category filter pills
              SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                child: Row(
                  children: [
                    for (final c in [
                      ('ALL', s.t('All', 'ទាំងអស់')),
                      ('ATTENDANCE', s.t('Attendance (${attendance.length})', 'វត្តមាន (${attendance.length})')),
                      ('LATE', s.t('Late (${lateRows.length})', 'យឺត (${lateRows.length})')),
                      ('LEAVE', s.t('Leave (${leaves.length})', 'សុំច្បាប់ (${leaves.length})')),
                      ('OT', s.t('OT (${otRows.length})', 'OT (${otRows.length})')),
                    ]) ...[
                      ChoiceChip(
                        label: Text(c.$2, style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w700)),
                        selected: _category == c.$1,
                        onSelected: (_) => setState(() => _category = c.$1),
                      ),
                      const SizedBox(width: 8),
                    ],
                  ],
                ),
              ),
              const SizedBox(height: 14),

              // Leave & Permission requests section
              if (_category == 'ALL' || _category == 'LEAVE') ...[
                SectionTitle(s.t('Leave & Permission Requests', 'សំណើសុំច្បាប់')),
                if (leaves.isEmpty)
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 12),
                    child: Text(
                      s.t('No leave requests yet.', 'មិនទាន់មានសំណើសុំច្បាប់ទេ។'),
                      style: const TextStyle(color: NexoraColors.mutedText),
                    ),
                  )
                else
                  for (final l in leaves.take(_category == 'LEAVE' ? 50 : 6))
                    Padding(
                      padding: const EdgeInsets.only(bottom: 10),
                      child: Card(
                        child: Padding(
                          padding: const EdgeInsets.all(14),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Row(
                                children: [
                                  Expanded(
                                    child: Text(
                                      '${l.str('employeeName')} · ${l.str('leaveType')}',
                                      style: const TextStyle(fontWeight: FontWeight.w700),
                                    ),
                                  ),
                                  _StatusChip(l.str('status')),
                                ],
                              ),
                              const SizedBox(height: 4),
                              Text(
                                '${l.str('startDate')} → ${l.str('endDate')} (${l.dbl('days')}d)',
                                style: const TextStyle(fontSize: 12.5, color: NexoraColors.mutedText),
                              ),
                              if (l.str('reason').isNotEmpty) ...[
                                const SizedBox(height: 4),
                                Text(l.str('reason'), style: const TextStyle(fontSize: 12.5)),
                              ],
                              if (l.str('status') == 'PENDING') ...[
                                const SizedBox(height: 10),
                                Row(
                                  children: [
                                    Expanded(
                                      child: OutlinedButton(
                                        onPressed: () => _decideLeave(l.str('id'), 'reject'),
                                        child: Text(s.reject),
                                      ),
                                    ),
                                    const SizedBox(width: 10),
                                    Expanded(
                                      child: FilledButton(
                                        onPressed: () => _decideLeave(l.str('id'), 'approve'),
                                        child: Text(s.approve),
                                      ),
                                    ),
                                  ],
                                ),
                              ],
                            ],
                          ),
                        ),
                      ),
                    ),
                const SizedBox(height: 8),
              ],

              // Attendance / Late / OT list
              if (_category != 'LEAVE') ...[
                SectionTitle(
                  _category == 'LATE'
                      ? s.t('Late Arrivals', 'មកយឺត')
                      : _category == 'OT'
                          ? s.t('Overtime Logs', 'កំណត់ត្រាថែមម៉ោង (OT)')
                          : s.t('Staff Attendance Logs', 'កំណត់ត្រាវត្តមានបុគ្គលិក'),
                ),
                ...() {
                  final rows = _category == 'LATE'
                      ? lateRows
                      : _category == 'OT'
                          ? otRows
                          : attendance;
                  if (rows.isEmpty) {
                    return [
                      Padding(
                        padding: const EdgeInsets.symmetric(vertical: 16),
                        child: Text(
                          s.t('No records in this period.', 'មិនមានកំណត់ត្រាក្នុងរយៈពេលនេះទេ។'),
                          style: const TextStyle(color: NexoraColors.mutedText),
                        ),
                      ),
                    ];
                  }
                  return rows.map((a) {
                    final lateMin = a.integer('lateMinutes');
                    final otHrs = a.dbl('overtimeHours');
                    final checkIn = a.str('checkIn', '--:--');
                    final checkOut = a.str('checkOut', '--:--');
                    return Padding(
                      padding: const EdgeInsets.only(bottom: 8),
                      child: Card(
                        child: ListTile(
                          leading: CircleAvatar(
                            backgroundColor: (lateMin > 0
                                    ? NexoraColors.warning
                                    : otHrs > 0
                                        ? NexoraColors.primaryBlue
                                        : NexoraColors.success)
                                .withValues(alpha: 0.14),
                            child: Icon(
                              lateMin > 0
                                  ? Icons.schedule_rounded
                                  : otHrs > 0
                                      ? Icons.more_time_rounded
                                      : Icons.check_rounded,
                              color: lateMin > 0
                                  ? NexoraColors.warning
                                  : otHrs > 0
                                      ? NexoraColors.primaryBlue
                                      : NexoraColors.success,
                              size: 20,
                            ),
                          ),
                          title: Text(
                            a.str('employeeName'),
                            style: const TextStyle(fontWeight: FontWeight.w700),
                          ),
                          subtitle: Text(
                            '${a.str('workDate')} · In $checkIn → Out $checkOut'
                            '${lateMin > 0 ? ' · Late ${lateMin}m' : ''}'
                            '${otHrs > 0 ? ' · OT ${otHrs}h' : ''}',
                            style: const TextStyle(fontSize: 12),
                          ),
                          trailing: _StatusChip(a.str('status')),
                        ),
                      ),
                    );
                  }).toList();
                }(),
              ],
            ],
          );
        },
      ),
    );
  }
}

class _StatusChip extends StatelessWidget {
  final String status;
  const _StatusChip(this.status);

  @override
  Widget build(BuildContext context) {
    final color = switch (status) {
      'PRESENT' || 'APPROVED' => NexoraColors.success,
      'LATE' || 'PENDING' => NexoraColors.warning,
      'ABSENT' || 'REJECTED' => NexoraColors.danger,
      _ => NexoraColors.primaryBlue,
    };
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.12),
        borderRadius: BorderRadius.circular(20),
      ),
      child: Text(
        status,
        style: TextStyle(fontSize: 10.5, fontWeight: FontWeight.w700, color: color),
      ),
    );
  }
}

class _TeamTab extends ConsumerWidget {
  const _TeamTab();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final async = ref.watch(staffListProvider);
    return RefreshIndicator(
      onRefresh: () => ref.refresh(staffListProvider.future),
      child: AsyncView(
        value: async,
        onRetry: () => ref.invalidate(staffListProvider),
        builder: (data) {
          final staff = data.list('staff');
          final activeToday = staff.where((m) => m.obj('today').integer('actions') > 0).length;
          final flagged = staff.fold<int>(0, (a, m) => a + m.obj('today').integer('flagged'));
          final sales = staff.fold<double>(0, (a, m) => a + m.obj('today').dbl('salesUsd'));
          return ListView(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 28),
            children: [
              StatGrid(
                children: [
                  StatCard(label: s.t('Active today', 'សកម្មថ្ងៃនេះ'), value: '$activeToday / ${staff.length}', icon: Icons.groups_outlined, color: NexoraColors.primaryBlue),
                  StatCard(label: s.t('Team sales today', 'ការលក់ថ្ងៃនេះ'), value: fmtMoney(sales), icon: Icons.point_of_sale_rounded, color: NexoraColors.success),
                  StatCard(
                    label: s.t('Needs a look', 'ត្រូវពិនិត្យ'),
                    value: '$flagged',
                    icon: Icons.flag_outlined,
                    color: flagged > 0 ? NexoraColors.danger : NexoraColors.mutedText,
                    hint: s.t('Refunds, discounts, stock & access', 'សងប្រាក់ បញ្ចុះតម្លៃ ស្តុក និងសិទ្ធិ'),
                  ),
                ],
              ),
              const SizedBox(height: 8),
              for (final m in staff) _MemberCard(member: m),
            ],
          );
        },
      ),
    );
  }
}

class _MemberCard extends ConsumerWidget {
  final Map<String, dynamic> member;
  const _MemberCard({required this.member});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final today = member.obj('today');
    final suspended = member.str('status') == 'SUSPENDED';
    final flagged = today.integer('flagged');
    final name = member.str('name', s.t('Staff', 'បុគ្គលិក'));
    return Card(
      key: ValueKey('staff-${member.str('memberId')}'),
      child: InkWell(
        borderRadius: BorderRadius.circular(18),
        onTap: () => context.push('/admin/staff/${member.str('memberId')}'),
        child: Padding(
          padding: const EdgeInsets.all(14),
          child: Row(
            children: [
              CircleAvatar(
                backgroundColor: (suspended ? NexoraColors.mutedText : NexoraColors.primaryBlue).withValues(alpha: 0.12),
                child: Text(
                  name.isNotEmpty ? name[0].toUpperCase() : '?',
                  style: TextStyle(fontWeight: FontWeight.w800, color: suspended ? NexoraColors.mutedText : NexoraColors.primaryBlue),
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Flexible(
                          child: Text(
                            member.flag('isMe') ? '$name (${s.t('you', 'អ្នក')})' : name,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(fontWeight: FontWeight.w700),
                          ),
                        ),
                        const SizedBox(width: 6),
                        StatusPill(roleName(s, member.str('role')), color: NexoraColors.accentPurple),
                      ],
                    ),
                    const SizedBox(height: 2),
                    Text(
                      [
                        if (today.integer('orders') > 0) s.t('${today.integer('orders')} sales · ${fmtMoney(today.dbl('salesUsd'))}', 'លក់ ${today.integer('orders')} · ${fmtMoney(today.dbl('salesUsd'))}'),
                        s.t('${today.integer('actions')} actions today', 'សកម្មភាព ${today.integer('actions')} ថ្ងៃនេះ'),
                      ].join(' · '),
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(fontSize: 12.5),
                    ),
                    Text(
                      suspended
                          ? s.t('Suspended — cannot sign in', 'ផ្អាក — មិនអាចចូលបាន')
                          : '${s.t('Last seen', 'ឃើញចុងក្រោយ')} ${fmtAgo(member.date('lastActiveAt'))}',
                      style: TextStyle(fontSize: 12, color: suspended ? NexoraColors.danger : NexoraColors.mutedText),
                    ),
                  ],
                ),
              ),
              if (flagged > 0) ...[
                const SizedBox(width: 8),
                Badge(
                  label: Text('$flagged'),
                  backgroundColor: NexoraColors.danger,
                  child: const Icon(Icons.flag_outlined, color: NexoraColors.danger),
                ),
              ],
              const Icon(Icons.chevron_right, color: NexoraColors.mutedText),
            ],
          ),
        ),
      ),
    );
  }
}

// ───────────────────────── Activity feed (everyone, or one person) ─────────────────────────

class ActivityFeed extends ConsumerStatefulWidget {
  final String? userId;

  /// Inside another scrolling page (one person's page): no own scrolling, a shorter first page.
  final bool embedded;
  const ActivityFeed({super.key, this.userId, this.embedded = false});

  @override
  ConsumerState<ActivityFeed> createState() => _ActivityFeedState();
}

class _ActivityFeedState extends ConsumerState<ActivityFeed> {
  final List<Map<String, dynamic>> _items = [];
  String? _kind; // null = all, 'FLAGGED' = needs a look
  String? _next;
  bool _hasMore = false;
  bool _loading = false;
  Object? _error;

  @override
  void initState() {
    super.initState();
    _load(reset: true);
  }

  Future<void> _load({bool reset = false}) async {
    if (_loading) return;
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final res = await ref.read(apiClientProvider).getJson('/mobile/staff/activity', queryParameters: {
        'days': 30,
        'limit': widget.embedded ? 15 : 40,
        'userId': ?widget.userId,
        if (_kind == 'FLAGGED') 'flagged': '1',
        if (_kind != null && _kind != 'FLAGGED') 'kind': _kind,
        if (!reset && _next != null) 'before': _next,
      });
      if (!mounted) return;
      setState(() {
        if (reset) _items.clear();
        _items.addAll(res.list('items'));
        _next = res.strOrNull('nextBefore');
        _hasMore = res.flag('hasMore');
      });
    } catch (e) {
      if (mounted) setState(() => _error = e);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  void _pick(String? kind) {
    if (_kind == kind) return;
    setState(() => _kind = kind);
    _load(reset: true);
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final filters = SizedBox(
      height: 44,
      child: ListView(
        scrollDirection: Axis.horizontal,
        padding: EdgeInsets.symmetric(horizontal: widget.embedded ? 0 : 16, vertical: 4),
        children: [
          for (final k in [null, 'FLAGGED', ..._kinds])
            Padding(
              padding: const EdgeInsets.only(right: 6),
              child: ChoiceChip(
                key: ValueKey('activity-filter-${k ?? 'ALL'}'),
                label: Text(k == null ? s.t('All', 'ទាំងអស់') : k == 'FLAGGED' ? s.t('Needs a look', 'ត្រូវពិនិត្យ') : kindName(s, k)),
                avatar: k == 'FLAGGED' ? const Icon(Icons.flag_outlined, size: 16, color: NexoraColors.danger) : null,
                selected: _kind == k,
                onSelected: (_) => _pick(k),
              ),
            ),
        ],
      ),
    );

    final rows = <Widget>[];
    String? day;
    for (final it in _items) {
      final at = it.date('at');
      final d = fmtDate(at);
      if (d != day) {
        day = d;
        rows.add(Padding(
          padding: const EdgeInsets.fromLTRB(4, 12, 4, 4),
          child: Text(d, style: const TextStyle(fontWeight: FontWeight.w800, color: NexoraColors.mutedText, fontSize: 12.5)),
        ));
      }
      rows.add(_ActivityRow(item: it, showName: widget.userId == null));
    }

    final body = <Widget>[
      filters,
      if (_error != null && _items.isEmpty)
        SizedBox(height: 320, child: ErrorState(error: _error!, onRetry: () => _load(reset: true)))
      else if (_loading && _items.isEmpty)
        const Padding(padding: EdgeInsets.all(32), child: Center(child: CircularProgressIndicator()))
      else if (_items.isEmpty)
        EmptyState(
          icon: Icons.history_rounded,
          title: _kind == 'FLAGGED' ? s.t('Nothing to check', 'គ្មានអ្វីត្រូវពិនិត្យ') : s.t('No activity yet', 'មិនទាន់មានសកម្មភាព'),
          message: s.t('Last 30 days', '៣០ ថ្ងៃចុងក្រោយ'),
        )
      else ...[
        ...rows,
        if (_hasMore)
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: Center(
              child: _loading
                  ? const Padding(padding: EdgeInsets.all(8), child: CircularProgressIndicator(strokeWidth: 2))
                  : TextButton.icon(
                      key: const Key('activity-more'),
                      onPressed: () => _load(),
                      icon: const Icon(Icons.expand_more),
                      label: Text(s.t('Show older', 'បង្ហាញចាស់ជាងនេះ')),
                    ),
            ),
          ),
      ],
    ];

    if (widget.embedded) return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: body);
    return RefreshIndicator(
      onRefresh: () => _load(reset: true),
      child: ListView(padding: const EdgeInsets.only(bottom: 28), children: [
        body.first,
        Padding(padding: const EdgeInsets.symmetric(horizontal: 16), child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: body.sublist(1))),
      ]),
    );
  }
}

class _ActivityRow extends ConsumerWidget {
  final Map<String, dynamic> item;
  final bool showName;
  const _ActivityRow({required this.item, required this.showName});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final sensitive = item.flag('sensitive');
    final label = s.isKm ? item.str('labelKm', item.str('label')) : item.str('label');
    final note = item.strOrNull('note');
    final color = sensitive ? NexoraColors.danger : NexoraColors.primaryBlue;
    return Container(
      margin: const EdgeInsets.only(bottom: 6),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: Theme.of(context).cardColor,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: sensitive ? NexoraColors.danger.withValues(alpha: 0.35) : NexoraColors.borderLight),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(
            padding: const EdgeInsets.all(7),
            decoration: BoxDecoration(color: color.withValues(alpha: 0.1), borderRadius: BorderRadius.circular(10)),
            child: Icon(kindIcon(item.str('kind')), size: 18, color: color),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  showName ? '${item.str('userName')} · $label' : label,
                  style: const TextStyle(fontWeight: FontWeight.w600),
                ),
                if (note != null) Text(note, maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 12.5)),
              ],
            ),
          ),
          const SizedBox(width: 8),
          Column(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              Text(fmtTime(item.date('at')), style: const TextStyle(fontSize: 12, color: NexoraColors.mutedText)),
              if (sensitive) const Icon(Icons.flag_rounded, size: 14, color: NexoraColors.danger),
            ],
          ),
        ],
      ),
    );
  }
}

// ───────────────────────── One person: role, status, access, their activity ─────────────────────────

class StaffMemberScreen extends ConsumerStatefulWidget {
  final String memberId;
  const StaffMemberScreen({super.key, required this.memberId});

  @override
  ConsumerState<StaffMemberScreen> createState() => _StaffMemberScreenState();
}

class _StaffMemberScreenState extends ConsumerState<StaffMemberScreen> {
  bool _saving = false;

  Future<void> _update(Map<String, dynamic> change, String done) async {
    setState(() => _saving = true);
    final ok = await runAction(context, () async {
      await ref.read(apiClientProvider).patchJson('/mobile/staff/${widget.memberId}', data: change);
      ref.invalidate(staffListProvider);
    }, success: done);
    if (mounted) setState(() => _saving = false);
    if (!ok) ref.invalidate(staffListProvider);
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final async = ref.watch(staffListProvider);
    return Scaffold(
      appBar: AppBar(title: Text(s.modStaffControl)),
      body: AsyncView(
        value: async,
        onRetry: () => ref.invalidate(staffListProvider),
        builder: (data) {
          final m = data.list('staff').where((x) => x.str('memberId') == widget.memberId).firstOrNull;
          if (m == null) {
            return EmptyState(icon: Icons.person_off_outlined, title: s.t('This person is no longer on the team', 'បុគ្គលនេះលែងនៅក្នុងក្រុមហើយ'));
          }
          final modules = (data['modules'] as List? ?? const []).map((e) => e.toString()).toList();
          final access = m.obj('access');
          final today = m.obj('today');
          final role = m.str('role');
          final suspended = m.str('status') == 'SUSPENDED';
          final locked = m.flag('isMe') || role == 'OWNER';
          final portal = m.str('seatClass') == 'EMPLOYEE_SELF_SERVICE';
          return RefreshIndicator(
            onRefresh: () => ref.refresh(staffListProvider.future),
            child: ListView(
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 28),
              children: [
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(14),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(m.str('name'), style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
                        if (m.strOrNull('email') != null) Text(m.str('email'), style: const TextStyle(color: NexoraColors.mutedText)),
                        const SizedBox(height: 8),
                        Wrap(spacing: 6, runSpacing: 6, children: [
                          StatusPill(roleName(s, role), color: NexoraColors.accentPurple),
                          if (portal) StatusPill(s.t('Employee portal', 'ផតថលបុគ្គលិក'), color: NexoraColors.mutedText),
                          StatusPill(
                            suspended ? s.t('Suspended', 'ផ្អាក') : s.t('Active', 'សកម្ម'),
                            color: suspended ? NexoraColors.danger : NexoraColors.success,
                          ),
                        ]),
                        const Divider(height: 22),
                        InfoRow(s.t('Sales today', 'ការលក់ថ្ងៃនេះ'), '${today.integer('orders')} · ${fmtMoney(today.dbl('salesUsd'))}'),
                        InfoRow(s.t('Actions today', 'សកម្មភាពថ្ងៃនេះ'), '${today.integer('actions')}'),
                        InfoRow(
                          s.t('Need a look today', 'ត្រូវពិនិត្យថ្ងៃនេះ'),
                          '${today.integer('flagged')}',
                          valueColor: today.integer('flagged') > 0 ? NexoraColors.danger : null,
                        ),
                        InfoRow(s.t('Last seen', 'ឃើញចុងក្រោយ'), fmtAgo(m.date('lastActiveAt'))),
                      ],
                    ),
                  ),
                ),
                if (locked)
                  Padding(
                    padding: const EdgeInsets.only(top: 12),
                    child: Text(
                      m.flag('isMe')
                          ? s.t('You cannot change your own access. Ask the owner or another admin.', 'អ្នកមិនអាចប្តូរសិទ្ធិខ្លួនឯងបានទេ។ សូមសួរម្ចាស់ ឬអ្នកគ្រប់គ្រងផ្សេង។')
                          : s.t('The owner’s access is changed on the web, by the owner.', 'សិទ្ធិម្ចាស់ត្រូវប្តូរនៅលើវេប ដោយម្ចាស់ផ្ទាល់។'),
                      style: const TextStyle(color: NexoraColors.mutedText),
                    ),
                  )
                else ...[
                  SectionTitle(s.t('Role & status', 'តួនាទី និងស្ថានភាព')),
                  Card(
                    child: Padding(
                      padding: const EdgeInsets.all(14),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          DropdownButtonFormField<String>(
                            key: ValueKey('staff-role-$role'),
                            isExpanded: true,
                            initialValue: const ['ADMIN', 'MEMBER', 'VIEWER'].contains(role) ? role : null,
                            decoration: InputDecoration(labelText: s.t('Role', 'តួនាទី')),
                            items: [
                              for (final r in portal ? const ['MEMBER', 'VIEWER'] : const ['ADMIN', 'MEMBER', 'VIEWER'])
                                DropdownMenuItem(value: r, child: Text(roleName(s, r), maxLines: 1, overflow: TextOverflow.ellipsis)),
                            ],
                            onChanged: _saving
                                ? null
                                : (v) {
                                    if (v != null && v != role) _update({'role': v}, s.t('Role changed', 'បានប្តូរតួនាទី'));
                                  },
                          ),
                          const SizedBox(height: 12),
                          OutlinedButton.icon(
                            key: const Key('staff-suspend'),
                            style: OutlinedButton.styleFrom(foregroundColor: suspended ? NexoraColors.success : NexoraColors.danger),
                            onPressed: _saving
                                ? null
                                : () async {
                                    if (!suspended) {
                                      final ok = await confirmDialog(
                                        context,
                                        title: s.t('Suspend ${m.str('name')}?', 'ផ្អាក ${m.str('name')}?'),
                                        message: s.t('They are signed out and cannot sign in until you turn them back on.', 'គេនឹងត្រូវចេញ ហើយមិនអាចចូលបានរហូតដល់អ្នកបើកវិញ។'),
                                        confirmLabel: s.t('Suspend', 'ផ្អាក'),
                                        cancelLabel: s.t('Cancel', 'បោះបង់'),
                                        danger: true,
                                      );
                                      if (!ok) return;
                                    }
                                    await _update(
                                      {'status': suspended ? 'ACTIVE' : 'SUSPENDED'},
                                      suspended ? s.t('Turned back on', 'បានបើកវិញ') : s.t('Suspended', 'បានផ្អាក'),
                                    );
                                  },
                            icon: Icon(suspended ? Icons.lock_open_rounded : Icons.block_rounded),
                            label: Text(suspended ? s.t('Turn back on', 'បើកវិញ') : s.t('Suspend', 'ផ្អាក')),
                          ),
                        ],
                      ),
                    ),
                  ),
                  if (role != 'ADMIN') ...[
                    SectionTitle(s.t('What they can open', 'អ្វីដែលគេអាចបើក')),
                    Card(
                      child: Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
                        child: Column(
                          children: [
                            for (final code in modules)
                              Padding(
                                padding: const EdgeInsets.symmetric(vertical: 6),
                                child: Row(
                                  children: [
                                    Expanded(child: Text(moduleName(s, code), style: const TextStyle(fontWeight: FontWeight.w600))),
                                    const SizedBox(width: 8),
                                    Flexible(
                                      child: DropdownButton<String>(
                                        key: ValueKey('access-$code-${access.str(code)}'),
                                        isExpanded: true,
                                        underline: const SizedBox.shrink(),
                                        value: const ['NONE', 'READ', 'WRITE', 'APPROVE'].contains(access.str(code)) ? access.str(code) : 'NONE',
                                        items: [
                                          for (final l in const ['NONE', 'READ', 'WRITE', 'APPROVE'])
                                            DropdownMenuItem(value: l, child: Text(levelName(s, l), maxLines: 1, overflow: TextOverflow.ellipsis)),
                                        ],
                                        onChanged: _saving || portal
                                            ? null
                                            : (v) {
                                                if (v != null && v != access.str(code)) {
                                                  _update({
                                                    'modules': {code: v},
                                                  }, s.t('Access changed', 'បានប្តូរសិទ្ធិ'));
                                                }
                                              },
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                            if (portal)
                              Padding(
                                padding: const EdgeInsets.only(bottom: 8),
                                child: Text(
                                  s.t('Employee portal seats only see their own HR pages. Give them a business seat on the web first.', 'កៅអីផតថលបុគ្គលិក អាចមើលតែទំព័រធនធានមនុស្សរបស់ខ្លួន។ សូមផ្តល់កៅអីអាជីវកម្មនៅលើវេបជាមុន។'),
                                  style: const TextStyle(fontSize: 12, color: NexoraColors.mutedText),
                                ),
                              ),
                          ],
                        ),
                      ),
                    ),
                  ],
                ],
                SectionTitle(s.t('What they did', 'អ្វីដែលគេបានធ្វើ')),
                ActivityFeed(userId: m.str('userId'), embedded: true),
              ],
            ),
          );
        },
      ),
    );
  }
}
