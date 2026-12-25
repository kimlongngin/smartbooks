import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../core/network/api_client.dart';
import '../../auth/presentation/auth_provider.dart';

/// Employee self-service (/ess): the same portal the web uses, so rules (shifts, leave balance, approvals) match.

/// { linked, isCompanyAdmin, isSupervisor, actions[], employee, todaySummary, activeShift, monthStats, recentPayslips }
final essMeProvider = FutureProvider.autoDispose<Map<String, dynamic>>((ref) {
  return scopedApi(ref).getJson('/ess/me');
});

/// { summaries, events, shifts, corrections }
final essAttendanceProvider = FutureProvider.autoDispose<Map<String, dynamic>>((ref) {
  return scopedApi(ref).getJson('/ess/attendance');
});

/// { overtimeRequests, leaveRequests, leaveBalances }
final essRequestsProvider = FutureProvider.autoDispose<Map<String, dynamic>>((ref) {
  return scopedApi(ref).getJson('/ess/requests');
});

/// { items }
final essPayslipsProvider = FutureProvider.autoDispose<Map<String, dynamic>>((ref) {
  return scopedApi(ref).getJson('/ess/payslips');
});

/// { members, overtimeRequests, leaveRequests, corrections, recentAttendance }
final essTeamProvider = FutureProvider.autoDispose<Map<String, dynamic>>((ref) {
  return scopedApi(ref).getJson('/ess/team');
});

const leaveTypes = ['ANNUAL', 'SICK', 'SPECIAL', 'MATERNITY', 'UNPAID'];
const overtimeTypes = ['NORMAL_OT', 'NIGHT_OT', 'REST_DAY_OT', 'HOLIDAY_OT'];

class EssActions {
  final ApiClient _api;
  EssActions(this._api);

  Future<void> checkIn() => _api.postJson('/ess/check-in', data: {'deviceRef': 'MOBILE_APP'});
  Future<void> checkOut() => _api.postJson('/ess/check-out', data: {'deviceRef': 'MOBILE_APP'});

  /// Check in or out by scanning the attendance station's QR (the server decides which, from today's record).
  Future<Map<String, dynamic>> scanAttendanceQr(String token) => _api.postJson('/ess/qr/scan', data: {'qrToken': token});

  Future<void> requestLeave({
    required String type,
    required String startDate,
    required String endDate,
    required double days,
    required String reason,
  }) =>
      _api.postJson('/ess/leave', data: {'leaveType': type, 'startDate': startDate, 'endDate': endDate, 'days': days, 'reason': reason});

  Future<void> requestOvertime({required String workDate, required double hours, required String type, required String reason}) =>
      _api.postJson('/ess/overtime', data: {'workDate': workDate, 'requestedHours': hours, 'classification': type, 'reason': reason});

  Future<void> decideLeave(String id, bool approve) =>
      _api.postJson('/ess/team/leave/$id/decide', data: {'decision': approve ? 'APPROVE' : 'REJECT'});
  Future<void> decideOvertime(String id, bool approve) =>
      _api.postJson('/ess/team/overtime/$id/decide', data: {'decision': approve ? 'APPROVE' : 'REJECT'});
}

final essActionsProvider = Provider<EssActions>((ref) => EssActions(ref.watch(apiClientProvider)));
