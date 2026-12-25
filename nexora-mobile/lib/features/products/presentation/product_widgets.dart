import 'dart:async';
import 'dart:convert';
import 'dart:math' as math;
import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../core/l10n/app_strings.dart';
import '../../../core/network/api_client.dart';
import '../../../core/theme/app_theme.dart';
import '../../../core/widgets/ui.dart';
import '../data/products_api.dart';

/// A product picture from the server. Shows a neat placeholder while loading, when there is no picture, or when
/// it cannot be loaded (offline, removed file) — never a broken image.
class ProductImage extends ConsumerWidget {
  final String? path;
  final double? width;
  final double? height;
  final BoxFit fit;
  final double radius;
  final double iconSize;

  /// Decode at full size (the zoomable viewer); otherwise pictures decode at the size shown.
  final bool fullSize;

  const ProductImage(
    this.path, {
    super.key,
    this.width,
    this.height,
    this.fit = BoxFit.cover,
    this.radius = 12,
    this.iconSize = 32,
    this.fullSize = false,
  });

  Uint8List? _decodeDataUri(String? raw) {
    final p = raw?.trim() ?? '';
    if (!p.startsWith('data:image/')) return null;
    final comma = p.indexOf(',');
    if (comma < 0) return null;
    try {
      return base64Decode(p.substring(comma + 1));
    } catch (_) {
      return null;
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final memBytes = _decodeDataUri(path);
    final url = memBytes == null ? ref.watch(apiClientProvider).mediaUrl(path) : null;
    final placeholder = _Placeholder(iconSize: iconSize, hasImage: memBytes != null || url != null);
    Widget child;
    if (memBytes != null) {
      child = Image.memory(
        memBytes,
        fit: fit,
        width: width,
        height: height,
        gaplessPlayback: true,
        errorBuilder: (_, _, _) => _Placeholder(iconSize: iconSize, hasImage: false),
      );
    } else if (url == null) {
      child = placeholder;
    } else {
      final dpr = MediaQuery.maybeDevicePixelRatioOf(context) ?? 2;
      child = Image.network(
        url,
        fit: fit,
        width: width,
        height: height,
        // Decode at the size shown, so a long list of photos stays light on memory.
        cacheWidth: fullSize ? null : (width == null || !width!.isFinite ? 600 : (width! * dpr).round().clamp(64, 1400)),
        gaplessPlayback: true,
        loadingBuilder: (context, img, progress) => progress == null ? img : placeholder,
        errorBuilder: (_, _, _) => _Placeholder(iconSize: iconSize, hasImage: false),
      );
    }
    return ClipRRect(
      borderRadius: BorderRadius.circular(radius),
      child: SizedBox(width: width, height: height, child: child),
    );
  }
}

class _Placeholder extends StatelessWidget {
  final double iconSize;
  final bool hasImage;
  const _Placeholder({required this.iconSize, required this.hasImage});

  @override
  Widget build(BuildContext context) {
    final dark = Theme.of(context).brightness == Brightness.dark;
    return ColoredBox(
      color: dark ? const Color(0xFF1E293B) : const Color(0xFFF1F5F9),
      child: Center(
        child: Icon(
          hasImage ? Icons.image_outlined : Icons.inventory_2_outlined,
          size: iconSize,
          color: NexoraColors.mutedText.withValues(alpha: 0.6),
        ),
      ),
    );
  }
}

/// Price with the before-discount price struck through when there is a standing discount.
class PriceText extends StatelessWidget {
  final Product product;
  final double fontSize;
  const PriceText(this.product, {super.key, this.fontSize = 15});

