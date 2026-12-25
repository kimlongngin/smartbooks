import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../auth/presentation/auth_provider.dart';

/// Smart Banking & Treasury API providers — mirrors `/api/v1/banking/*` on the AutoBooks server.

final bankingDashboardProvider = FutureProvider.autoDispose<Map<String, dynamic>>((ref) {
  return scopedApi(ref).getJson('/banking/dashboard');
});

final bankingRegisterProvider = FutureProvider.autoDispose
    .family<Map<String, dynamic>, ({String accountId, String search})>((ref, args) {
  return scopedApi(ref).getJson(
    '/banking/register/${args.accountId}',
    queryParameters: {
      if (args.search.trim().isNotEmpty) 'search': args.search.trim(),
      'limit': 150,
    },
  );
});

final undepositedFundsProvider = FutureProvider.autoDispose<Map<String, dynamic>>((ref) {
  return scopedApi(ref).getJson('/banking/undeposited-funds', queryParameters: {'status': 'HELD'});
});

final bankingLoansProvider = FutureProvider.autoDispose<Map<String, dynamic>>((ref) {
  return scopedApi(ref).getJson('/banking/loans');
});

final bankingOtherNamesProvider = FutureProvider.autoDispose<Map<String, dynamic>>((ref) {
  return scopedApi(ref).getJson('/banking/other-names');
});
