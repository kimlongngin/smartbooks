import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../../core/l10n/app_strings.dart';
import '../../../core/theme/app_theme.dart';
import '../../../core/widgets/pdf_view.dart';
import '../../../core/widgets/ui.dart';
import '../../auth/domain/auth_models.dart';
import '../../scan/qr_scan_screen.dart';
import '../data/ess_api.dart';
import 'claims_screens.dart';

String leaveTypeName(AppStrings s, String t) => switch (t) {
      'ANNUAL' => s.t('Annual leave', 'ច្បាប់ប្រចាំឆ្នាំ'),
      'SICK' => s.t('Sick leave', 'ច្បាប់ឈឺ'),
      'SPECIAL' => s.t('Special leave', 'ច្បាប់ពិសេស'),
      'MATERNITY' => s.t('Maternity leave', 'ច្បាប់មាតុភាព'),
      'UNPAID' => s.t('Unpaid leave', 'ច្បាប់គ្មានប្រាក់ខែ'),
      _ => humanize(t),
    };

String overtimeTypeName(AppStrings s, String t) => switch (t) {
      'NORMAL_OT' => s.t('Normal (×1.5)', 'ធម្មតា (×1.5)'),
      'NIGHT_OT' => s.t('Night (×2)', 'យប់ (×2)'),
      'REST_DAY_OT' => s.t('Rest day (×2)', 'ថ្ងៃសម្រាក (×2)'),
      'HOLIDAY_OT' => s.t('Public holiday (×2)', 'ថ្ងៃបុណ្យ (×2)'),
      _ => humanize(t),
    };

/// Shown instead of a self-service screen when this login has no employee profile.
class _NotLinked extends ConsumerWidget {
  const _NotLinked();
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    return ListView(children: [
      EmptyState(
        icon: Icons.badge_outlined,
        title: s.t('No employee profile linked', 'មិនទាន់ភ្ជាប់ប្រវត្តិរូបបុគ្គលិក'),
        message: s.t('Ask HR to link your login to your employee record.', 'សូមស្នើ HR ភ្ជាប់គណនីរបស់អ្នក។'),
      ),
    ]);
  }
}

// ───────────────────────── Employee home ─────────────────────────

class EssHomeScreen extends ConsumerStatefulWidget {
  const EssHomeScreen({super.key});

  @override
  ConsumerState<EssHomeScreen> createState() => _EssHomeScreenState();
}

class _EssHomeScreenState extends ConsumerState<EssHomeScreen> {
  bool _punching = false;

  Future<void> _punch(bool checkIn) async {
    final s = AppStrings.of(ref);
    setState(() => _punching = true);
    final actions = ref.read(essActionsProvider);
    await runAction(
      context,
      checkIn ? actions.checkIn : actions.checkOut,
      success: checkIn ? s.t('Checked in. Have a good day!', 'បានចុះវត្តមានចូល') : s.t('Checked out. See you tomorrow!', 'បានចុះវត្តមានចេញ'),
    );
    if (!mounted) return;
    setState(() => _punching = false);
    ref.invalidate(essMeProvider);
    ref.invalidate(essAttendanceProvider);
  }

  /// Opens one of My Work's screens: as a tab on the employee home, or as a full screen when this page
  /// was opened from an owner's or manager's menu (then the tabs are hidden underneath).
  void _open(String screen) {
    final inPortal = GoRouterState.of(context).matchedLocation.startsWith('/my-portal');
    if (inPortal) {
      context.push('/my-portal/$screen');
    } else {
      context.push(screen == 'approvals' ? '/approvals' : '/me/$screen');
    }
  }