  @override
  Widget build(BuildContext context) {
    return FittedBox(
      fit: BoxFit.scaleDown,
      alignment: Alignment.centerLeft,
      child: Row(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.baseline,
        textBaseline: TextBaseline.alphabetic,
        children: [
          Text(
            fmtMoney(product.price, product.currency),
            style: TextStyle(fontSize: fontSize, fontWeight: FontWeight.w800, color: NexoraColors.primaryBlue),
          ),
          if (product.hasDiscount) ...[
            const SizedBox(width: 6),
            Text(
              fmtMoney(product.listPrice, product.currency),
              style: TextStyle(
                fontSize: fontSize * 0.78,
                color: NexoraColors.mutedText,
                decoration: TextDecoration.lineThrough,
              ),
            ),
          ],
        ],
      ),
    );
  }
}

/// "12 in stock", "Only 3 left", "Out of stock".
class StockBadge extends ConsumerWidget {
  final Product product;
  final bool compact;
  const StockBadge(this.product, {super.key, this.compact = true});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final (String label, Color color) = switch (product.stockStatus) {
      'OUT' => (s.t('Out of stock', 'អស់ស្តុក'), NexoraColors.danger),
      'LOW' => (s.t('Only ${product.availableQty} left', 'នៅសល់ ${product.availableQty}'), NexoraColors.warning),
      'UNTRACKED' => (s.t('Available', 'មាន'), NexoraColors.success),
      _ => (compact ? s.t('${product.availableQty} in stock', 'ស្តុក ${product.availableQty}') : s.t('${product.availableQty} ${product.unit} in stock', 'ស្តុក ${product.availableQty} ${product.unit}'), NexoraColors.success),
    };
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(color: color.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(20)),
      child: Text(
        label,
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: color),
      ),
    );
  }
}

/// One product in the grid: picture, name, price and stock. In the sell screen it also shows how many are in the
/// cart and an add button.
class ProductTile extends ConsumerWidget {
  final Product product;
  final VoidCallback onTap;
  final VoidCallback? onLongPress;
  final VoidCallback? onAdd;

  /// Takes one back out of the cart (shown on the picture while the product is in the cart).
  final VoidCallback? onRemove;
  final int inCart;

