import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:uuid/uuid.dart';
import '../../../core/network/api_client.dart';
import '../../auth/presentation/auth_provider.dart';

typedef OrdersQuery = ({bool mine, String status, String q});

/// GET /commerce/orders → { items (with items, payments, allowedNextStatuses), counts }
final ordersListProvider = FutureProvider.autoDispose.family<Map<String, dynamic>, OrdersQuery>((ref, query) {
  return scopedApi(ref).getJson('/commerce/orders', queryParameters: {
    'status': query.status,
    'q': query.q,
    'seller': query.mine ? 'me' : null,
  });
});

/// GET /commerce/orders/:id → { order }
final orderDetailProvider = FutureProvider.autoDispose.family<Map<String, dynamic>, String>((ref, id) async {
  final res = await scopedApi(ref).getJson('/commerce/orders/$id');
  return Map<String, dynamic>.from(res['order'] as Map? ?? {});
});

const paymentMethods = ['CASH', 'BANK_TRANSFER', 'KHQR', 'CARD'];
const confirmationSources = ['PHONE', 'MESSENGER', 'TELEGRAM', 'COURIER', 'OTHER'];

class OrderActions {
  final ApiClient _api;
  OrderActions(this._api);
  static const _uuid = Uuid();

  /// PENDING → CONFIRMED: takes the stock out and issues the invoice.
  Future<void> confirm(String id) => _api.postJson('/commerce/orders/$id/confirm');
  Future<void> cancel(String id, String reason) => _api.postJson('/commerce/orders/$id/cancel', data: {'reason': reason});

  /// Delivery steps: SENT, RECEIVED (needs how the customer confirmed), NOT_RECEIVED, COMPLETED.
  Future<void> setStatus(String id, String status, {String? source, String? notes}) => _api.postJson(
        '/commerce/orders/$id/status',
        data: {'status': status, 'confirmationSource': ?source, 'notes': ?notes, 'idempotencyKey': 'mob_${_uuid.v4()}'},
      );

  static String newKey() => 'mob_${_uuid.v4()}';

  /// [key] is made once per payment form, so a double tap or a retry after a timeout records the payment once.
  Future<void> recordPayment(String id, {required double amount, required String method, String? reference, required String key}) =>
      _api.postJson(
        '/commerce/orders/$id/payments',
        data: {
          'amount': amount,
          'method': method,
          if (reference != null && reference.isNotEmpty) 'reference': reference,
          'idempotencyKey': key,
        },
      );

  /// The customer's pay page (KHQR / bank / proof upload). Same link every time for one order.
  Future<String> paymentLink(String id) async {
    final res = await _api.postJson('/sales/orders/$id/payment-link');
    return res['url']?.toString() ?? res['path']?.toString() ?? '';
  }
}

final orderActionsProvider = Provider<OrderActions>((ref) => OrderActions(ref.watch(apiClientProvider)));
