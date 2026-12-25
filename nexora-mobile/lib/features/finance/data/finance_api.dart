import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../auth/presentation/auth_provider.dart';

/// Accounting & Finance: the same reports as the web, readable by owners and anyone given Accounting access.

String periodKeyOf(DateTime d) => '${d.year}-${d.month.toString().padLeft(2, '0')}';
String thisPeriod() => periodKeyOf(DateTime.now());
String previousPeriod([String? key]) {
  final base = key == null ? DateTime.now() : DateTime(int.parse(key.substring(0, 4)), int.parse(key.substring(5, 7)));
  return periodKeyOf(DateTime(base.year, base.month - 1));
}

/// { kpis: {cashAndBankBalance, accountsReceivable, accountsPayable, vatPayable, totalRevenue, grossProfit, netIncome, ...}, currentPeriod }
final accountingOverviewProvider = FutureProvider.autoDispose<Map<String, dynamic>>((ref) {
  return scopedApi(ref).getJson('/accounting/overview');
});

/// { totalRevenue, totalCogs, grossProfit, totalOperatingExpenses, netIncome, grossMarginPct, netMarginPct, ... }
final pnlProvider = FutureProvider.autoDispose.family<Map<String, dynamic>, String>((ref, period) {
  return scopedApi(ref).getJson('/accounting/reports/pnl', queryParameters: {'period': period});
});

/// { arTotal, arItems[{id, orderNumber, customerName, customerPhone, orderDate, grandTotal, paidAmount, balance, bucket}], apTotal, apItems }
final agingProvider = FutureProvider.autoDispose<Map<String, dynamic>>((ref) {
  return scopedApi(ref).getJson('/accounting/reports/aging');
});

/// { items, byMethod, total } — '' for all time, or YYYY-MM.
final paymentsReceivedProvider = FutureProvider.autoDispose.family<Map<String, dynamic>, String>((ref, period) {
  return scopedApi(ref).getJson('/accounting/payments-received', queryParameters: {'period': period});
});

/// { period, health: {score, grade, gradeLabel, gradeLabelKm, blockers}, checks[], pnl, previous, tax }
final monthEndProvider = FutureProvider.autoDispose.family<Map<String, dynamic>, String>((ref, period) {
  return scopedApi(ref).getJson('/accounting/close/$period');
});
