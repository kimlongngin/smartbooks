import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../core/l10n/app_strings.dart';
import '../../../core/network/api_client.dart';
import '../../../core/theme/app_theme.dart';
import '../../../core/widgets/ui.dart';
import '../../auth/presentation/auth_provider.dart';
import '../../scan/code_scanner.dart';
import '../data/products_api.dart';
import '../data/scan_api.dart';
import 'product_widgets.dart';

/// The steps after a scan or an AI photo: choose between look-alikes, register an unknown code, or find a product
/// from its picture. Shared by Sell, Products, Receive, Remove and Count.

/// Adding products and changing stock is the Products & stock permission (stock keeper / manager), not selling.
bool canEditCatalog(WidgetRef ref) => ref.read(authProvider).bootstrap?.permissions.canEditStock ?? false;

/// One product for a lookup: itself, one of several sharing the code, or a new one registered now. Null = none.
Future<Product?> resolveLookup(BuildContext context, WidgetRef ref, ScanLookup r) async {
  final s = AppStrings.of(ref);
  switch (r.status) {
    case 'FOUND':
      return r.product;
    case 'AMBIGUOUS':
      return showModalBottomSheet<Product>(
        context: context,
        showDragHandle: true,
        builder: (ctx) => SafeArea(
          child: ListView(
            shrinkWrap: true,
            children: [
              ListTile(
                title: Text(s.t('This code is on more than one product', 'កូដនេះមាននៅលើផលិតផលច្រើន'), style: const TextStyle(fontWeight: FontWeight.w800)),
                subtitle: Text(s.t('Choose the right one. Fix the duplicate code in Products later.', 'ជ្រើសរើសមួយដែលត្រឹមត្រូវ។ កែកូដស្ទួននៅក្នុងផលិតផលពេលក្រោយ។')),
              ),
              for (final p in r.candidates)
                ListTile(
                  leading: ProductImage(p.imageUrl, width: 44, height: 44, radius: 8, iconSize: 20),
                  title: Text(p.displayName(s.isKm)),
                  subtitle: Text(p.sku),
                  trailing: Text(fmtMoney(p.price, p.currency)),
                  onTap: () => Navigator.pop(ctx, p),
                ),
            ],
          ),
        ),
      );
    case 'PAYMENT_QR':
      showSnack(context, s.t('That is a payment QR (KHQR), not a product code.', 'នោះជា QR បង់ប្រាក់ (KHQR) មិនមែនកូដផលិតផលទេ។'), error: true);
      return null;
    default:
      if (!canEditCatalog(ref)) {
        showSnack(context, s.t('Code ${r.code} is not in your products. Ask a manager to add it.', 'កូដ ${r.code} មិនមានក្នុងផលិតផលទេ។ សូមឲ្យអ្នកគ្រប់គ្រងបន្ថែម។'), error: true);
        return null;
      }
      final add = await confirmDialog(
        context,
        title: s.t('New code: ${r.code}', 'កូដថ្មី៖ ${r.code}'),
        message: s.t('This barcode is not in your products yet. Add it now? You can read the label with AI to fill the name.',
            'បាកូដនេះមិនទាន់មានក្នុងផលិតផលទេ។ បន្ថែមឥឡូវ? អ្នកអាចឲ្យ AI អានស្លាកដើម្បីបំពេញឈ្មោះ។'),
        confirmLabel: s.t('Add product', 'បន្ថែមផលិតផល'),
        cancelLabel: s.t('Skip', 'រំលង'),
      );
      if (!add || !context.mounted) return null;
      return registerProduct(context, barcode: r.code, barcodeFormat: r.format);
  }
}

/// Opens the new-product form. Returns the product once saved.
Future<Product?> registerProduct(BuildContext context, {String? barcode, String? barcodeFormat, PhotoScan? photo, String? name}) {
  return Navigator.of(context, rootNavigator: true).push<Product>(
    MaterialPageRoute(
      fullscreenDialog: true,
      builder: (_) => QuickRegisterScreen(barcode: barcode, barcodeFormat: barcodeFormat, photo: photo, name: name),
    ),
  );
}