  Future<void> _scan() async {
    final s = AppStrings.of(ref);
    final code = await scanQr(
      context,
      title: s.t('Scan attendance QR', 'ស្កេន QR វត្តមាន'),
      hint: s.t('Scan the QR on the attendance screen at the door', 'ស្កេន QR នៅលើអេក្រង់វត្តមាននៅមាត់ទ្វារ'),
    );
    if (code == null || !mounted) return;
    setState(() => _punching = true);
    var event = '';
    var moved = false;
    final ok = await runAction(context, () async {
      final res = await ref.read(essActionsProvider).scanAttendanceQr(code);
      event = res.str('eventType');
      moved = res.flag('updatedCheckOut');
    });
    if (!mounted) return;
    setState(() => _punching = false);
    if (ok) {
      final now = fmtTime(DateTime.now());
      showSnack(
        context,
        event == 'CHECK_OUT'
            ? (moved
                ? s.t('Check-out time updated to $now.', 'បានកែម៉ោងចេញទៅ $now')
                : s.t('Checked out at $now. See you tomorrow!', 'បានចុះវត្តមានចេញ $now'))
            : s.t('Checked in at $now. Have a good day!', 'បានចុះវត្តមានចូល $now'),
      );
    }
    ref.invalidate(essMeProvider);
    ref.invalidate(essAttendanceProvider);
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final async = ref.watch(essMeProvider);
    final attAsync = ref.watch(essAttendanceProvider);
    return Scaffold(
      appBar: AppBar(
        title: Text(s.personaName(Persona.employee)),
        actions: [
          IconButton(tooltip: s.modAi, onPressed: () => context.push('/assistant'), icon: const Icon(Icons.auto_awesome, color: NexoraColors.accentPurple)),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: () async {
          ref.invalidate(essAttendanceProvider);
          final _ = await ref.refresh(essMeProvider.future);
        },
        child: AsyncView(
          value: async,
          onRetry: () => ref.invalidate(essMeProvider),
          builder: (me) {
            if (!me.flag('linked')) return const _NotLinked();
            final emp = me.obj('employee');
            final today = me.objOrNull('todaySummary');
            final shift = me.objOrNull('activeShift');
            final stats = me.obj('monthStats');
            final inAt = today?.date('firstCheckIn');
            final outAt = today?.date('lastCheckOut');
            final checkedIn = inAt != null;
            final done = checkedIn && outAt != null;
            final slips = me.list('recentPayslips');
            final teamPending = stats.integer('teamPendingApprovals');
            final name = '${emp.str('firstName')} ${emp.str('lastName')}'.trim();
            final qrOnly = me.flag('attendanceQrOnly');
            final onNet = me.flag('onWorkNetwork');

            return ListView(
              padding: const EdgeInsets.all(16),
              children: [
                HeroPanel(
                  colors: const [NexoraColors.primaryBlue, NexoraColors.accentPurple],
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(s.isKm && emp.strOrNull('fullNameKm') != null ? emp.str('fullNameKm') : name,
                          style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w800)),
                      Text([emp.str('position'), emp.str('department')].where((e) => e.isNotEmpty).join(' · '),
                          style: const TextStyle(color: Colors.white70)),
                      const SizedBox(height: 14),
                      Wrap(spacing: 8, runSpacing: 6, children: [
                        if (shift != null) HeroChip('${shift.str('name')} ${shift.str('startTime')}–${shift.str('endTime')}', icon: Icons.schedule),
                        HeroChip(checkedIn ? '${s.t('In', 'ចូល')} ${fmtTime(inAt)}' : s.t('Not checked in', 'មិនទាន់ចូល'), icon: Icons.login),
                        if (outAt != null) HeroChip('${s.t('Out', 'ចេញ')} ${fmtTime(outAt)}', icon: Icons.logout),
                        if ((today?.integer('lateMinutes') ?? 0) > 0)
                          HeroChip('${s.t('Late', 'យឺត')} ${today!.integer('lateMinutes')}m', icon: Icons.timer_outlined),
                      ]),
                      const SizedBox(height: 16),
                      if (qrOnly)
                        // The owner asked for QR attendance: staff scan the code at the door.
                        SizedBox(
                          width: double.infinity,
                          child: FilledButton.icon(
                            key: const Key('ess-scan-qr'),
                            style: FilledButton.styleFrom(backgroundColor: Colors.white, foregroundColor: NexoraColors.navy),
                            onPressed: _punching ? null : _scan,
                            icon: _punching
                                ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
                                : const Icon(Icons.qr_code_scanner),
                            label: Text(done
                                ? s.t('Leaving later? Scan again', 'ចេញយឺតជាងនេះ? ស្កេនម្តងទៀត')
                                : (checkedIn ? s.t('Scan QR to check out', 'ស្កេន QR ដើម្បីចេញ') : s.t('Scan QR to check in', 'ស្កេន QR ដើម្បីចូល'))),
                          ),
                        )
                      else ...[
                        SizedBox(
                          width: double.infinity,
                          child: FilledButton.icon(
                            style: FilledButton.styleFrom(backgroundColor: Colors.white, foregroundColor: NexoraColors.navy),
                            onPressed: _punching || done ? null : () => _punch(!checkedIn),
                            icon: _punching
                                ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
                                : Icon(done ? Icons.check_circle : (checkedIn ? Icons.logout : Icons.fingerprint)),
                            label: Text(done ? s.t('Done for today', 'រួចរាល់សម្រាប់ថ្ងៃនេះ') : (checkedIn ? s.checkOut : s.checkIn)),
                          ),
                        ),
                        const SizedBox(height: 8),
                        SizedBox(
                          width: double.infinity,
                          child: OutlinedButton.icon(
                            key: const Key('ess-scan-qr'),
                            style: OutlinedButton.styleFrom(foregroundColor: Colors.white, side: const BorderSide(color: Colors.white70)),
                            onPressed: _punching ? null : _scan,
                            icon: const Icon(Icons.qr_code_scanner),
                            label: Text(done
                                ? s.t('Leaving later? Scan the door QR', 'ចេញយឺតជាងនេះ? ស្កេន QR នៅមាត់ទ្វារ')
                                : s.t('Scan the door QR', 'ស្កេន QR នៅមាត់ទ្វារ')),
                          ),
                        ),
                      ],
                      if (me.flag('attendanceWifiOnly')) ...[
                        const SizedBox(height: 10),
                        Row(children: [
                          Icon(onNet ? Icons.wifi : Icons.wifi_off, size: 16, color: onNet ? Colors.white : Colors.amberAccent),
                          const SizedBox(width: 6),
                          Expanded(
                            child: Text(
                              onNet
                                  ? s.t('On ${me.strOrNull('workNetworkLabel') ?? 'the office WiFi'}', 'កំពុងភ្ជាប់ ${me.strOrNull('workNetworkLabel') ?? 'WiFi ការិយាល័យ'}')
                                  : s.t('Connect to the office WiFi to check in, then pull down to refresh.',
                                      'សូមភ្ជាប់ WiFi ការិយាល័យដើម្បីចុះវត្តមាន រួចទាញចុះដើម្បីផ្ទុកឡើងវិញ។'),
                              style: TextStyle(fontSize: 12.5, color: onNet ? Colors.white70 : Colors.amberAccent),
                            ),
                          ),
                        ]),
                      ],
                    ],
                  ),
                ),
                if (teamPending > 0) ...[
                  const SizedBox(height: 12),
                  ActionTile(
                    icon: Icons.fact_check_outlined,
                    color: NexoraColors.warning,
                    title: s.t('$teamPending team requests to approve', 'សំណើក្រុម $teamPending ត្រូវអនុម័ត'),
                    subtitle: s.t('Leave and overtime from your team', 'ច្បាប់ និងថែមម៉ោងពីក្រុម'),
                    onTap: () => _open('approvals'),
                  ),
                ],
                const SizedBox(height: 12),
                ActionTile(
                  key: const Key('ess-claims'),
                  icon: Icons.receipt_long_outlined,
                  color: NexoraColors.accentPurple,
                  title: s.t('Expense claims', 'ទាមទារចំណាយ'),
                  subtitle: s.t('Spent your own money for work? Snap the receipt, get paid back', 'ចំណាយលុយខ្លួនឯងសម្រាប់ការងារ? ថតវិក្កយបត្រ ទទួលលុយវិញ'),
                  onTap: () => context.push('/claims'),
                ),
                SectionTitle(s.t('This month', 'ខែនេះ')),
                StatGrid(children: [
                  StatCard(label: s.t('Days worked', 'ថ្ងៃធ្វើការ'), value: '${stats.integer('daysWorked')}', icon: Icons.event_available, color: NexoraColors.success, onTap: () => _open('attendance')),
                  StatCard(
                    label: s.t('Late', 'យឺត'),
                    value: '${stats.integer('lateCount')}',
                    icon: Icons.timer_outlined,
                    color: stats.integer('lateCount') > 0 ? NexoraColors.warning : NexoraColors.success,
                    onTap: () => _open('attendance'),
                  ),
                  StatCard(
                    label: s.t('Overtime approved', 'ថែមម៉ោងបានអនុម័ត'),
                    value: '${stats.dbl('approvedOtHours')}h',
                    icon: Icons.more_time,
                    color: NexoraColors.accentPurple,
                    onTap: () => _open('leave'),
                  ),
                  StatCard(
                    label: s.t('Requests pending', 'សំណើរង់ចាំ'),
                    value: '${stats.integer('pendingLeave') + stats.integer('pendingOt')}',
                    icon: Icons.hourglass_top,
                    color: NexoraColors.primaryBlue,
                    onTap: () => _open('leave'),
                  ),
                ]),
                SectionTitle(s.t('Leave balance', 'សមតុល្យច្បាប់')),
                Row(children: [
                  Expanded(child: StatCard(label: s.annualLeave, value: '${emp.dbl('annualLeaveBalance')}d', icon: Icons.beach_access, color: NexoraColors.primaryBlue, onTap: () => _open('leave'))),
                  const SizedBox(width: 10),
                  Expanded(child: StatCard(label: s.sickLeave, value: '${emp.dbl('sickLeaveBalance')}d', icon: Icons.healing, color: NexoraColors.danger, onTap: () => _open('leave'))),
                ]),
                SectionTitle(
                  s.t('Attendance tracking', 'កំណត់ត្រាវត្តមាន'),
                  trailing: TextButton(
                    onPressed: () => _open('attendance'),
                    child: Text(s.t('All', 'ទាំងអស់')),
                  ),
                ),
                ...() {
                  final days = attAsync.valueOrNull?.list('summaries') ?? const <Map<String, dynamic>>[];
                  if (attAsync.isLoading && days.isEmpty) {
                    return [
                      const Card(
                        child: Padding(
                          padding: EdgeInsets.all(20),
                          child: Center(child: CircularProgressIndicator()),
                        ),
                      ),
                    ];
                  }
                  if (days.isEmpty) {
                    return [
                      Card(
                        child: ListTile(
                          leading: Container(
                            padding: const EdgeInsets.all(10),
                            decoration: BoxDecoration(
                              color: NexoraColors.primaryBlue.withValues(alpha: 0.1),
                              borderRadius: BorderRadius.circular(12),
                            ),
                            child: const Icon(Icons.event_note_outlined, color: NexoraColors.primaryBlue),
                          ),
                          title: Text(
                            s.t('No attendance records yet', 'មិនទាន់មានកំណត់ត្រាវត្តមានទេ'),
                            style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 14),
                          ),
                          subtitle: Text(
                            s.t('Tap Check In above to start tracking your shift.', 'ចុច ចុះវត្តមានចូល ខាងលើដើម្បីកត់ត្រាវត្តមានរបស់អ្នក។'),
                            style: const TextStyle(fontSize: 12.5, color: NexoraColors.mutedText),
                          ),
                        ),
                      ),
                    ];
                  }
                  return days.take(7).map((d) {
                    final day = DateTime.tryParse(d.str('workDate'));
                    final status = d.str('status');
                    return Card(
                      margin: const EdgeInsets.only(bottom: 8),
                      child: ListTile(
                        onTap: () => AttendanceHistoryScreen.showDay(context, s, d, attAsync.valueOrNull?.list('events') ?? const []),
                        leading: Container(
                          width: 44,
                          padding: const EdgeInsets.symmetric(vertical: 5),
                          decoration: BoxDecoration(
                            color: statusColor(status).withValues(alpha: 0.12),
                            borderRadius: BorderRadius.circular(10),
                          ),
                          child: Column(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Text(
                                day == null ? '--' : '${day.day}',
                                style: TextStyle(fontWeight: FontWeight.w800, color: statusColor(status), fontSize: 15),
                              ),
                              Text(
                                day == null ? '' : AttendanceHistoryScreen.weekdayLabel(day),
                                style: TextStyle(fontSize: 10, color: statusColor(status)),
                              ),
                            ],
                          ),
                        ),
                        title: Text(
                          '${fmtTime(d.date('firstCheckIn'))} → ${fmtTime(d.date('lastCheckOut'))}',
                          style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 14),
                        ),
                        subtitle: Text(
                          [
                            '${d.dbl('actualHours').toStringAsFixed(1)}h',
                            if (d.integer('lateMinutes') > 0) '${s.t('late', 'យឺត')} ${d.integer('lateMinutes')}m',
                            if (d.dbl('approvedOvertimeHrs') > 0) 'OT ${d.dbl('approvedOvertimeHrs')}h',
                          ].join(' · '),
                          style: const TextStyle(fontSize: 12),
                        ),
                        trailing: StatusPill.forStatus(status),
                      ),
                    );
                  }).toList();
                }(),
                SectionTitle(
                  s.t('Latest payslip', 'ប្រាក់ខែចុងក្រោយ'),
                  trailing: TextButton(
                    onPressed: () => _open('payslips'),
                    child: Text(s.t('All', 'ទាំងអស់')),
                  ),
                ),
                if (slips.isNotEmpty)
                  ActionTile(
                    icon: Icons.account_balance_wallet_outlined,
                    color: NexoraColors.success,
                    title: '${periodName(slips.first.str('periodKey'))} · ${fmtMoney(slips.first.dbl('netSalaryUsd'))}',
                    subtitle: '${s.t('Gross', 'សរុប')} ${fmtMoney(slips.first.dbl('grossSalaryUsd'))} · ${payslipPaidLabel(s, slips.first)}',
                    onTap: () => _open('payslips'),
                  )
                else
                  Card(
                    child: ListTile(
                      leading: Container(
                        padding: const EdgeInsets.all(10),
                        decoration: BoxDecoration(
                          color: NexoraColors.success.withValues(alpha: 0.1),
                          borderRadius: BorderRadius.circular(12),
                        ),
                        child: const Icon(Icons.account_balance_wallet_outlined, color: NexoraColors.success),
                      ),
                      title: Text(
                        s.t('No payslips issued yet', 'មិនទាន់មានបញ្ជីប្រាក់ខែទេ'),
                        style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 14),
                      ),
                      subtitle: Text(
                        s.t('Your payslips will appear here once payroll is processed.', 'បញ្ជីប្រាក់ខែរបស់អ្នកនឹងបង្ហាញនៅទីនេះពេលដំណើរការបើកប្រាក់ខែ។'),
                        style: const TextStyle(fontSize: 12.5, color: NexoraColors.mutedText),
                      ),
                      onTap: () => _open('payslips'),
                    ),
                  ),
                const SizedBox(height: 16),
              ],
            );
          },
        ),
      ),
    );
  }
}

