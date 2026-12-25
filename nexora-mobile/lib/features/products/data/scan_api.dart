import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image_picker/image_picker.dart';
import '../../../core/l10n/app_strings.dart';
import '../../../core/network/api_client.dart';
import '../../../core/widgets/ui.dart';
import '../../scan/label_camera.dart';
import 'products_api.dart';

/// What a scanned or typed code turned out to be (POST /mobile/stock-ops/scan).
class ScanLookup {
  /// FOUND | NOT_FOUND | AMBIGUOUS | PAYMENT_QR
  final String status;
  final Product? product;
  final ProductVariant? variant;
  final String code;
  final String? format;
  final String? message;
  final String? suggestedSku;
  final List<Product> candidates;
  const ScanLookup({
    required this.status,
    this.product,
    this.variant,
    required this.code,
    this.format,
    this.message,
    this.suggestedSku,
    this.candidates = const [],
  });

  bool get found => status == 'FOUND' && product != null;

  /// The product's own name plus the size/flavour the code names.
  String label(bool km) => product == null ? code : '${product!.displayName(km)}${variant == null ? '' : ' (${variant!.label})'}';
}

/// Scan contexts: POS | RECEIVE | COUNT | CATALOG (only used for the scan log).
Future<ScanLookup> lookupCode(WidgetRef ref, String code, {String? format, String context = 'CATALOG'}) async {
  final res = await ref.read(apiClientProvider).postJson(
    '/mobile/stock-ops/scan',
    data: {'code': code, 'format': format, 'context': context},
  );
  final p = res.objOrNull('product');
  final product = p == null ? null : Product.fromJson(p);
  final vSku = res.strOrNull('variantSku');
  ProductVariant? variant;
  if (product != null && vSku != null) {
    for (final v in product.variants) {
      if (v.sku == vSku || v.barcode == vSku) variant = v;
    }
  }
  return ScanLookup(
    status: res.str('status', 'NOT_FOUND'),
    product: product,
    variant: variant,
    code: res.str('normalizedCode', code),
    format: res.strOrNull('detectedFormat') ?? format,
    message: res.strOrNull('message'),
    suggestedSku: res.strOrNull('suggestedSku'),
    candidates: res.list('candidates').map(Product.fromJson).toList(),
  );
}

class PhotoMatch {
  final Product product;
  final int score;
  final String reason;
  const PhotoMatch(this.product, this.score, this.reason);
}

/// What the AI read from a product photo (POST /mobile/stock-ops/photo).
class PhotoScan {
  final Uint8List bytes;
  final String filename;
  final String engine;
  final bool visionUsed;
  final Map<String, dynamic> fields;
  final List<String> warnings;
  final List<PhotoMatch> matches;
  final String rawText;
  const PhotoScan({
    required this.bytes,
    required this.filename,
    required this.engine,
    required this.visionUsed,
    required this.fields,
    required this.warnings,
    required this.matches,
    required this.rawText,
  });

  String? field(String k) => fields.strOrNull(k);
}

/// Camera or photos → AI read. [purpose] FIND matches the catalog; LABEL only reads the label. Null if cancelled.
Future<PhotoScan?> takeProductPhoto(BuildContext context, WidgetRef ref, {String purpose = 'FIND', ImageSource? source}) async {
  final s = AppStrings.of(ref);
  final src = source ??
      await showModalBottomSheet<ImageSource>(
        context: context,
        showDragHandle: true,
        builder: (ctx) => SafeArea(
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            ListTile(
              leading: const Icon(Icons.photo_camera_outlined),
              title: Text(s.t('Scan with camera', 'ស្កេនដោយកាមេរ៉ា')),
              subtitle: Text(s.t('Live frame: reads the label text and the barcode', 'ស៊ុមផ្ទាល់៖ អានអក្សរលើស្លាក និងបាកូដ')),
              onTap: () => Navigator.pop(ctx, ImageSource.camera),
            ),
            ListTile(
              leading: const Icon(Icons.photo_library_outlined),
              title: Text(s.t('Choose from photos', 'ជ្រើសពីរូបភាព')),
              onTap: () => Navigator.pop(ctx, ImageSource.gallery),
            ),
            const SizedBox(height: 8),
          ]),
        ),
      );
  if (src == null || !context.mounted) return null;

  // Camera: the live label scanner (framed, cropped, cleaned up, barcode read from the same shot).
  // Photos: the chosen picture, cleaned up the same way.
  LabelShot? shot;
  if (src == ImageSource.camera) {
    shot = await scanLabel(context, title: purpose == 'FIND' ? s.t('Scan the product', 'ស្កេនផលិតផល') : s.t('Scan the label', 'ស្កេនស្លាក'));
  } else {
    final XFile? file;
    try {
      file = await ImagePicker().pickImage(source: src, maxWidth: 2400, maxHeight: 2400, imageQuality: 90);
    } catch (_) {
      if (context.mounted) showSnack(context, s.t('Could not open your photos.', 'មិនអាចបើករូបភាពបានទេ។'), error: true);
      return null;
    }
    if (file == null) return null;
    shot = await prepareChosenPhoto(await file.readAsBytes(), path: file.path);
  }
  if (shot == null || !context.mounted) return null;
  final ready = shot;

  // Reading takes a few seconds (OCR in Khmer + English, and the vision model when there is one).
  final res = await showDialog<Object>(
    context: context,
    barrierDismissible: false,
    builder: (ctx) => _Reading(
      run: () => ref.read(apiClientProvider).uploadFile(
            '/mobile/stock-ops/photo',
            ready.ocrJpeg,
            filename: 'label.jpg',
            contentType: 'image/jpeg',
            fields: {'purpose': purpose, 'barcode': ?ready.barcode},
          ),
    ),
  );
  if (res is! Map<String, dynamic>) {
    if (res != null && context.mounted) showSnack(context, res.toString(), error: true);
    return null;
  }
  return PhotoScan(
    bytes: ready.pictureJpeg,
    filename: 'product.jpg',
    engine: res.str('engine'),
    visionUsed: res.flag('visionUsed'),
    fields: res.obj('fields'),
    warnings: (res['warnings'] is List ? res['warnings'] as List : const []).map((w) => w.toString()).toList(),
    matches: res
        .list('matches')
        .where((m) => m['product'] is Map)
        .map((m) => PhotoMatch(Product.fromJson(m.obj('product')), m.integer('score'), m.str('reason')))
        .toList(),
    rawText: res.str('rawText'),
  );
}