/// Find a product from a photo: the AI reads the label and lists likely products. If none fits, the photo can
/// start a new product. Null if nothing was chosen.
Future<Product?> findByPhoto(BuildContext context, WidgetRef ref, {String? chooseLabel}) async {
  final scan = await takeProductPhoto(context, ref, purpose: 'FIND');
  if (scan == null || !context.mounted) return null;
  final picked = await showModalBottomSheet<Object>(
    context: context,
    isScrollControlled: true,
    showDragHandle: true,
    useSafeArea: true,
    builder: (_) => _PhotoMatches(scan: scan, chooseLabel: chooseLabel, canAdd: canEditCatalog(ref)),
  );
  if (picked is Product) return picked;
  if (picked == 'NEW' && context.mounted) {
    return registerProduct(context, barcode: scan.field('barcode'), photo: scan);
  }
  return null;
}

class _PhotoMatches extends ConsumerWidget {
  final PhotoScan scan;
  final String? chooseLabel;
  final bool canAdd;
  const _PhotoMatches({required this.scan, this.chooseLabel, required this.canAdd});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final f = scan.fields;
    final read = [f.strOrNull('name'), f.strOrNull('nameKm'), f.strOrNull('size')].whereType<String>().join(' · ');
    return DraggableScrollableSheet(
      expand: false,
      initialChildSize: 0.75,
      maxChildSize: 0.95,
      builder: (_, controller) => ListView(
        controller: controller,
        padding: const EdgeInsets.fromLTRB(16, 0, 16, 24),
        children: [
          Row(
            children: [
              ClipRRect(borderRadius: BorderRadius.circular(10), child: Image.memory(scan.bytes, width: 72, height: 72, fit: BoxFit.cover)),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(s.t('AI read', 'AI បានអាន'), style: const TextStyle(fontSize: 12, color: NexoraColors.mutedText)),
                    Text(read.isEmpty ? s.t('No clear text on the photo', 'រកមិនឃើញអក្សរច្បាស់') : read,
                        maxLines: 3, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w800)),
                    if (f.strOrNull('barcode') != null) Text('${s.t('Barcode', 'បាកូដ')} ${f.str('barcode')}', style: const TextStyle(fontSize: 12)),
                    Text(scan.engine, style: const TextStyle(fontSize: 11, color: NexoraColors.mutedText)),
                  ],
                ),
              ),
            ],
          ),
          SectionTitle(scan.matches.isEmpty
              ? s.t('No matching product', 'រកមិនឃើញផលិតផលដូច')
              : s.t('Is it one of these?', 'តើជាមួយក្នុងចំណោមទាំងនេះ?')),
          for (final m in scan.matches)
            Card(
              margin: const EdgeInsets.only(bottom: 8),
              child: ListTile(
                key: Key('photo-match-${m.product.id}'),
                leading: ProductImage(m.product.imageUrl, width: 48, height: 48, radius: 8, iconSize: 22),
                title: Text(m.product.displayName(s.isKm), style: const TextStyle(fontWeight: FontWeight.w700)),
                subtitle: Text('${m.product.sku} · ${s.t('stock', 'ស្តុក')} ${m.product.stockQty}${m.reason.isEmpty ? '' : ' · ${m.reason}'}'),
                trailing: Column(
                  mainAxisAlignment: MainAxisAlignment.center,
                  crossAxisAlignment: CrossAxisAlignment.end,
                  children: [
                    Text(fmtMoney(m.product.price, m.product.currency), style: const TextStyle(fontWeight: FontWeight.w800)),
                    StatusPill('${m.score}%', color: m.score >= 70 ? NexoraColors.success : (m.score >= 45 ? NexoraColors.warning : NexoraColors.mutedText)),
                  ],
                ),
                onTap: () => Navigator.pop(context, m.product),
              ),
            ),
          if (canAdd) ...[
            const SizedBox(height: 8),
            OutlinedButton.icon(
              key: const Key('photo-add-new'),
              style: OutlinedButton.styleFrom(minimumSize: const Size(0, 48)),
              onPressed: () => Navigator.pop(context, 'NEW'),
              icon: const Icon(Icons.add_box_outlined),
              label: Text(s.t('Not here: add as a new product', 'មិនមាន៖ បន្ថែមជាផលិតផលថ្មី')),
            ),
          ],
          for (final w in scan.warnings)
            Padding(
              padding: const EdgeInsets.only(top: 10),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Icon(Icons.info_outline, size: 16, color: NexoraColors.mutedText),
                  const SizedBox(width: 6),
                  Expanded(child: Text(w, style: const TextStyle(fontSize: 12, color: NexoraColors.mutedText))),
                ],
              ),
            ),
        ],
      ),
    );
  }
}

// ───────────────────────── New product (quick register) ─────────────────────────

const _units = ['pcs', 'bottle', 'can', 'pack', 'box', 'bag', 'kg', 'g', 'liter', 'set'];

