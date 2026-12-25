import 'package:uuid/uuid.dart';
import '../../products/data/products_api.dart';

/// One line in the cart: a product, optionally one of its options (variant), and how many.
class CartLine {
  final Product product;
  final ProductVariant? variant;
  final int qty;
  const CartLine({required this.product, this.variant, required this.qty});

  String get key => '${product.id}|${variant?.code ?? ''}';
  double get unitPrice => variant?.price ?? product.price;
  double get total => unitPrice * qty;
  CartLine withQty(int q) => CartLine(product: product, variant: variant, qty: q);
}

/// The sale being built. Prices shown here are a preview; the server prices every line again at checkout.
class Cart {
  static const _uuid = Uuid();
  final List<CartLine> lines;

  /// One key per sale: a double tap, or a retry after a lost connection, still makes one order.
  final String saleKey;
  final double taxRatePct;

  /// 'AMOUNT' (Fixed $) or 'PERCENT' (%).
  final String discountType;
  final double discountValue;
  final double shipping;
  final String customerName;
  final String customerPhone;

  Cart({
    this.lines = const [],
    String? saleKey,
    this.taxRatePct = 10,
    this.discountType = 'AMOUNT',
    this.discountValue = 0,
    this.shipping = 0,
    this.customerName = '',
    this.customerPhone = '',
  }) : saleKey = saleKey ?? 'mob_pos_${_uuid.v4()}';

  bool get isEmpty => lines.isEmpty;
  int get count => lines.fold(0, (n, l) => n + l.qty);
  String get currency => lines.isEmpty ? 'USD' : lines.first.product.currency;
  double get subtotal => _round(lines.fold(0.0, (s, l) => s + l.total));

  double get discountAmount {
    if (discountValue <= 0 || subtotal <= 0) return 0;
    if (discountType == 'PERCENT') {
      return _round(subtotal * discountValue.clamp(0, 100) / 100);
    }
    return _round(discountValue.clamp(0, subtotal));
  }

  double get taxableSubtotal => _round((subtotal - discountAmount).clamp(0, double.infinity));
  double get tax => _round(taxableSubtotal * taxRatePct / 100);
  double get total => _round(taxableSubtotal + tax + (shipping > 0 ? shipping : 0));

  Cart _copy({
    List<CartLine>? lines,
    String? saleKey,
    double? taxRatePct,
    String? discountType,
    double? discountValue,
    double? shipping,
    String? customerName,
    String? customerPhone,
  }) =>
      Cart(
        lines: lines ?? this.lines,
        saleKey: saleKey ?? this.saleKey,
        taxRatePct: taxRatePct ?? this.taxRatePct,
        discountType: discountType ?? this.discountType,
        discountValue: discountValue ?? this.discountValue,
        shipping: shipping ?? this.shipping,
        customerName: customerName ?? this.customerName,
        customerPhone: customerPhone ?? this.customerPhone,
      );

  /// How many of a product are in the cart, over all its options (stock is counted per product).
  int qtyOf(String productId) => lines.where((l) => l.product.id == productId).fold(0, (n, l) => n + l.qty);

  /// Adds one. Returns null when it cannot: the reason is given by [addProblem].
  Cart? add(Product p, {ProductVariant? variant, int qty = 1}) {
    if (addProblem(p, qty: qty) != null) return null;
    final key = '${p.id}|${variant?.code ?? ''}';
    final i = lines.indexWhere((l) => l.key == key);
    final next = [...lines];
    if (i >= 0) {
      next[i] = next[i].withQty(next[i].qty + qty);
    } else {
      next.add(CartLine(product: p, variant: variant, qty: qty));
    }
    return _copy(lines: next);
  }

  /// Why [p] cannot be added: 'OUT' (sold out), 'STOCK' (no more available), 'CURRENCY' (cart is another currency).
  String? addProblem(Product p, {int qty = 1}) {
    if (!p.canSell) return 'OUT';
    final max = p.maxQty;
    if (max != null && qtyOf(p.id) + qty > max) return 'STOCK';
    if (lines.isNotEmpty && p.currency != currency) return 'CURRENCY';
    return null;
  }

  Cart setQty(String key, int qty) {
    final next = <CartLine>[];
    for (final l in lines) {
      if (l.key != key) {
        next.add(l);
      } else if (qty > 0) {
        final max = l.product.maxQty;
        final others = qtyOf(l.product.id) - l.qty;
        next.add(l.withQty(max == null ? qty : qty.clamp(0, (max - others).clamp(0, 1 << 30))));
      }
    }
    return _copy(lines: next.where((l) => l.qty > 0).toList());
  }

  /// Takes one of [productId] back out: from the line added last (if it has options, the last option chosen).
  Cart removeOne(String productId) {
    final i = lines.lastIndexWhere((l) => l.product.id == productId);
    if (i < 0) return this;
    return setQty(lines[i].key, lines[i].qty - 1);
  }

  /// Takes a whole line out (all of that product/option).
  Cart removeLine(String key) => setQty(key, 0);

  /// Puts a removed line back where it was (undo).
  Cart restore(CartLine line, int index) {
    final next = [...lines]..insert(index.clamp(0, lines.length), line);
    return _copy(lines: next);
  }

  Cart withTax(double pct) => _copy(taxRatePct: pct.clamp(0, 50));
  Cart withDiscount({String? type, double? value}) => _copy(
        discountType: type ?? discountType,
        discountValue: (value ?? discountValue).clamp(0, double.infinity),
      );
  Cart withShipping(double amount) => _copy(shipping: amount.clamp(0, double.infinity));
  Cart withCustomer({String? name, String? phone}) => _copy(
        customerName: name ?? customerName,
        customerPhone: phone ?? customerPhone,
      );

  /// The body for POST /commerce/pos/checkout. Prices are not sent: the server prices catalog lines itself.
  Map<String, dynamic> checkoutPayload({
    String? method,
    double? tendered,
    String? customerName,
    String? customerPhone,
    String? warehouseId,
  }) {
    final finalName = (customerName != null && customerName.trim().isNotEmpty) ? customerName.trim() : this.customerName.trim();
    final finalPhone = (customerPhone != null && customerPhone.trim().isNotEmpty) ? customerPhone.trim() : this.customerPhone.trim();
    return {
      'idempotencyKey': saleKey,
      'channel': 'POS',
      'taxRatePct': taxRatePct,
      if (discountValue > 0) 'discountType': discountType,
      if (discountValue > 0) 'discountValue': discountValue,
      if (shipping > 0) 'notes': 'Shipping: ${shipping.toStringAsFixed(2)}',
      if (warehouseId != null && warehouseId.isNotEmpty) 'warehouseId': warehouseId,
      if (finalName.isNotEmpty) 'customerName': finalName,
      if (finalPhone.isNotEmpty) 'customerPhone': finalPhone,
      'items': [
        for (final l in lines)
          {
            'productId': l.product.id,
            'quantity': l.qty,
            if (l.variant?.code != null) 'variantSku': l.variant!.code,
          },
      ],
      'payment': method == null || tendered == null || tendered <= 0 ? null : {'method': method, 'tendered': tendered, 'reference': null},
    };
  }

  static double _round(double v) => (v * 100).roundToDouble() / 100;
}