class _Reading extends ConsumerStatefulWidget {
  final Future<Map<String, dynamic>> Function() run;
  const _Reading({required this.run});

  @override
  ConsumerState<_Reading> createState() => _ReadingState();
}

class _ReadingState extends ConsumerState<_Reading> {
  @override
  void initState() {
    super.initState();
    widget.run().then((r) {
      if (mounted) Navigator.pop(context, r);
    }, onError: (Object e) {
      if (mounted) Navigator.pop(context, e is ApiException ? e.message : e.toString());
    });
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    return AlertDialog(
      content: Row(
        children: [
          const SizedBox(width: 28, height: 28, child: CircularProgressIndicator(strokeWidth: 3)),
          const SizedBox(width: 18),
          Expanded(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(s.t('AI is reading the photo…', 'AI កំពុងអានរូបភាព…'), style: const TextStyle(fontWeight: FontWeight.w700)),
                const SizedBox(height: 4),
                Text(s.t('Khmer and English text, barcode, expiry', 'អក្សរខ្មែរ និងអង់គ្លេស បាកូដ ថ្ងៃផុតកំណត់'),
                    style: const TextStyle(fontSize: 12)),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// Search the catalog by name, SKU or barcode and pick one product (null if closed).
Future<Product?> pickProduct(BuildContext context, {String? title}) {
  return showModalBottomSheet<Product>(
    context: context,
    isScrollControlled: true,
    showDragHandle: true,
    useSafeArea: true,
    builder: (_) => _ProductPicker(title: title),
  );
}

class _ProductPicker extends ConsumerStatefulWidget {
  final String? title;
  const _ProductPicker({this.title});

  @override
  ConsumerState<_ProductPicker> createState() => _ProductPickerState();
}

class _ProductPickerState extends ConsumerState<_ProductPicker> {
  String _q = '';

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final query = (q: _q, categoryId: null, inStock: false, sort: 'name') as ProductQuery;
    final catalog = ref.watch(productCatalogProvider(query));
    return SizedBox(
      height: MediaQuery.sizeOf(context).height * 0.8,
      child: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(widget.title ?? s.t('Choose a product', 'ជ្រើសផលិតផល'), style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w800)),
                const SizedBox(height: 10),
                TextField(
                  key: const Key('product-picker-search'),
                  autofocus: true,
                  decoration: InputDecoration(
                    prefixIcon: const Icon(Icons.search),
                    hintText: s.t('Search name, SKU or barcode', 'ស្វែងរកឈ្មោះ SKU ឬបាកូដ'),
                    border: const OutlineInputBorder(),
                    isDense: true,
                  ),
                  onChanged: (v) => setState(() => _q = v.trim()),
                ),
              ],
            ),
          ),
          Expanded(
            child: catalog.loading
                ? const Center(child: CircularProgressIndicator())
                : catalog.error != null
                    ? Center(child: Text(catalog.error.toString()))
                    : catalog.items.isEmpty
                        ? Center(child: Text(s.t('No products found', 'រកមិនឃើញផលិតផល')))
                        : ListView.separated(
                            itemCount: catalog.items.length,
                            separatorBuilder: (_, _) => const Divider(height: 1),
                            itemBuilder: (_, i) {
                              final p = catalog.items[i];
                              return ListTile(
                                title: Text(p.displayName(s.isKm), style: const TextStyle(fontWeight: FontWeight.w700)),
                                subtitle: Text('${p.sku}${p.barcode == null ? '' : ' · ${p.barcode}'} · ${s.t('stock', 'ស្តុក')} ${p.stockQty}'),
                                trailing: Text(fmtMoney(p.price, p.currency), style: const TextStyle(fontWeight: FontWeight.w800)),
                                onTap: () => Navigator.pop(context, p),
                              );
                            },
                          ),
          ),
        ],
      ),
    );
  }
}