// ───────────────────────── Attendance history ─────────────────────────

class AttendanceHistoryScreen extends ConsumerWidget {
  const AttendanceHistoryScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final async = ref.watch(essAttendanceProvider);
    return Scaffold(
      appBar: AppBar(title: Text(s.t('My attendance', 'វត្តមានរបស់ខ្ញុំ'))),
      body: RefreshIndicator(
        onRefresh: () => ref.refresh(essAttendanceProvider.future),
        child: AsyncView(
          value: async,
          onRetry: () => ref.invalidate(essAttendanceProvider),
          builder: (data) {
            final days = data.list('summaries');
            if (days.isEmpty) {
              return ListView(children: [
                EmptyState(
                  icon: Icons.event_note,
                  title: s.t('No attendance yet', 'មិនទាន់មានវត្តមាន'),
                  message: s.t(
                    'Check in from My Work to record your daily attendance, late minutes, and overtime.',
                    'ចុះវត្តមានចូលពី ការងាររបស់ខ្ញុំ ដើម្បីកត់ត្រាវត្តមានប្រចាំថ្ងៃ។',
                  ),
                ),
              ]);
            }
            return ListView.builder(
              padding: const EdgeInsets.all(12),
              itemCount: days.length,
              itemBuilder: (_, i) {
                final d = days[i];
                // workDate is the calendar day stored as UTC midnight: read it as a date, not a local time.
                final day = DateTime.tryParse(d.str('workDate'));
                final status = d.str('status');
                return Card(
                  margin: const EdgeInsets.only(bottom: 8),
                  child: ListTile(
                    onTap: () => showDay(context, s, d, data.list('events')),
                    leading: Container(
                      width: 46,
                      padding: const EdgeInsets.symmetric(vertical: 6),
                      decoration: BoxDecoration(color: statusColor(status).withValues(alpha: 0.12), borderRadius: BorderRadius.circular(10)),
                      child: Column(mainAxisSize: MainAxisSize.min, children: [
                        Text(day == null ? '' : '${day.day}', style: TextStyle(fontWeight: FontWeight.w800, color: statusColor(status), fontSize: 16)),
                        Text(day == null ? '' : weekdayLabel(day), style: TextStyle(fontSize: 10, color: statusColor(status))),
                      ]),
                    ),
                    title: Text('${fmtTime(d.date('firstCheckIn'))} → ${fmtTime(d.date('lastCheckOut'))}', style: const TextStyle(fontWeight: FontWeight.w700)),
                    subtitle: Text([
                      '${d.dbl('actualHours').toStringAsFixed(1)}h',
                      if (d.integer('lateMinutes') > 0) '${s.t('late', 'យឺត')} ${d.integer('lateMinutes')}m',
                      if (d.dbl('approvedOvertimeHrs') > 0) 'OT ${d.dbl('approvedOvertimeHrs')}h',
                      if (d.objOrNull('shift') != null) d.obj('shift').str('name'),
                    ].join(' · ')),
                    trailing: StatusPill.forStatus(status),
                  ),
                );
              },
            );
          },
        ),
      ),
    );
  }

  static String weekdayLabel(DateTime d) => const ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][d.toUtc().weekday - 1];

  static String sourceLabel(AppStrings s, String source) => switch (source) {
        'WEB_SELF_SERVICE' => s.t('Check-in button', 'ប៊ូតុងចុះវត្តមាន'),
        'QR_ADAPTER' => s.t('QR scan', 'ស្កេន QR'),
        'BIOMETRIC_ADAPTER' => s.t('Fingerprint', 'ស្នាមម្រាមដៃ'),
        'MANUAL_HR' || 'ADMIN' => s.t('Fixed by manager', 'កែដោយអ្នកគ្រប់គ្រង'),
        'CSV_IMPORT' => s.t('Imported', 'នាំចូល'),
        _ => humanize(source),
      };

  /// One day's hours and every punch behind them (time, in/out, and how it was recorded).
  static void showDay(BuildContext context, AppStrings s, Map<String, dynamic> d, List<Map<String, dynamic>> events) {
    final dayKey = d.str('workDate').length >= 10 ? d.str('workDate').substring(0, 10) : d.str('workDate');
    final punches = events.where((e) => e.str('workDate').startsWith(dayKey)).toList()
      ..sort((a, b) => a.str('serverTimestamp').compareTo(b.str('serverTimestamp')));
    final day = DateTime.tryParse(d.str('workDate'));
    final shift = d.objOrNull('shift');
    showModalBottomSheet<void>(
      context: context,
      showDragHandle: true,
      isScrollControlled: true,
      builder: (ctx) => SafeArea(
        child: ConstrainedBox(
          constraints: BoxConstraints(maxHeight: MediaQuery.of(ctx).size.height * 0.75),
          child: ListView(
            shrinkWrap: true,
            padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
            children: [
              Row(children: [
                Expanded(
                  child: Text(
                    day == null ? dayKey : '${weekdayLabel(day)} ${fmtDate(DateTime.utc(day.year, day.month, day.day))}',
                    style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800),
                  ),
                ),
                StatusPill.forStatus(d.str('status')),
              ]),
              const SizedBox(height: 10),
              InfoRow(s.t('Checked in', 'ចូល'), fmtTime(d.date('firstCheckIn'))),
              InfoRow(s.t('Checked out', 'ចេញ'), fmtTime(d.date('lastCheckOut'))),
              InfoRow(s.t('Hours worked', 'ម៉ោងធ្វើការ'), '${d.dbl('actualHours').toStringAsFixed(1)}h'),
              if (d.dbl('payableHours') > 0) InfoRow(s.t('Paid hours', 'ម៉ោងទទួលប្រាក់'), '${d.dbl('payableHours').toStringAsFixed(1)}h'),
              InfoRow(s.t('Late', 'យឺត'), d.integer('lateMinutes') > 0 ? '${d.integer('lateMinutes')} min' : s.t('On time', 'ទាន់ពេល')),
              if (d.integer('earlyDepartureMinutes') > 0) InfoRow(s.t('Left early', 'ចេញមុន'), '${d.integer('earlyDepartureMinutes')} min'),
              if (d.dbl('approvedOvertimeHrs') > 0) InfoRow(s.t('Overtime approved', 'ថែមម៉ោងបានអនុម័ត'), '${d.dbl('approvedOvertimeHrs')}h'),
              if (shift != null) InfoRow(s.t('Shift', 'វេន'), '${shift.str('name')} ${shift.str('startTime')}–${shift.str('endTime')}'),
              SectionTitle(s.t('Punches', 'ការចុះវត្តមាន')),
              if (punches.isEmpty)
                Text(s.t('No punch details for this day.', 'គ្មានព័ត៌មានលម្អិតសម្រាប់ថ្ងៃនេះ។'), style: const TextStyle(color: NexoraColors.mutedText))
              else
                for (final e in punches)
                  ListTile(
                    contentPadding: EdgeInsets.zero,
                    dense: true,
                    leading: Icon(
                      e.str('eventType') == 'CHECK_OUT' ? Icons.logout : Icons.login,
                      color: e.str('eventType') == 'CHECK_OUT' ? NexoraColors.primaryBlue : NexoraColors.success,
                    ),
                    title: Text(
                      '${e.str('eventType') == 'CHECK_OUT' ? s.t('Out', 'ចេញ') : s.t('In', 'ចូល')} · ${fmtTime(e.date('serverTimestamp'))}',
                      style: const TextStyle(fontWeight: FontWeight.w700),
                    ),
                    subtitle: Text(sourceLabel(s, e.str('source'))),
                  ),
            ],
          ),
        ),
      ),
    );
  }
}

