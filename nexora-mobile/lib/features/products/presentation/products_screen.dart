import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../../core/l10n/app_strings.dart';
import '../../../core/theme/app_theme.dart';
import '../../../core/widgets/ui.dart';
import '../../auth/presentation/auth_provider.dart';
import '../../labels/label_print.dart';
import '../../scan/code_scanner.dart';
import '../data/products_api.dart';
import '../data/scan_api.dart';
import 'product_widgets.dart';
import 'scan_flows.dart';

/// Browse the catalog: pictures, prices and stock, with search and categories. Find a product by scanning its
/// barcode or by an AI photo of the package, and add new ones (barcode + AI label reading).
class ProductsScreen extends ConsumerStatefulWidget {
  const ProductsScreen({super.key});

  @override
  ConsumerState<ProductsScreen> createState() => _ProductsScreenState();
}

class _ProductsScreenState extends ConsumerState<ProductsScreen> {
  final _catalogKey = GlobalKey<ProductCatalogViewState>();

  AppStrings get s => AppStrings.of(ref);

  Future<void> _open(Product? p) async {
    if (p == null || !mounted) return;
    _catalogKey.currentState?.refresh();
    context.push('/products/${p.id}');
  }

  Future<void> _findCode(String code, {String? format}) async {
    try {
      final r = await lookupCode(ref, code, format: format, context: 'CATALOG');
      if (!mounted) return;
      await _open(await resolveLookup(context, ref, r));
    } catch (e) {
      if (mounted) showSnack(context, e.toString(), error: true);
    }
  }

  Future<void> _scan() async {
    final c = await scanCode(context, title: s.t('Find by barcode', 'រកតាមបាកូដ'));
    if (c != null) await _findCode(c.value, format: c.format);
  }

  @override
  Widget build(BuildContext context) {
    final canAdd = ref.watch(authProvider.select((a) => a.bootstrap?.permissions.canEditStock ?? false));
    final canSell = ref.watch(authProvider.select((a) => a.bootstrap?.permissions.canWrite('sales_commerce') ?? false));
    return Scaffold(
      floatingActionButton: canAdd
          ? FloatingActionButton.extended(
              key: const Key('products-add'),
              onPressed: () async => _open(await registerProduct(context)),
              icon: const Icon(Icons.add),
              label: Text(s.t('Add product', 'បន្ថែមផលិតផល')),
            )
          : null,
      appBar: AppBar(
        title: Text(s.t('Products', 'ផលិតផល')),
        actions: [
          IconButton(
            key: const Key('products-scan'),
            tooltip: s.t('Find by barcode', 'រកតាមបាកូដ'),
            onPressed: _scan,
            icon: const Icon(Icons.qr_code_scanner),
          ),
          IconButton(
            key: const Key('products-photo'),
            tooltip: s.t('Find by photo (AI)', 'រកតាមរូបថត (AI)'),
            onPressed: () async => _open(await findByPhoto(context, ref)),
            icon: const Icon(Icons.center_focus_strong_outlined, color: NexoraColors.accentPurple),
          ),
          IconButton(
            tooltip: s.t('Stock Table', 'តារាងស្តុក'),
            onPressed: () => context.push('/stock'),
            icon: const Icon(Icons.table_chart_outlined),
          ),
          if (canSell)
            TextButton.icon(
              onPressed: () => context.push('/sell'),
              icon: const Icon(Icons.point_of_sale),
              label: Text(s.t('Sell', 'លក់')),
            ),
        ],
      ),
      body: HardwareScanListener(
        onCode: _findCode,
        child: ProductCatalogView(
          key: _catalogKey,
          onTap: (p) => context.push('/products/${p.id}'),
          // Long-press a product to print its price label.
          onLongPress: (p) => printProductLabels(context, ref, productIds: [p.id], title: p.name),
        ),
      ),
    );
  }
}