  const ProductTile({super.key, required this.product, required this.onTap, this.onLongPress, this.onAdd, this.onRemove, this.inCart = 0});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final soldOut = !product.canSell;
    final stockLabel = switch (product.stockStatus) {
      'OUT' => s.t('Out', 'អស់'),
      'UNTRACKED' => s.t('Ready', 'មាន'),
      _ => '${product.availableQty} ${product.unit.isNotEmpty ? product.unit : s.t('pcs', 'ឯកតា')}',
    };
    final stockBg = switch (product.stockStatus) {
      'OUT' => NexoraColors.danger,
      'LOW' => NexoraColors.warning,
      _ => const Color(0xFF0EA5E9),
    };
    return Card(
      margin: EdgeInsets.zero,
      clipBehavior: Clip.antiAlias,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(14),
        side: BorderSide(
          color: inCart > 0 ? NexoraColors.primaryBlue : NexoraColors.borderLight,
          width: inCart > 0 ? 1.8 : 1,
        ),
      ),
      child: InkWell(
        onTap: onTap,
        onLongPress: onLongPress,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Expanded(
              child: Stack(
                fit: StackFit.expand,
                children: [
                  Opacity(
                    opacity: soldOut ? 0.45 : 1,
                    child: ProductImage(product.imageUrl, radius: 0, iconSize: 34),
                  ),
                  // Top-left Indigo Price Pill (matching POS template)
                  Positioned(
                    left: 6,
                    top: 6,
                    child: Container(
                      padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
                      decoration: BoxDecoration(
                        color: const Color(0xFF6366F1),
                        borderRadius: BorderRadius.circular(6),
                      ),
                      child: Text(
                        fmtMoney(product.price, product.currency),
                        style: const TextStyle(color: Colors.white, fontSize: 11, fontWeight: FontWeight.w800),
                      ),
                    ),
                  ),
                  // Top-right Sky-Blue Stock Pill (matching POS template)
                  Positioned(
                    right: 6,
                    top: 6,
                    child: Container(
                      padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
                      decoration: BoxDecoration(
                        color: stockBg,
                        borderRadius: BorderRadius.circular(6),
                      ),
                      child: Text(
                        stockLabel,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(color: Colors.white, fontSize: 10.5, fontWeight: FontWeight.w700),
                      ),
                    ),
                  ),
                  if (product.sellableVariants.isNotEmpty)
                    Positioned(
                      left: 6,
                      bottom: 6,
                      child: _Tag(s.t('${product.sellableVariants.length} options', '${product.sellableVariants.length} ជម្រើស'), color: NexoraColors.navy),
                    ),
                  if (inCart > 0 && onRemove == null)
                    Positioned(
                      right: 6,
                      bottom: 6,
                      child: CircleAvatar(
                        radius: 13,
                        backgroundColor: NexoraColors.primaryBlue,
                        child: Text('$inCart', style: const TextStyle(color: Colors.white, fontSize: 12, fontWeight: FontWeight.w800)),
                      ),
                    ),
                  if (inCart > 0 && onRemove != null)
                    Positioned(
                      right: 6,
                      bottom: 6,
                      child: Material(
                        color: NexoraColors.primaryBlue,
                        shape: const StadiumBorder(),
                        elevation: 2,
                        child: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            InkWell(
                              key: Key('tile-minus-${product.id}'),
                              customBorder: const CircleBorder(),
                              onTap: onRemove,
                              child: Padding(
                                padding: const EdgeInsets.all(6),
                                child: Icon(inCart == 1 ? Icons.delete_outline : Icons.remove_rounded, size: 16, color: Colors.white),
                              ),
                            ),
                            Padding(
                              padding: const EdgeInsets.only(right: 10, left: 1),
                              child: Text('$inCart', style: const TextStyle(color: Colors.white, fontSize: 13, fontWeight: FontWeight.w800)),
                            ),
                          ],
                        ),
                      ),
                    ),
                ],
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(9, 7, 9, 8),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    product.displayName(s.isKm),
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13, height: 1.2),
                  ),
                  const SizedBox(height: 3),
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          product.sku.isNotEmpty ? product.sku : fmtMoney(product.price, product.currency),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(fontSize: 11, color: NexoraColors.mutedText, fontWeight: FontWeight.w500),
                        ),
                      ),
                      if (product.hasDiscount)
                        Text(
                          fmtMoney(product.listPrice, product.currency),
                          style: const TextStyle(fontSize: 10.5, color: NexoraColors.mutedText, decoration: TextDecoration.lineThrough),
                        ),
                    ],
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _Tag extends StatelessWidget {
  final String text;
  final Color color;
  const _Tag(this.text, {required this.color});

  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
        decoration: BoxDecoration(color: color, borderRadius: BorderRadius.circular(8)),
        child: Text(text, style: const TextStyle(color: Colors.white, fontSize: 11, fontWeight: FontWeight.w700)),
      );
}

String sortLabel(AppStrings s, String sort) => switch (sort) {
      'price_asc' => s.t('Price: low to high', 'តម្លៃ៖ ទាប → ខ្ពស់'),
      'price_desc' => s.t('Price: high to low', 'តម្លៃ៖ ខ្ពស់ → ទាប'),
      'newest' => s.t('Newest first', 'ថ្មីបំផុត'),
      'stock' => s.t('Most in stock', 'ស្តុកច្រើនបំផុត'),
      _ => s.t('Name A–Z', 'ឈ្មោះ A–Z'),
    };

/// Search box, category chips, sort/filter and an endless product grid. Used by Products and by Sell.
class ProductCatalogView extends ConsumerStatefulWidget {
  final void Function(Product product) onTap;
  final void Function(Product product)? onLongPress;
  final void Function(Product product)? onAdd;
  final void Function(Product product)? onRemove;
  final int Function(String productId)? inCart;

  /// Extra space at the bottom (e.g. above the cart bar).
  final double bottomPadding;

  const ProductCatalogView({
    super.key,
    required this.onTap,
    this.onLongPress,
    this.onAdd,
    this.onRemove,
    this.inCart,
    this.bottomPadding = 16,
  });