// ───────────────────────── Leave & overtime ─────────────────────────

class LeaveScreen extends ConsumerWidget {
  const LeaveScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final async = ref.watch(essRequestsProvider);
    return Scaffold(
      appBar: AppBar(title: Text(s.t('Leave & overtime', 'ច្បាប់ និងថែមម៉ោង'))),
      floatingActionButton: FloatingActionButton.extended(
        onPressed: () => _newRequest(context, ref),
        icon: const Icon(Icons.add),
        label: Text(s.t('New request', 'សំណើថ្មី')),
      ),
      body: RefreshIndicator(
        onRefresh: () => ref.refresh(essRequestsProvider.future),
        child: AsyncView(
          value: async,
          onRetry: () => ref.invalidate(essRequestsProvider),
          builder: (data) {
            final bal = data.obj('leaveBalances');
            final leaves = data.list('leaveRequests');
            final ots = data.list('overtimeRequests');
            return ListView(
              padding: const EdgeInsets.fromLTRB(16, 16, 16, 96),
              children: [
                ref.watch(leaveBalanceProvider).hasValue
                    ? const LeaveBalanceCard()
                    : Row(children: [
                        Expanded(child: StatCard(label: s.annualLeave, value: '${bal.dbl('annualLeaveBalance')}d', icon: Icons.beach_access, color: NexoraColors.primaryBlue)),
                        const SizedBox(width: 10),
                        Expanded(child: StatCard(label: s.sickLeave, value: '${bal.dbl('sickLeaveBalance')}d', icon: Icons.healing, color: NexoraColors.danger)),
                      ]),
                SectionTitle(s.t('Leave requests', 'សំណើច្បាប់')),
                if (leaves.isEmpty)
                  Card(
                    child: ListTile(
                      leading: const Icon(Icons.event_busy_outlined, color: NexoraColors.mutedText),
                      title: Text(s.t('No leave requested yet', 'មិនទាន់មានសំណើច្បាប់'), style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 14)),
                      subtitle: Text(s.t('Tap New request below to apply for leave.', 'ចុច សំណើថ្មី ខាងក្រោមដើម្បីស្នើសុំច្បាប់។'), style: const TextStyle(fontSize: 12.5)),
                    ),
                  )
                else
                  for (final l in leaves)
                    ActionTile(
                      icon: Icons.event_busy,
                      color: statusColor(l.str('status')),
                      title: '${leaveTypeName(s, l.str('leaveType'))} · ${_days(l.dbl('days'))}',
                      subtitle: '${fmtDate(DateTime.tryParse(l.str('startDate')))} → ${fmtDate(DateTime.tryParse(l.str('endDate')))}\n${l.str('reason')}',
                      trailing: StatusPill.forStatus(l.str('status')),
                    ),
                SectionTitle(s.t('Overtime requests', 'សំណើថែមម៉ោង')),
                if (ots.isEmpty)
                  Card(
                    child: ListTile(
                      leading: const Icon(Icons.more_time_outlined, color: NexoraColors.mutedText),
                      title: Text(s.t('No overtime requested yet', 'មិនទាន់មានសំណើថែមម៉ោង'), style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 14)),
                      subtitle: Text(s.t('Tap New request below to log overtime hours.', 'ចុច សំណើថ្មី ខាងក្រោមដើម្បីស្នើថែមម៉ោង។'), style: const TextStyle(fontSize: 12.5)),
                    ),
                  )
                else
                  for (final o in ots)
                    ActionTile(
                      icon: Icons.more_time,
                      color: statusColor(o.str('status')),
                      title: '${fmtDate(DateTime.tryParse(o.str('workDate')))} · ${o.dbl('requestedHours')}h',
                      subtitle: '${overtimeTypeName(s, o.str('classification'))} · ${o.str('reason')}',
                      trailing: StatusPill.forStatus(o.str('status')),
                    ),
              ],
            );
          },
        ),
      ),
    );
  }

  static String _days(double d) => d == d.roundToDouble() ? '${d.round()}d' : '${d}d';

  static Future<void> _newRequest(BuildContext context, WidgetRef ref) async {
    final s = AppStrings.of(ref);
    final kind = await showModalBottomSheet<String>(
      context: context,
      showDragHandle: true,
      builder: (ctx) => SafeArea(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          ListTile(leading: const Icon(Icons.event_busy), title: Text(s.requestLeave), onTap: () => Navigator.pop(ctx, 'leave')),
          ListTile(leading: const Icon(Icons.more_time), title: Text(s.t('Request overtime', 'ស្នើថែមម៉ោង')), onTap: () => Navigator.pop(ctx, 'ot')),
        ]),
      ),
    );
    if (kind == null || !context.mounted) return;
    final done = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (_) => kind == 'leave' ? const _LeaveForm() : const _OvertimeForm(),
    );
    if (done == true) {
      ref.invalidate(essRequestsProvider);
      ref.invalidate(leaveBalanceProvider);
    }
  }
}

