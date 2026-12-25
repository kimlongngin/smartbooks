import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../core/widgets/ui.dart';
import '../../auth/presentation/auth_provider.dart';

/// One size/flavour of a product. Only variants with a code (SKU or barcode) can be sold on their own.
class ProductVariant {
  final int index;
  final String label;
  final String? sku;
  final String? barcode;
  final double price;
  const ProductVariant({required this.index, required this.label, this.sku, this.barcode, required this.price});

  /// What checkout sends as `variantSku` (the server matches SKU or barcode).
  String? get code => sku ?? barcode;

  factory ProductVariant.fromJson(Map<String, dynamic> j) => ProductVariant(
        index: j.integer('index'),
        label: j.str('label', 'Variant'),
        sku: j.strOrNull('sku'),
        barcode: j.strOrNull('barcode'),
        price: j.dbl('price'),
      );
}

class ProductCategory {
  final String id;
  final String name;
  final String? nameKm;
  final int count;
  const ProductCategory({required this.id, required this.name, this.nameKm, this.count = 0});

  factory ProductCategory.fromJson(Map<String, dynamic> j) =>
      ProductCategory(id: j.str('id'), name: j.str('name'), nameKm: j.strOrNull('nameKm'), count: j.integer('count'));
}

/// A product as GET /mobile/products returns it. `price` is what one unit sells for today (after the standing
/// discount); `listPrice` is before it.
class Product {
  final String id;
  final String name;
  final String? nameKm;
  final String sku;
  final String? barcode;
  final String unit;
  final String currency;
  final double price;
  final double listPrice;
  final String? imageUrl;
  final List<String> images;
  final int stockQty;
  final int availableQty;
  final bool trackInventory;
  final bool allowNegativeStock;

  /// IN | LOW | OUT | UNTRACKED
  final String stockStatus;
  final bool canSell;
  final ProductCategory? category;
  final List<ProductVariant> variants;
  final String? description;

  const Product({
    required this.id,
    required this.name,
    this.nameKm,
    required this.sku,
    this.barcode,
    this.unit = 'pcs',
    this.currency = 'USD',
    required this.price,
    required this.listPrice,
    this.imageUrl,
    this.images = const [],
    this.stockQty = 0,
    this.availableQty = 0,
    this.trackInventory = true,
    this.allowNegativeStock = false,
    this.stockStatus = 'IN',
    this.canSell = true,
    this.category,
    this.variants = const [],
    this.description,
  });

  bool get hasDiscount => listPrice > price + 0.004;

  /// Variants the cashier can choose at checkout.
  List<ProductVariant> get sellableVariants => variants.where((v) => v.code != null).toList();

  /// The most that can go in one cart, or null when stock does not limit the sale.
  int? get maxQty => trackInventory && !allowNegativeStock ? (availableQty < 0 ? 0 : availableQty) : null;

  String displayName(bool km) => km && (nameKm?.isNotEmpty ?? false) ? nameKm! : name;

  factory Product.fromJson(Map<String, dynamic> j) {
    final price = j.dbl('price');
    final images = (j['images'] is List ? (j['images'] as List) : const [])
        .whereType<String>()
        .where((u) => u.trim().isNotEmpty)
        .toList();
    final image = j.strOrNull('imageUrl');
    if (image != null && !images.contains(image)) images.insert(0, image);
    final stockQty = j.integer('stockQty');
    final cat = j.objOrNull('category');
    return Product(
      id: j.str('id'),
      name: j.str('name', 'Product'),
      nameKm: j.strOrNull('nameKm'),
      sku: j.str('sku'),
      barcode: j.strOrNull('barcode'),
      unit: j.str('unit', 'pcs'),
      currency: j.str('currency', 'USD'),
      price: price,
      listPrice: j.containsKey('listPrice') ? j.dbl('listPrice') : price,
      imageUrl: images.isEmpty ? null : images.first,
      images: images,
      stockQty: stockQty,
      availableQty: j.containsKey('availableQty') ? j.integer('availableQty') : stockQty,
      trackInventory: j['trackInventory'] is bool ? j['trackInventory'] as bool : true,
      allowNegativeStock: j.flag('allowNegativeStock'),
      stockStatus: j.str('stockStatus', 'IN'),
      canSell: j['canSell'] is bool ? j['canSell'] as bool : true,
      category: cat == null || cat['id'] == null ? null : ProductCategory.fromJson(cat),
      variants: j.list('variants').map(ProductVariant.fromJson).toList(),
      description: j.strOrNull('description'),
    );
  }
}