  @override
  ConsumerState<ProductCatalogView> createState() => ProductCatalogViewState();
}

class ProductCatalogViewState extends ConsumerState<ProductCatalogView> {
  final _search = TextEditingController();
  final _scroll = ScrollController();
  Timer? _debounce;
  ProductQuery _query = defaultProductQuery;

  /// Categories from the first unfiltered page, kept while searching so the chips do not jump around.
  List<ProductCategory> _categories = const [];

  @override
  void initState() {
    super.initState();
    _scroll.addListener(_onScroll);
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _search.dispose();
    _scroll.dispose();
    super.dispose();
  }

  void _onScroll() {
    if (!_scroll.hasClients) return;
    if (_scroll.position.extentAfter < 600) ref.read(productCatalogProvider(_query).notifier).loadMore();
  }

  void _setQuery(ProductQuery q) {
    if (q == _query) return;
    setState(() => _query = q);
    if (_scroll.hasClients) _scroll.jumpTo(0);
  }

  void _onSearchChanged(String v) {
    setState(() {}); // shows/hides the clear button
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 350), () {
      if (!mounted) return;
      _setQuery((q: v.trim(), categoryId: _query.categoryId, inStock: _query.inStock, sort: _query.sort));
    });
  }

  /// Reloads the current list (after a sale, or when stock was short).
  Future<void> refresh() => ref.read(productCatalogProvider(_query).notifier).refresh();

  Future<void> _openFilters() async {
    final s = AppStrings.of(ref);
    var sort = _query.sort;
    var inStock = _query.inStock;
    final apply = await showModalBottomSheet<bool>(
      context: context,
      showDragHandle: true,
      isScrollControlled: true,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setSheet) => SafeArea(
          child: SingleChildScrollView(
            padding: const EdgeInsets.fromLTRB(20, 0, 20, 16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(s.t('Sort and filter', 'តម្រៀប និងចម្រោះ'), style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
                const SizedBox(height: 8),
                RadioGroup<String>(
                  groupValue: sort,
                  onChanged: (v) => setSheet(() => sort = v ?? sort),
                  child: Column(
                    children: [
                      for (final o in productSorts)
                        RadioListTile<String>(value: o, title: Text(sortLabel(s, o)), contentPadding: EdgeInsets.zero, dense: true),
                    ],
                  ),
                ),
                const Divider(),
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: Text(s.t('In stock only', 'តែមានស្តុក')),
                  value: inStock,
                  onChanged: (v) => setSheet(() => inStock = v),
                ),
                const SizedBox(height: 8),
                Row(
                  children: [
                    Expanded(
                      child: OutlinedButton(
                        onPressed: () => setSheet(() {
                          sort = 'name';
                          inStock = false;
                        }),
                        child: Text(s.t('Reset', 'កំណត់ឡើងវិញ')),
                      ),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(s.t('Apply', 'អនុវត្ត'))),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
      ),
    );
    if (apply == true) _setQuery((q: _query.q, categoryId: _query.categoryId, inStock: inStock, sort: sort));
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final state = ref.watch(productCatalogProvider(_query));
    if (state.categories.isNotEmpty && _query.q.isEmpty) _categories = state.categories;
    final filtersOn = _query.sort != 'name' || _query.inStock;

    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
          child: Row(
            children: [
              Expanded(
                child: TextField(
                  key: const Key('product-search'),
                  controller: _search,
                  textInputAction: TextInputAction.search,
                  onChanged: _onSearchChanged,
                  onSubmitted: (v) {
                    _debounce?.cancel();
                    _setQuery((q: v.trim(), categoryId: _query.categoryId, inStock: _query.inStock, sort: _query.sort));
                  },
                  decoration: InputDecoration(
                    hintText: s.t('Search name, SKU or barcode', 'ស្វែងរកឈ្មោះ SKU ឬបាកូដ'),
                    prefixIcon: const Icon(Icons.search),
                    suffixIcon: _search.text.isEmpty
                        ? null
                        : IconButton(
                            tooltip: s.t('Clear', 'សម្អាត'),
                            icon: const Icon(Icons.close),
                            onPressed: () {
                              _search.clear();
                              _onSearchChanged('');
                            },
                          ),
                  ),
                ),
              ),
              const SizedBox(width: 8),
              Badge(
                isLabelVisible: filtersOn,
                smallSize: 9,
                child: IconButton.outlined(
                  tooltip: s.t('Sort and filter', 'តម្រៀប និងចម្រោះ'),
                  onPressed: _openFilters,
                  icon: const Icon(Icons.tune),
                ),
              ),
            ],
          ),
        ),
        if (_categories.isNotEmpty)
          SizedBox(
            height: 48,
            child: ListView(
              scrollDirection: Axis.horizontal,
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
              children: [
                _CategoryChip(
                  label: s.t('All', 'ទាំងអស់'),
                  selected: _query.categoryId == null,
                  onTap: () => _setQuery((q: _query.q, categoryId: null, inStock: _query.inStock, sort: _query.sort)),
                ),
                for (final c in _categories)
                  _CategoryChip(
                    label: s.isKm && (c.nameKm?.isNotEmpty ?? false) ? c.nameKm! : c.name,
                    selected: _query.categoryId == c.id,
                    onTap: () => _setQuery((q: _query.q, categoryId: c.id, inStock: _query.inStock, sort: _query.sort)),
                  ),
              ],
            ),
          ),
        Expanded(child: _body(s, state)),
      ],
    );
  }

  Widget _body(AppStrings s, CatalogState state) {
    final notifier = ref.read(productCatalogProvider(_query).notifier);
    if (state.loading && state.items.isEmpty) return const Center(child: CircularProgressIndicator());
    if (state.error != null && state.items.isEmpty) {
      return ErrorState(error: state.error!, onRetry: notifier.refresh);
    }
    if (state.items.isEmpty) {
      final searching = _query.q.isNotEmpty || _query.categoryId != null || _query.inStock;
      return RefreshIndicator(
        onRefresh: notifier.refresh,
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          children: [
            const SizedBox(height: 40),
            EmptyState(
              icon: searching ? Icons.search_off : Icons.inventory_2_outlined,
              title: searching ? s.t('No products match', 'រកមិនឃើញផលិតផល') : s.t('No products yet', 'មិនទាន់មានផលិតផល'),
              message: searching
                  ? s.t('Try another word, or clear the filters.', 'សាកល្បងពាក្យផ្សេង ឬសម្អាតការចម្រោះ។')
                  : s.t('Products published on the web dashboard show here.', 'ផលិតផលដែលបានផ្សព្វផ្សាយលើ Dashboard នឹងបង្ហាញនៅទីនេះ។'),
            ),
          ],
        ),
      );
    }

    return RefreshIndicator(
      onRefresh: notifier.refresh,
      child: LayoutBuilder(
        builder: (context, box) {
          const spacing = 12.0;
          const side = 16.0;
          final width = box.maxWidth - side * 2;
          final columns = math.max(2, (width / 210).floor());
          final tileWidth = (width - spacing * (columns - 1)) / columns;
          // Height for the text under the picture grows with the phone's text size and for Khmer script.
          final scale = MediaQuery.textScalerOf(context).scale(1).clamp(1.0, 2.0);
          final textHeight = (s.isKm ? 112.0 : 100.0) * scale + (widget.onAdd != null ? 8 : 0);
          final tileHeight = tileWidth * 0.82 + textHeight;
          return CustomScrollView(
            controller: _scroll,
            physics: const AlwaysScrollableScrollPhysics(),
            slivers: [
              SliverPadding(
                padding: const EdgeInsets.fromLTRB(side, 4, side, 0),
                sliver: SliverToBoxAdapter(
                  child: Padding(
                    padding: const EdgeInsets.only(bottom: 8),
                    child: Text(
                      s.t('${state.total} products', 'ផលិតផល ${state.total}'),
                      style: const TextStyle(color: NexoraColors.mutedText, fontSize: 12.5),
                    ),
                  ),
                ),
              ),
              SliverPadding(
                padding: const EdgeInsets.symmetric(horizontal: side),
                sliver: SliverGrid(
                  gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
                    crossAxisCount: columns,
                    mainAxisSpacing: spacing,
                    crossAxisSpacing: spacing,
                    mainAxisExtent: tileHeight,
                  ),
                  delegate: SliverChildBuilderDelegate(
                    (context, i) {
                      final p = state.items[i];
                      return ProductTile(
                        key: ValueKey(p.id),
                        product: p,
                        onTap: () => widget.onTap(p),
                        onLongPress: widget.onLongPress == null ? null : () => widget.onLongPress!(p),
                        onAdd: widget.onAdd == null ? null : () => widget.onAdd!(p),
                        onRemove: widget.onRemove == null ? null : () => widget.onRemove!(p),
                        inCart: widget.inCart?.call(p.id) ?? 0,
                      );
                    },
                    childCount: state.items.length,
                  ),
                ),
              ),
              SliverToBoxAdapter(
                child: Padding(
                  padding: EdgeInsets.fromLTRB(16, 16, 16, widget.bottomPadding),
                  child: Center(
                    child: state.loadingMore
                        ? const SizedBox(width: 24, height: 24, child: CircularProgressIndicator(strokeWidth: 2.5))
                        : state.moreError != null
                            ? TextButton.icon(
                                onPressed: notifier.loadMore,
                                icon: const Icon(Icons.refresh),
                                label: Text(s.t('Could not load more. Try again', 'មិនអាចផ្ទុកបន្ថែម។ ព្យាយាមម្តងទៀត')),
                              )
                            : state.hasMore
                                ? TextButton(onPressed: notifier.loadMore, child: Text(s.t('Show more', 'បង្ហាញបន្ថែម')))
                                : const SizedBox.shrink(),
                  ),
                ),
              ),
            ],
          );
        },
      ),
    );
  }
}