class _LeaveForm extends ConsumerStatefulWidget {
  const _LeaveForm();
  @override
  ConsumerState<_LeaveForm> createState() => _LeaveFormState();
}

class _LeaveFormState extends ConsumerState<_LeaveForm> {
  String _type = 'ANNUAL';
  DateTimeRange? _range;
  double _days = 1;
  final _reason = TextEditingController();
  bool _saving = false;

  @override
  void dispose() {
    _reason.dispose();
    super.dispose();
  }

  Future<void> _pickRange() async {
    final now = DateTime.now();
    final r = await showDateRangePicker(
      context: context,
      firstDate: now.subtract(const Duration(days: 30)),
      lastDate: now.add(const Duration(days: 365)),
      initialDateRange: _range,
    );
    if (r != null) {
      setState(() {
        _range = r;
        _days = (r.end.difference(r.start).inDays + 1).toDouble();
      });
    }
  }

  Future<void> _submit() async {
    final s = AppStrings.of(ref);
    if (_range == null) return showSnack(context, s.t('Choose the dates', 'ជ្រើសរើសកាលបរិច្ឆេទ'), error: true);
    if (_reason.text.trim().length < 2) return showSnack(context, s.t('Add a short reason', 'បញ្ចូលមូលហេតុ'), error: true);
    setState(() => _saving = true);
    final ok = await runAction(
      context,
      () => ref.read(essActionsProvider).requestLeave(
            type: _type,
            startDate: isoDay(_range!.start),
            endDate: isoDay(_range!.end),
            days: _days,
            reason: _reason.text.trim(),
          ),
      success: s.t('Leave request sent', 'បានផ្ញើសំណើច្បាប់'),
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
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(s.requestLeave, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
            const SizedBox(height: 12),
            Wrap(spacing: 6, runSpacing: 6, children: [
              for (final t in leaveTypes) ChoiceChip(label: Text(leaveTypeName(s, t)), selected: _type == t, onSelected: (_) => setState(() => _type = t)),
            ]),
            const SizedBox(height: 12),
            OutlinedButton.icon(
              style: OutlinedButton.styleFrom(minimumSize: const Size.fromHeight(48)),
              onPressed: _pickRange,
              icon: const Icon(Icons.date_range),
              label: Text(_range == null ? s.t('Choose dates', 'ជ្រើសរើសថ្ងៃ') : '${fmtDate(_range!.start)} → ${fmtDate(_range!.end)}'),
            ),
            const SizedBox(height: 12),
            Row(children: [
              Expanded(child: Text(s.t('Days', 'ចំនួនថ្ងៃ'), style: const TextStyle(fontWeight: FontWeight.w600))),
              IconButton.outlined(onPressed: _days > 0.5 ? () => setState(() => _days -= 0.5) : null, icon: const Icon(Icons.remove)),
              SizedBox(width: 56, child: Text('$_days', textAlign: TextAlign.center, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800))),
              IconButton.outlined(onPressed: _days < 90 ? () => setState(() => _days += 0.5) : null, icon: const Icon(Icons.add)),
            ]),
            const SizedBox(height: 12),
            TextField(controller: _reason, maxLines: 2, decoration: InputDecoration(labelText: s.t('Reason', 'មូលហេតុ'))),
            const SizedBox(height: 16),
            FilledButton(onPressed: _saving ? null : _submit, child: Text(s.t('Send request', 'ផ្ញើសំណើ'))),
          ],
        ),
      ),
    );
  }
}