final _categoriesProvider = FutureProvider.autoDispose<List<Map<String, dynamic>>>((ref) async {
  final res = await scopedApi(ref).getJson('/commerce/categories');
  return res.list('items');
});

/// Add a product from the phone: scan its barcode, let AI read the label (name in English and Khmer, size, unit),
/// keep the photo as the product picture, set the price and, for stock approvers, the opening stock.
class QuickRegisterScreen extends ConsumerStatefulWidget {
  final String? barcode;
  final String? barcodeFormat;
  final PhotoScan? photo;

  /// Typed in a search that found nothing: starts the name box.
  final String? name;
  const QuickRegisterScreen({super.key, this.barcode, this.barcodeFormat, this.photo, this.name});

  @override
  ConsumerState<QuickRegisterScreen> createState() => _QuickRegisterScreenState();
}

class _QuickRegisterScreenState extends ConsumerState<QuickRegisterScreen> {
  final _form = GlobalKey<FormState>();
  final _barcode = TextEditingController();
  final _name = TextEditingController();
  final _nameKm = TextEditingController();
  final _price = TextEditingController();
  final _cost = TextEditingController();
  final _stock = TextEditingController(text: '0');
  final _supplier = TextEditingController();
  String? _barcodeFormat;
  String _unit = 'pcs';
  String _currency = 'USD';
  String? _categoryId;
  Uint8List? _photo;
  String _photoName = 'product.jpg';
  String? _aiNote;
  bool _saving = false;

  AppStrings get s => AppStrings.of(ref);
  bool get _canApproveStock => ref.read(authProvider).bootstrap?.permissions.canApproveStock ?? false;

  @override
  void initState() {
    super.initState();
    _barcode.text = widget.barcode ?? '';
    _barcodeFormat = widget.barcodeFormat;
    if (widget.name != null && widget.name!.trim().isNotEmpty) _name.text = widget.name!.trim();
    if (widget.photo != null) _applyPhoto(widget.photo!);
  }

  @override
  void dispose() {
    for (final c in [_barcode, _name, _nameKm, _price, _cost, _stock, _supplier]) {
      c.dispose();
    }
    super.dispose();
  }

  void _applyPhoto(PhotoScan p) {
    // The first side scanned (usually the front) stays the product picture.
    if (_photo == null) {
      _photo = p.bytes;
      _photoName = p.filename;
    }
    final name = p.field('name');
    final km = p.field('nameKm');
    if (name != null && _name.text.trim().isEmpty) _name.text = name;
    if (km != null && _nameKm.text.trim().isEmpty) _nameKm.text = km;
    // A label in one language only: the same name goes in both boxes (change either one if you like).
    if (_nameKm.text.trim().isEmpty && _name.text.trim().isNotEmpty) _nameKm.text = _name.text.trim();
    if (_name.text.trim().isEmpty && _nameKm.text.trim().isNotEmpty) _name.text = _nameKm.text.trim();
    final code = p.field('barcode');
    if (code != null && _barcode.text.trim().isEmpty) _barcode.text = code;
    final unit = p.field('unit');
    if (unit != null && _units.contains(unit)) _unit = unit;
    final filled = [name, km, code].whereType<String>().length;
    _aiNote = filled == 0
        ? s.t('AI could not read a name. Type it in.', 'AI មិនអាចអានឈ្មោះបានទេ។ សូមវាយបញ្ចូល។')
        : s.t('Filled from the label by ${p.engine}. Check before saving; scan another side to fill what is missing. Prices are never read from photos.',
            'បំពេញពីស្លាកដោយ ${p.engine}។ សូមពិនិត្យមុនរក្សាទុក ស្កេនម្ខាងទៀតដើម្បីបំពេញអ្វីដែលខ្វះ។ តម្លៃមិនដែលយកពីរូបភាពទេ។');
  }

  Future<void> _readLabel() async {
    final p = await takeProductPhoto(context, ref, purpose: 'LABEL');
    if (p != null && mounted) setState(() => _applyPhoto(p));
  }

  Future<void> _scanBarcode() async {
    final c = await scanCode(context, title: s.t('Scan the barcode', 'ស្កេនបាកូដ'));
    if (c != null && mounted) {
      setState(() {
        _barcode.text = c.value;
        _barcodeFormat = c.format;
      });
    }
  }

  double? _num(TextEditingController c) => double.tryParse(c.text.trim().replaceAll(',', ''));