class _CategoryChip extends StatelessWidget {
  final String label;
  final bool selected;
  final VoidCallback onTap;
  const _CategoryChip({required this.label, required this.selected, required this.onTap});

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.only(right: 8),
        child: ChoiceChip(
          label: Text(label, maxLines: 1, overflow: TextOverflow.ellipsis),
          selected: selected,
          onSelected: (_) => onTap(),
          visualDensity: VisualDensity.compact,
        ),
      );
}


/// Opens a product's pictures full screen: the main photo first, then the extra photos. Swipe or tap a thumbnail
/// to switch, pinch or double-tap to zoom.
Future<void> showProductImages(BuildContext context, List<String> images, {int initial = 0, String? title}) async {
  if (images.isEmpty) return;
  await Navigator.of(context, rootNavigator: true).push(
    PageRouteBuilder<void>(
      opaque: false,
      barrierColor: Colors.black,
      pageBuilder: (_, _, _) => ProductImageViewer(images: images, initial: initial.clamp(0, images.length - 1), title: title),
      transitionsBuilder: (_, anim, _, child) => FadeTransition(opacity: anim, child: child),
    ),
  );
}

class ProductImageViewer extends ConsumerStatefulWidget {
  final List<String> images;
  final int initial;
  final String? title;
  const ProductImageViewer({super.key, required this.images, this.initial = 0, this.title});

