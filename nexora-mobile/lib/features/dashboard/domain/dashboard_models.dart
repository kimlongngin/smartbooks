import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../auth/presentation/auth_provider.dart';

class ManagerMetrics {
  final double todayRevenue;
  final int todayOrders;
  final double totalRevenue;
  final int totalOrders;
  final double unpaidBalance;
  final int lowStockCount;
  final int openChats;
  final int leadsCount;
  final int pendingApprovals;

  const ManagerMetrics({
    required this.todayRevenue,
    required this.todayOrders,
    required this.totalRevenue,
    required this.totalOrders,
    required this.unpaidBalance,
    required this.lowStockCount,
    required this.openChats,
    required this.leadsCount,
    required this.pendingApprovals,
  });

  factory ManagerMetrics.fromJson(Map<String, dynamic> json) => ManagerMetrics(
        todayRevenue: (json['todayRevenue'] as num?)?.toDouble() ?? 0,
        todayOrders: (json['todayOrders'] as num?)?.toInt() ?? 0,
        totalRevenue: (json['totalRevenue'] as num?)?.toDouble() ?? 0,
        totalOrders: (json['totalOrders'] as num?)?.toInt() ?? 0,
        unpaidBalance: (json['unpaidBalance'] as num?)?.toDouble() ?? 0,
        lowStockCount: (json['lowStockCount'] as num?)?.toInt() ?? 0,
        openChats: (json['openChats'] as num?)?.toInt() ?? 0,
        leadsCount: (json['leadsCount'] as num?)?.toInt() ?? 0,
        pendingApprovals: (json['pendingApprovals'] as num?)?.toInt() ?? 0,
      );
}

class EmployeeMetrics {
  final bool checkedInToday;
  final String? checkInAt;
  final String? checkOutAt;
  final double annualLeaveBalance;
  final double sickLeaveBalance;
  final int assignedTasks;

  const EmployeeMetrics({
    required this.checkedInToday,
    this.checkInAt,
    this.checkOutAt,
    required this.annualLeaveBalance,
    required this.sickLeaveBalance,
    required this.assignedTasks,
  });

  factory EmployeeMetrics.fromJson(Map<String, dynamic> json) => EmployeeMetrics(
        checkedInToday: json['checkedInToday'] == true,
        checkInAt: json['checkInAt']?.toString(),
        checkOutAt: json['checkOutAt']?.toString(),
        annualLeaveBalance: (json['annualLeaveBalance'] as num?)?.toDouble() ?? 0,
        sickLeaveBalance: (json['sickLeaveBalance'] as num?)?.toDouble() ?? 0,
        assignedTasks: (json['assignedTasks'] as num?)?.toInt() ?? 0,
      );
}

class DashboardData {
  final String mode;
  final String companyName;
  final String currency;
  final ManagerMetrics? manager;
  final EmployeeMetrics employee;

  const DashboardData({
    required this.mode,
    required this.companyName,
    required this.currency,
    this.manager,
    required this.employee,
  });

  factory DashboardData.fromJson(Map<String, dynamic> json) {
    final comp = Map<String, dynamic>.from(json['company'] as Map? ?? {});
    return DashboardData(
      mode: json['mode']?.toString() ?? 'EMPLOYEE',
      companyName: comp['name']?.toString() ?? 'AutoBooks',
      currency: comp['currency']?.toString() ?? 'USD',
      manager: json['manager'] != null
          ? ManagerMetrics.fromJson(Map<String, dynamic>.from(json['manager'] as Map))
          : null,
      employee: EmployeeMetrics.fromJson(
        Map<String, dynamic>.from(json['employee'] as Map? ?? {}),
      ),
    );
  }
}

final dashboardProvider = FutureProvider<DashboardData>((ref) async {
  final api = scopedApi(ref);
  final res = await api.getJson('/mobile/dashboard');
  return DashboardData.fromJson(res);
});