const productSorts = ['name', 'price_asc', 'price_desc', 'newest', 'stock'];

typedef ProductQuery = ({String q, String? categoryId, bool inStock, String sort});

const ProductQuery defaultProductQuery = (q: '', categoryId: null, inStock: false, sort: 'name');

class CatalogState {
  final List<Product> items;
  final List<ProductCategory> categories;
  final int total;
  final bool hasMore;
  final bool loading;
  final bool loadingMore;
  final Object? error;

  /// The next page failed: the list stays, with a retry at the bottom.
  final Object? moreError;
  final bool canSell;

  const CatalogState({
    this.items = const [],
    this.categories = const [],
    this.total = 0,
    this.hasMore = false,
    this.loading = true,
    this.loadingMore = false,
    this.error,
    this.moreError,
    this.canSell = false,
  });

  CatalogState copyWith({
    List<Product>? items,
    List<ProductCategory>? categories,
    int? total,
    bool? hasMore,
    bool? loading,
    bool? loadingMore,
    Object? error,
    Object? moreError,
    bool? canSell,
    bool clearErrors = false,
  }) =>
      CatalogState(
        items: items ?? this.items,
        categories: categories ?? this.categories,
        total: total ?? this.total,
        hasMore: hasMore ?? this.hasMore,
        loading: loading ?? this.loading,
        loadingMore: loadingMore ?? this.loadingMore,
        error: clearErrors ? error : (error ?? this.error),
        moreError: clearErrors ? moreError : (moreError ?? this.moreError),
        canSell: canSell ?? this.canSell,
      );
}

/// Pages through GET /mobile/products for one search/filter; a new search makes a new catalog.
class ProductCatalog extends StateNotifier<CatalogState> {
  final Future<Map<String, dynamic>> Function(Map<String, dynamic> query) _fetch;
  final ProductQuery query;
  static const pageSize = 30;
  int _generation = 0;

  ProductCatalog(this._fetch, this.query) : super(const CatalogState()) {
    refresh();
  }

  Map<String, dynamic> _params(int offset) => {
        'q': query.q.trim(),
        'categoryId': query.categoryId,
        'inStock': query.inStock ? '1' : null,
        'sort': query.sort == 'name' ? null : query.sort,
        'limit': '$pageSize',
        'offset': offset == 0 ? null : '$offset',
      };

  Future<void> refresh() async {
    final gen = ++_generation;
    state = state.copyWith(loading: state.items.isEmpty, clearErrors: true);
    try {
      final res = await _fetch(_params(0));
      if (!mounted || gen != _generation) return;
      state = CatalogState(
        items: res.list('products').map(Product.fromJson).toList(),
        categories: res.list('categories').map(ProductCategory.fromJson).toList(),
        total: res.integer('total'),
        hasMore: res.flag('hasMore'),
        loading: false,
        canSell: res.flag('canSell'),
      );
    } catch (e) {
      if (!mounted || gen != _generation) return;
      state = state.copyWith(loading: false, error: e);
    }
  }

  Future<void> loadMore() async {
    if (state.loading || state.loadingMore || !state.hasMore || state.error != null) return;
    final gen = _generation;
    state = state.copyWith(loadingMore: true, clearErrors: true);
    try {
      final res = await _fetch(_params(state.items.length));
      if (!mounted || gen != _generation) return;
      final seen = state.items.map((p) => p.id).toSet();
      final next = res.list('products').map(Product.fromJson).where((p) => seen.add(p.id));
      state = state.copyWith(
        items: [...state.items, ...next],
        total: res.integer('total'),
        hasMore: res.flag('hasMore'),
        loadingMore: false,
      );
    } catch (e) {
      if (!mounted || gen != _generation) return;
      state = state.copyWith(loadingMore: false, moreError: e);
    }
  }
}

final productCatalogProvider =
    StateNotifierProvider.autoDispose.family<ProductCatalog, CatalogState, ProductQuery>((ref, query) {
  final api = scopedApi(ref);
  return ProductCatalog((q) => api.getJson('/mobile/products', queryParameters: q), query);
});

/// GET /mobile/products/:id → { product, canSell }
final productDetailProvider = FutureProvider.autoDispose.family<Product, String>((ref, id) async {
  final res = await scopedApi(ref).getJson('/mobile/products/$id');
  return Product.fromJson(res.obj('product'));
});