class _OvertimeForm extends ConsumerStatefulWidget {
  const _OvertimeForm();
  @override
  ConsumerState<_OvertimeForm> createState() => _OvertimeFormState();
}

class _OvertimeFormState extends ConsumerState<_OvertimeForm> {
  DateTime _date = DateTime.now();
  double _hours = 2;
  String _type = 'NORMAL_OT';
  final _reason = TextEditingController();
  bool _saving = false;

  @override
  void dispose() {
    _reason.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    final s = AppStrings.of(ref);
    if (_reason.text.trim().length < 3) return showSnack(context, s.t('Add what the overtime was for', 'បញ្ចូលមូលហេតុ'), error: true);
    setState(() => _saving = true);
    final ok = await runAction(
      context,
      () => ref.read(essActionsProvider).requestOvertime(workDate: isoDay(_date), hours: _hours, type: _type, reason: _reason.text.trim()),
      success: s.t('Overtime request sent', 'បានផ្ញើសំណើថែមម៉ោង'),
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
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(s.t('Request overtime', 'ស្នើថែមម៉ោង'), style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
            const SizedBox(height: 12),
            OutlinedButton.icon(
              style: OutlinedButton.styleFrom(minimumSize: const Size.fromHeight(48)),
              onPressed: () async {
                final d = await showDatePicker(
                  context: context,
                  firstDate: DateTime.now().subtract(const Duration(days: 31)),
                  lastDate: DateTime.now().add(const Duration(days: 31)),
                  initialDate: _date,
                );
                if (d != null) setState(() => _date = d);
              },
              icon: const Icon(Icons.event),
              label: Text(fmtDate(_date)),
            ),
            const SizedBox(height: 12),
            Row(children: [
              Expanded(child: Text(s.t('Hours', 'ម៉ោង'), style: const TextStyle(fontWeight: FontWeight.w600))),
              IconButton.outlined(onPressed: _hours > 0.5 ? () => setState(() => _hours -= 0.5) : null, icon: const Icon(Icons.remove)),
              SizedBox(width: 56, child: Text('$_hours', textAlign: TextAlign.center, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800))),
              IconButton.outlined(onPressed: _hours < 16 ? () => setState(() => _hours += 0.5) : null, icon: const Icon(Icons.add)),
            ]),
            const SizedBox(height: 12),
            Wrap(spacing: 6, runSpacing: 6, children: [
              for (final t in overtimeTypes) ChoiceChip(label: Text(overtimeTypeName(s, t)), selected: _type == t, onSelected: (_) => setState(() => _type = t)),
            ]),
            const SizedBox(height: 12),
            TextField(controller: _reason, maxLines: 2, decoration: InputDecoration(labelText: s.t('What was the work?', 'ការងារអ្វី?'))),
            const SizedBox(height: 16),
            FilledButton(onPressed: _saving ? null : _submit, child: Text(s.t('Send request', 'ផ្ញើសំណើ'))),
          ],
        ),
      ),
    );
  }
}

// ───────────────────────── Payslips ─────────────────────────