  Future<void> _save() async {
    if (!(_form.currentState?.validate() ?? false) || _saving) return;
    setState(() => _saving = true);
    final api = ref.read(apiClientProvider);
    // One name is enough: it is stored as both the English and the Khmer name.
    final en = _name.text.trim().isNotEmpty ? _name.text.trim() : _nameKm.text.trim();
    final km = _nameKm.text.trim().isNotEmpty ? _nameKm.text.trim() : en;
    try {
      String? imageUrl;
      if (_photo != null) {
        final up = await api.uploadFile('/commerce/media/upload', _photo!, filename: _photoName, fields: {'layout': 'product'});
        imageUrl = up.strOrNull('url');
      }
      final res = await api.postJson('/commerce/products/quick-register', data: {
        'barcode': _barcode.text.trim().isEmpty ? null : _barcode.text.trim(),
        'barcodeFormat': _barcodeFormat,
        'name': en,
        'nameKm': km,
        'categoryId': _categoryId,
        'sellingPrice': _num(_price) ?? 0,
        'purchaseCost': _num(_cost),
        'unit': _unit,
        'imageUrl': imageUrl,
        'supplierName': _supplier.text.trim().isEmpty ? null : _supplier.text.trim(),
        'currency': _currency,
        // Opening stock is a stock manager's call; others add the product and receive stock afterwards.
        'initialStock': _canApproveStock ? (int.tryParse(_stock.text.trim()) ?? 0) : 0,
      });
      final id = res.obj('product').str('id');
      final card = await api.getJson('/mobile/products/$id').then((r) => Product.fromJson(r.obj('product'))).catchError((_) {
        return Product.fromJson({...res.obj('product'), 'price': _num(_price) ?? 0});
      });
      if (!mounted) return;
      showSnack(context, s.t('Added ${card.name}', 'បានបន្ថែម ${card.name}'));
      Navigator.pop(context, card);
    } on ApiException catch (e) {
      if (mounted) showSnack(context, e.message, error: true);
    } catch (e) {
      if (mounted) showSnack(context, e.toString(), error: true);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final cats = ref.watch(_categoriesProvider).valueOrNull ?? const [];
    return Scaffold(
      appBar: AppBar(title: Text(s.t('New product', 'ផលិតផលថ្មី'))),
      body: Form(
        key: _form,
        child: ListView(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 32),
          children: [
            Card(
              margin: EdgeInsets.zero,
              child: Padding(
                padding: const EdgeInsets.all(12),
                child: Row(
                  children: [
                    GestureDetector(
                      onTap: _readLabel,
                      child: ClipRRect(
                        borderRadius: BorderRadius.circular(12),
                        child: _photo == null
                            ? Container(
                                width: 84,
                                height: 84,
                                color: NexoraColors.primaryBlue.withValues(alpha: 0.08),
                                child: const Icon(Icons.add_a_photo_outlined, color: NexoraColors.primaryBlue),
                              )
                            : Image.memory(_photo!, width: 84, height: 84, fit: BoxFit.cover),
                      ),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          FilledButton.tonalIcon(
                            key: const Key('register-read-label'),
                            onPressed: _readLabel,
                            icon: const Icon(Icons.auto_awesome),
                            label: Text(_photo == null ? s.t('Scan label with AI', 'ស្កេនស្លាកដោយ AI') : s.t('Scan another side', 'ស្កេនម្ខាងទៀត')),
                          ),
                          const SizedBox(height: 4),
                          Text(
                            _aiNote ?? s.t('Photo of the label fills the name, Khmer name and barcode, and becomes the product picture.',
                                'រូបស្លាកបំពេញឈ្មោះ ឈ្មោះខ្មែរ និងបាកូដ ហើយក្លាយជារូបផលិតផល។'),
                            style: const TextStyle(fontSize: 12, color: NexoraColors.mutedText),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ),
            const SizedBox(height: 16),
            TextFormField(
              key: const Key('register-barcode'),
              controller: _barcode,
              decoration: InputDecoration(
                labelText: s.t('Barcode (leave empty to make one)', 'បាកូដ (ទុកទទេដើម្បីបង្កើតថ្មី)'),
                border: const OutlineInputBorder(),
                suffixIcon: IconButton(icon: const Icon(Icons.qr_code_scanner), onPressed: _scanBarcode),
              ),
            ),
            const SizedBox(height: 12),
            TextFormField(
              key: const Key('register-name'),
              controller: _name,
              textCapitalization: TextCapitalization.words,
              decoration: InputDecoration(labelText: s.t('Name (English)', 'ឈ្មោះ (អង់គ្លេស)'), border: const OutlineInputBorder()),
              validator: (v) => (v ?? '').trim().isEmpty && _nameKm.text.trim().isEmpty ? s.t('Enter a name in English or Khmer', 'សូមបញ្ចូលឈ្មោះជាអង់គ្លេស ឬខ្មែរ') : null,
            ),
            const SizedBox(height: 12),
            TextFormField(
              controller: _nameKm,
              decoration: InputDecoration(
                labelText: s.t('Name in Khmer', 'ឈ្មោះជាខ្មែរ'),
                helperText: s.t('Leave one name empty and the other is used for both', 'ទុកឈ្មោះមួយទទេ ឈ្មោះមួយទៀតនឹងប្រើសម្រាប់ទាំងពីរ'),
                border: const OutlineInputBorder(),
              ),
            ),
            const SizedBox(height: 12),
            Row(
              children: [
                Expanded(
                  child: TextFormField(
                    key: const Key('register-price'),
                    controller: _price,
                    keyboardType: const TextInputType.numberWithOptions(decimal: true),
                    decoration: InputDecoration(labelText: s.t('Selling price', 'តម្លៃលក់'), border: const OutlineInputBorder()),
                    validator: (v) => double.tryParse((v ?? '').trim()) == null ? s.t('Enter the price', 'សូមបញ្ចូលតម្លៃ') : null,
                  ),
                ),
                const SizedBox(width: 10),
                SegmentedButton<String>(
                  segments: const [ButtonSegment(value: 'USD', label: Text('\$')), ButtonSegment(value: 'KHR', label: Text('៛'))],
                  selected: {_currency},
                  showSelectedIcon: false,
                  onSelectionChanged: (v) => setState(() => _currency = v.first),
                ),
              ],
            ),
            const SizedBox(height: 12),
            Row(
              children: [
                Expanded(
                  child: TextFormField(
                    controller: _cost,
                    keyboardType: const TextInputType.numberWithOptions(decimal: true),
                    decoration: InputDecoration(labelText: s.t('Cost (optional)', 'ថ្លៃដើម (ស្រេចចិត្ត)'), border: const OutlineInputBorder()),
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: DropdownButtonFormField<String>(
                    initialValue: _unit,
                    decoration: InputDecoration(labelText: s.t('Unit', 'ឯកតា'), border: const OutlineInputBorder()),
                    items: [for (final u in _units) DropdownMenuItem(value: u, child: Text(u))],
                    onChanged: (v) => setState(() => _unit = v ?? 'pcs'),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 12),
            DropdownButtonFormField<String?>(
              initialValue: _categoryId,
              isExpanded: true,
              decoration: InputDecoration(labelText: s.t('Category', 'ប្រភេទ'), border: const OutlineInputBorder()),
              items: [
                DropdownMenuItem<String?>(value: null, child: Text(s.t('No category', 'គ្មានប្រភេទ'))),
                for (final c in cats) DropdownMenuItem<String?>(value: c.str('id'), child: Text(c.str('name'))),
              ],
              onChanged: (v) => setState(() => _categoryId = v),
            ),
            const SizedBox(height: 12),
            Row(
              children: [
                if (_canApproveStock) ...[
                  Expanded(
                    child: TextFormField(
                      key: const Key('register-stock'),
                      controller: _stock,
                      keyboardType: TextInputType.number,
                      decoration: InputDecoration(
                        labelText: s.t('Stock on hand now', 'ស្តុកមានឥឡូវ'),
                        helperText: s.t('Stock manager only', 'សម្រាប់អ្នកគ្រប់គ្រងស្តុក'),
                        border: const OutlineInputBorder(),
                      ),
                    ),
                  ),
                  const SizedBox(width: 10),
                ],
                Expanded(
                  child: TextFormField(
                    controller: _supplier,
                    decoration: InputDecoration(labelText: s.t('Supplier', 'អ្នកផ្គត់ផ្គង់'), border: const OutlineInputBorder()),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 20),
            FilledButton.icon(
              key: const Key('register-save'),
              style: FilledButton.styleFrom(minimumSize: const Size(0, 52)),
              onPressed: _saving ? null : _save,
              icon: _saving
                  ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                  : const Icon(Icons.check),
              label: Text(s.t('Save product', 'រក្សាទុកផលិតផល')),
            ),
          ],
        ),
      ),
    );
  }
}