/// One product: photo gallery, price, stock, codes, options and description.
class ProductDetailScreen extends ConsumerWidget {
  final String id;
  const ProductDetailScreen({super.key, required this.id});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final async = ref.watch(productDetailProvider(id));
    return Scaffold(
      appBar: AppBar(
        title: Text(s.t('Product', 'ផលិតផល')),
        actions: [
          IconButton(
            key: const Key('product-print-label'),
            tooltip: s.t('Print price label', 'បោះពុម្ពស្លាកតម្លៃ'),
            onPressed: () => printProductLabels(context, ref, productIds: [id]),
            icon: const Icon(Icons.sell_outlined),
          ),
        ],
      ),
      body: AsyncView<Product>(
        value: async,
        onRetry: () => ref.invalidate(productDetailProvider(id)),
        builder: (p) => RefreshIndicator(
          onRefresh: () async {
            final _ = await ref.refresh(productDetailProvider(id).future);
          },
          child: ListView(
            padding: EdgeInsets.zero,
            children: [
              _Gallery(images: p.images),
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    if (p.category != null)
                      Padding(
                        padding: const EdgeInsets.only(bottom: 6),
                        child: Text(
                          s.isKm && (p.category!.nameKm?.isNotEmpty ?? false) ? p.category!.nameKm! : p.category!.name,
                          style: const TextStyle(color: NexoraColors.primaryBlue, fontWeight: FontWeight.w700, fontSize: 12.5),
                        ),
                      ),
                    Text(p.name, style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w800, height: 1.25)),
                    if (p.nameKm != null && p.nameKm != p.name)
                      Padding(
                        padding: const EdgeInsets.only(top: 2),
                        child: Text(p.nameKm!, style: const TextStyle(fontSize: 16, color: NexoraColors.mutedText)),
                      ),
                    const SizedBox(height: 12),
                    Row(
                      children: [
                        Expanded(child: PriceText(p, fontSize: 24)),
                        const SizedBox(width: 8),
                        StockBadge(p, compact: false),
                      ],
                    ),
                    if (p.hasDiscount)
                      Padding(
                        padding: const EdgeInsets.only(top: 4),
                        child: Text(
                          s.t('Save ${fmtMoney(p.listPrice - p.price, p.currency)} per ${p.unit}', 'សន្សំ ${fmtMoney(p.listPrice - p.price, p.currency)} ក្នុងមួយ ${p.unit}'),
                          style: const TextStyle(color: NexoraColors.danger, fontWeight: FontWeight.w600, fontSize: 12.5),
                        ),
                      ),
                    if (p.variants.isNotEmpty) ...[
                      SectionTitle(s.t('Options', 'ជម្រើស')),
                      Card(
                        margin: EdgeInsets.zero,
                        child: Column(
                          children: [
                            for (final v in p.variants)
                              ListTile(
                                dense: true,
                                title: Text(v.label, style: const TextStyle(fontWeight: FontWeight.w600)),
                                subtitle: v.code == null ? null : Text(v.code!),
                                trailing: Text(
                                  fmtMoney(v.price, p.currency),
                                  style: const TextStyle(fontWeight: FontWeight.w800, color: NexoraColors.primaryBlue),
                                ),
                              ),
                          ],
                        ),
                      ),
                    ],
                    SectionTitle(s.t('Details', 'ព័ត៌មានលម្អិត')),
                    Card(
                      margin: EdgeInsets.zero,
                      child: Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
                        child: Column(
                          children: [
                            _CopyRow(label: 'SKU', value: p.sku),
                            if (p.barcode != null) _CopyRow(label: s.t('Barcode', 'បាកូដ'), value: p.barcode!),
                            InfoRow(s.t('Unit', 'ឯកតា'), p.unit),
                            if (p.trackInventory) ...[
                              InfoRow(s.t('On hand', 'មាននៅស្តុក'), '${p.stockQty}'),
                              InfoRow(s.t('Available to sell', 'អាចលក់បាន'), '${p.availableQty}', bold: true),
                            ] else
                              InfoRow(s.t('Stock', 'ស្តុក'), s.t('Not counted', 'មិនរាប់ស្តុក')),
                          ],
                        ),
                      ),
                    ),
                    if (p.trackInventory && ref.watch(authProvider.select((a) => a.bootstrap?.permissions.canEditStock ?? false))) ...[
                      SectionTitle(s.t('Stock', 'ស្តុក')),
                      Row(
                        children: [
                          Expanded(
                            child: OutlinedButton.icon(
                              key: const Key('product-stock-in'),
                              style: OutlinedButton.styleFrom(minimumSize: const Size(0, 46)),
                              onPressed: () => context.push('/stock/receive?productId=${p.id}'),
                              icon: const Icon(Icons.add_box_outlined, color: NexoraColors.success),
                              label: Text(s.t('Stock in', 'បញ្ចូលស្តុក')),
                            ),
                          ),
                          const SizedBox(width: 10),
                          Expanded(
                            child: OutlinedButton.icon(
                              key: const Key('product-stock-out'),
                              style: OutlinedButton.styleFrom(minimumSize: const Size(0, 46)),
                              onPressed: () => context.push('/stock/remove?productId=${p.id}'),
                              icon: const Icon(Icons.indeterminate_check_box_outlined, color: NexoraColors.danger),
                              label: Text(s.t('Remove', 'ដកស្តុក')),
                            ),
                          ),
                        ],
                      ),
                    ],
                    if (p.description != null) ...[
                      SectionTitle(s.t('Description', 'ការពិពណ៌នា')),
                      Text(p.description!, style: const TextStyle(height: 1.5)),
                    ],
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _Gallery extends StatefulWidget {
  final List<String> images;
  const _Gallery({required this.images});

  @override
  State<_Gallery> createState() => _GalleryState();
}

class _GalleryState extends State<_Gallery> {
  int _page = 0;

  @override
  Widget build(BuildContext context) {
    final images = widget.images;
    return AspectRatio(
      aspectRatio: 1.2,
      child: images.isEmpty
          ? const ProductImage(null, radius: 0, iconSize: 64)
          : Stack(
              children: [
                PageView.builder(
                  itemCount: images.length,
                  onPageChanged: (i) => setState(() => _page = i),
                  itemBuilder: (context, i) => GestureDetector(
                    key: Key('gallery-image-$i'),
                    onTap: () => showProductImages(context, images, initial: i),
                    child: ProductImage(images[i], radius: 0, fit: BoxFit.contain, iconSize: 64),
                  ),
                ),
                const Positioned(
                  right: 10,
                  top: 10,
                  child: IgnorePointer(
                    child: CircleAvatar(radius: 15, backgroundColor: Colors.black38, child: Icon(Icons.zoom_out_map, size: 16, color: Colors.white)),
                  ),
                ),
                if (images.length > 1)
                  Positioned(
                    bottom: 10,
                    left: 0,
                    right: 0,
                    child: Row(
                      mainAxisAlignment: MainAxisAlignment.center,
                      children: [
                        for (var i = 0; i < images.length; i++)
                          AnimatedContainer(
                            duration: const Duration(milliseconds: 200),
                            margin: const EdgeInsets.symmetric(horizontal: 3),
                            width: i == _page ? 18 : 7,
                            height: 7,
                            decoration: BoxDecoration(
                              color: i == _page ? NexoraColors.primaryBlue : Colors.black26,
                              borderRadius: BorderRadius.circular(4),
                            ),
                          ),
                      ],
                    ),
                  ),
              ],
            ),
    );
  }
}

class _CopyRow extends ConsumerWidget {
  final String label;
  final String value;
  const _CopyRow({required this.label, required this.value});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    return InkWell(
      onTap: () async {
        await Clipboard.setData(ClipboardData(text: value));
        if (context.mounted) showSnack(context, s.t('Copied $label', 'បានចម្លង $label'));
      },
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 6),
        child: Row(
          children: [
            Text(label, style: const TextStyle(color: NexoraColors.mutedText)),
            const SizedBox(width: 12),
            Expanded(
              child: Text(value, textAlign: TextAlign.end, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w600)),
            ),
            const SizedBox(width: 6),
            const Icon(Icons.copy, size: 14, color: NexoraColors.mutedText),
          ],
        ),
      ),
    );
  }
}