class PayslipsScreen extends ConsumerWidget {
  const PayslipsScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final async = ref.watch(essPayslipsProvider);
    return Scaffold(
      appBar: AppBar(title: Text(s.t('My payslips', 'ប្រាក់ខែរបស់ខ្ញុំ'))),
      body: RefreshIndicator(
        onRefresh: () => ref.refresh(essPayslipsProvider.future),
        child: AsyncView(
          value: async,
          onRetry: () => ref.invalidate(essPayslipsProvider),
          builder: (data) {
            final items = data.list('items');
            if (items.isEmpty) {
              return ListView(children: [
                EmptyState(icon: Icons.receipt_long_outlined, title: s.t('No payslips yet', 'មិនទាន់មានប្រាក់ខែ'), message: s.t('Approved payroll shows here.', 'ប្រាក់ខែដែលបានអនុម័តនឹងបង្ហាញនៅទីនេះ។')),
              ]);
            }
            final several = (data['periodsWithSeveralRuns'] as List? ?? const []).map((e) => '$e').toSet();
            return ListView.builder(
              padding: const EdgeInsets.all(12),
              itemCount: items.length + (several.isEmpty ? 0 : 1),
              itemBuilder: (_, i) {
                if (several.isNotEmpty && i == 0) {
                  return Card(
                    color: NexoraColors.primaryBlue.withValues(alpha: 0.06),
                    child: ListTile(
                      leading: const Icon(Icons.info_outline, color: NexoraColors.primaryBlue),
                      title: Text(
                        s.t('${several.map(periodName).join(', ')}: more than one payroll run',
                            '${several.map(periodName).join(', ')}: មានបញ្ជីប្រាក់ខែច្រើនជាងមួយ'),
                        style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13.5),
                      ),
                      subtitle: Text(
                        s.t('Each run is its own payslip. Ask HR if one looks like a double.', 'បញ្ជីនីមួយៗជាប្រាក់ខែដាច់ដោយឡែក។ សួរ HR បើមើលទៅដូចស្ទួន។'),
                        style: const TextStyle(fontSize: 12.5),
                      ),
                    ),
                  );
                }
                final p = items[i - (several.isEmpty ? 0 : 1)];
                return ActionTile(
                  icon: Icons.account_balance_wallet_outlined,
                  color: NexoraColors.success,
                  title: '${periodName(p.str('periodKey'))} · ${fmtMoney(p.dbl('netSalaryUsd'))}',
                  subtitle: [
                    p.str('runNumber'),
                    '${s.t('Gross', 'សរុប')} ${fmtMoney(p.dbl('grossSalaryUsd'))}',
                    payslipPaidLabel(s, p),
                  ].where((e) => e.isNotEmpty).join(' · '),
                  onTap: () => showModalBottomSheet(
                    context: context,
                    showDragHandle: true,
                    isScrollControlled: true,
                    builder: (_) => _PayslipDetail(p: p),
                  ),
                );
              },
            );
          },
        ),
      ),
    );
  }
}

/// "2026-11" → "November 2026".
String periodName(String key) {
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  final parts = key.split('-');
  final m = parts.length == 2 ? int.tryParse(parts[1]) : null;
  if (m == null || m < 1 || m > 12) return key;
  return '${months[m - 1]} ${parts[0]}';
}

/// The person's own pay-out state (a run can be paid to some people before others).
String payslipPaidLabel(AppStrings s, Map<String, dynamic> p) {
  final own = p.str('itemPaymentStatus');
  final status = own.isNotEmpty ? own : p.str('paymentStatus');
  return switch (status) {
    'PAID' => s.t('Paid', 'បានបើក'),
    'PARTIAL' || 'PARTIALLY_PAID' => s.t('Part paid', 'បានបើកខ្លះ'),
    'PENDING' || 'UNPAID' => p.str('paymentStatus') == 'PAID' ? s.t('Paid', 'បានបើក') : s.t('Not paid yet', 'មិនទាន់បើក'),
    _ => humanize(status),
  };
}