  @override
  ConsumerState<ProductImageViewer> createState() => _ProductImageViewerState();
}

class _ProductImageViewerState extends ConsumerState<ProductImageViewer> {
  late final PageController _pages = PageController(initialPage: widget.initial);
  late int _index = widget.initial;
  final _zoom = <int, TransformationController>{};

  TransformationController _zoomFor(int i) => _zoom.putIfAbsent(i, TransformationController.new);

  @override
  void dispose() {
    _pages.dispose();
    for (final z in _zoom.values) {
      z.dispose();
    }
    super.dispose();
  }

  void _go(int i) => _pages.animateToPage(i, duration: const Duration(milliseconds: 250), curve: Curves.easeOut);

  void _toggleZoom(int i, TapDownDetails? at) {
    final z = _zoomFor(i);
    if (z.value.getMaxScaleOnAxis() > 1.01) {
      z.value = Matrix4.identity();
    } else {
      final p = at?.localPosition ?? Offset.zero;
      z.value = Matrix4.identity()
        ..translateByDouble(-p.dx * 1.5, -p.dy * 1.5, 0, 1)
        ..scaleByDouble(2.5, 2.5, 1, 1);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final images = widget.images;
    TapDownDetails? lastTap;
    return Scaffold(
      backgroundColor: Colors.black,
      appBar: AppBar(
        backgroundColor: Colors.black,
        foregroundColor: Colors.white,
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (widget.title != null) Text(widget.title!, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w700)),
            Text(
              _index == 0 ? s.t('Main photo', 'រូបភាពចម្បង') : s.t('Photo ${_index + 1} of ${images.length}', 'រូបទី ${_index + 1} នៃ ${images.length}'),
              style: const TextStyle(fontSize: 12, color: Colors.white70),
            ),
          ],
        ),
        actions: [
          if (images.length > 1)
            Center(
              child: Padding(
                padding: const EdgeInsets.only(right: 16),
                child: Text('${_index + 1} / ${images.length}', style: const TextStyle(color: Colors.white70, fontWeight: FontWeight.w700)),
              ),
            ),
        ],
      ),
      body: Column(
        children: [
          Expanded(
            child: PageView.builder(
              key: const Key('image-viewer-pages'),
              controller: _pages,
              itemCount: images.length,
              onPageChanged: (i) {
                _zoom[_index]?.value = Matrix4.identity();
                setState(() => _index = i);
              },
              itemBuilder: (context, i) => GestureDetector(
                onDoubleTapDown: (d) => lastTap = d,
                onDoubleTap: () => _toggleZoom(i, lastTap),
                child: InteractiveViewer(
                  transformationController: _zoomFor(i),
                  minScale: 1,
                  maxScale: 5,
                  child: Center(child: ProductImage(images[i], radius: 0, fit: BoxFit.contain, iconSize: 72, fullSize: true)),
                ),
              ),
            ),
          ),
          if (images.length > 1)
            SafeArea(
              top: false,
              child: SizedBox(
                height: 84,
                child: ListView.separated(
                  scrollDirection: Axis.horizontal,
                  padding: const EdgeInsets.fromLTRB(12, 10, 12, 10),
                  itemCount: images.length,
                  separatorBuilder: (_, _) => const SizedBox(width: 8),
                  itemBuilder: (_, i) => GestureDetector(
                    key: Key('image-thumb-$i'),
                    onTap: () => _go(i),
                    child: AnimatedContainer(
                      duration: const Duration(milliseconds: 180),
                      padding: const EdgeInsets.all(2),
                      decoration: BoxDecoration(
                        borderRadius: BorderRadius.circular(10),
                        border: Border.all(color: i == _index ? NexoraColors.primaryBlue : Colors.white24, width: i == _index ? 2.5 : 1),
                      ),
                      child: Stack(
                        children: [
                          ProductImage(images[i], width: 58, height: 58, radius: 8, iconSize: 20),
                          if (i == 0)
                            Positioned(
                              left: 3,
                              top: 3,
                              child: Container(
                                padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 1),
                                decoration: BoxDecoration(color: NexoraColors.primaryBlue, borderRadius: BorderRadius.circular(4)),
                                child: Text(s.t('Main', 'ចម្បង'), style: const TextStyle(color: Colors.white, fontSize: 8.5, fontWeight: FontWeight.w800)),
                              ),
                            ),
                        ],
                      ),
                    ),
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }
}