class _PayslipDetail extends ConsumerWidget {
  final Map<String, dynamic> p;
  const _PayslipDetail({required this.p});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final base = p.dbl('baseSalaryUsd');
    // Older payslips may not carry the prorated figure: fall back to the base.
    final earned = p.containsKey('proratedBaseUsd') ? p.dbl('proratedBaseUsd') : base;
    final prorated = earned > 0 && (base - earned).abs() >= 0.01;
    final joined = DateTime.tryParse(p.str('joinedInPeriod'));
    final rate = p.integer('exchangeRateKhr');
    Widget money(String label, double v, {bool minus = false, bool bold = false, Color? color, String? note}) => Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            InfoRow(label, '${minus ? '−' : ''}${fmtMoney(v)}', bold: bold, valueColor: color ?? (minus ? NexoraColors.danger : null)),
            if (note != null)
              Padding(
                padding: const EdgeInsets.only(bottom: 4),
                child: Text(note, style: const TextStyle(fontSize: 12, color: NexoraColors.mutedText)),
              ),
          ],
        );

    return SafeArea(
      child: ConstrainedBox(
        constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * 0.85),
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(20, 0, 20, 20),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text('${s.t('Payslip', 'ប្រាក់ខែ')} · ${periodName(p.str('periodKey'))}', style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
              Text(
                [
                  p.str('runNumber'),
                  payslipPaidLabel(s, p),
                  if (p.date('paidAt') != null) fmtDate(p.date('paidAt')) else if (p.date('payDate') != null) fmtDate(p.date('payDate')),
                ].where((e) => e.isNotEmpty).join(' · '),
                style: const TextStyle(color: NexoraColors.mutedText),
              ),
              const SizedBox(height: 12),
              money(s.t('Monthly base salary', 'ប្រាក់ខែគោលប្រចាំខែ'), base),
              if (prorated)
                money(
                  s.t('Pay for days worked', 'ប្រាក់សម្រាប់ថ្ងៃធ្វើការ'),
                  earned,
                  note: joined != null
                      ? s.t('You started on ${fmtDate(joined)}, so this month is paid for the days from then.',
                          'អ្នកចាប់ផ្តើមថ្ងៃ ${fmtDate(joined)} ដូច្នេះខែនេះបើកតាមថ្ងៃចាប់ពីពេលនោះ។')
                      : s.t('Only part of the month is paid (days employed in this period).', 'បើកតែផ្នែកនៃខែ (ថ្ងៃធ្វើការក្នុងខែនេះ)។'),
                ),
              if (p.dbl('allowancesUsd') > 0) money(s.t('Allowances', 'ប្រាក់ឧបត្ថម្ភ'), p.dbl('allowancesUsd')),
              if (p.dbl('overtimeUsd') > 0) money(s.t('Overtime', 'ថែមម៉ោង'), p.dbl('overtimeUsd')),
              if (p.dbl('bonusUsd') > 0) money(s.t('Bonus', 'ប្រាក់រង្វាន់'), p.dbl('bonusUsd')),
              if (p.dbl('commissionUsd') > 0) money(s.t('Commission', 'កម្រៃជើងសារ'), p.dbl('commissionUsd')),
              if (p.dbl('reimbursementsUsd') > 0) money(s.t('Reimbursements', 'ប្រាក់សងវិញ'), p.dbl('reimbursementsUsd')),
              money(s.t('Gross pay', 'ប្រាក់ខែសរុប'), p.dbl('grossSalaryUsd'), bold: true),
              if (p.dbl('unpaidLeaveDeductionUsd') > 0) money(s.t('Unpaid leave', 'ច្បាប់គ្មានប្រាក់ខែ'), p.dbl('unpaidLeaveDeductionUsd'), minus: true),
              if (p.dbl('otherDeductionsUsd') > 0) money(s.t('Other deductions', 'ការកាត់ផ្សេងៗ'), p.dbl('otherDeductionsUsd'), minus: true),
              money(s.t('Tax on salary', 'ពន្ធលើប្រាក់បៀវត្ស'), p.dbl('taxOnSalaryUsd'), minus: true),
              money(s.t('NSSF (your 2%)', 'ប.ស.ស (២% របស់អ្នក)'), p.dbl('employeeNssfUsd'), minus: true),
              const Divider(),
              money(s.t('Net pay', 'ប្រាក់ខែទទួលបាន'), p.dbl('netSalaryUsd'), bold: true, color: NexoraColors.success),
              if (rate > 0)
                Text(
                  '≈ ${(p.dbl('netSalaryUsd') * rate).round().toString().replaceAllMapped(RegExp(r'\B(?=(\d{3})+(?!\d))'), (_) => ',')} ៛ (${s.t('rate', 'អត្រា')} $rate)',
                  textAlign: TextAlign.end,
                  style: const TextStyle(fontSize: 12.5, color: NexoraColors.mutedText),
                ),
              const SizedBox(height: 14),
              FilledButton.icon(
                key: const Key('payslip-pdf'),
                style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(46)),
                onPressed: () => openPdf(
                  context,
                  title: '${s.t('Payslip', 'ប្រាក់ខែ')} ${p.str('periodKey')}',
                  path: '/ess/payslips/${p.str('id')}/pdf',
                  fileName: 'Payslip-${p.str('periodKey')}-${p.str('runNumber')}',
                ),
                icon: const Icon(Icons.picture_as_pdf_outlined),
                label: Text(s.t('Open payslip PDF (print or share)', 'បើក PDF ប្រាក់ខែ (បោះពុម្ព ឬចែករំលែក)')),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

// ───────────────────────── Team approvals (owners, HR, supervisors) ─────────────────────────

class TeamApprovalsScreen extends ConsumerWidget {
  const TeamApprovalsScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final async = ref.watch(essTeamProvider);
    final actions = ref.read(essActionsProvider);

    Future<void> decide(Future<void> Function() call, bool approve) async {
      if (await runAction(context, call, success: approve ? s.t('Approved', 'បានអនុម័ត') : s.t('Rejected', 'បានបដិសេធ'))) {
        ref.invalidate(essTeamProvider);
      }
    }

    return Scaffold(
      appBar: AppBar(title: Text(s.t('Team approvals', 'អនុម័តក្រុម'))),
      body: RefreshIndicator(
        onRefresh: () => ref.refresh(essTeamProvider.future),
        child: AsyncView(
          value: async,
          onRetry: () => ref.invalidate(essTeamProvider),
          builder: (data) {
            final leaves = data.list('leaveRequests').where((l) => l.str('status') == 'PENDING').toList();
            final ots = data.list('overtimeRequests').where((o) => ['PENDING', 'SUPERVISOR_APPROVED'].contains(o.str('status'))).toList();
            String who(Map<String, dynamic> r) {
              final e = r.obj('employee');
              return '${e.str('firstName')} ${e.str('lastName')}'.trim();
            }

            if (leaves.isEmpty && ots.isEmpty) {
              return ListView(padding: const EdgeInsets.all(16), children: [
                const TeamExtras(),
                EmptyState(icon: Icons.task_alt, title: s.noTasks, message: s.t('${data.list('members').length} people in your team', 'មាន ${data.list('members').length} នាក់ក្នុងក្រុម')),
              ]);
            }
            return ListView(
              padding: const EdgeInsets.all(16),
              children: [
                const TeamExtras(),
                if (leaves.isNotEmpty) SectionTitle('${s.t('Leave', 'ច្បាប់')} (${leaves.length})'),
                for (final l in leaves)
                  _DecisionCard(
                    title: who(l),
                    lines: [
                      '${leaveTypeName(s, l.str('leaveType'))} · ${LeaveScreen._days(l.dbl('days'))}',
                      '${fmtDate(DateTime.tryParse(l.str('startDate')))} → ${fmtDate(DateTime.tryParse(l.str('endDate')))}',
                      l.str('reason'),
                    ],
                    onApprove: () => decide(() => actions.decideLeave(l.str('id'), true), true),
                    onReject: () => decide(() => actions.decideLeave(l.str('id'), false), false),
                  ),
                if (ots.isNotEmpty) SectionTitle('${s.t('Overtime', 'ថែមម៉ោង')} (${ots.length})'),
                for (final o in ots)
                  _DecisionCard(
                    title: who(o),
                    lines: [
                      '${fmtDate(DateTime.tryParse(o.str('workDate')))} · ${o.dbl('requestedHours')}h · ${overtimeTypeName(s, o.str('classification'))}',
                      o.str('reason'),
                    ],
                    onApprove: () => decide(() => actions.decideOvertime(o.str('id'), true), true),
                    onReject: () => decide(() => actions.decideOvertime(o.str('id'), false), false),
                  ),
              ],
            );
          },
        ),
      ),
    );
  }
}

class _DecisionCard extends ConsumerWidget {
  final String title;
  final List<String> lines;
  final VoidCallback onApprove;
  final VoidCallback onReject;
  const _DecisionCard({required this.title, required this.lines, required this.onApprove, required this.onReject});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    return Card(
      margin: const EdgeInsets.only(bottom: 10),
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(title, style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 15)),
            const SizedBox(height: 4),
            for (final l in lines.where((l) => l.isNotEmpty)) Text(l, style: const TextStyle(color: NexoraColors.mutedText)),
            const SizedBox(height: 10),
            Row(children: [
              Expanded(
                child: OutlinedButton(
                  style: OutlinedButton.styleFrom(foregroundColor: NexoraColors.danger, minimumSize: const Size.fromHeight(42)),
                  onPressed: onReject,
                  child: Text(s.reject),
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: FilledButton(
                  style: FilledButton.styleFrom(backgroundColor: NexoraColors.success, minimumSize: const Size.fromHeight(42)),
                  onPressed: onApprove,
                  child: Text(s.approve),
                ),
              ),
            ]),
          ],
        ),
      ),
    );
  }
}
