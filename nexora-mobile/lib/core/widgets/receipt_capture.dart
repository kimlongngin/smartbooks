import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image_picker/image_picker.dart';
import '../../features/auth/presentation/auth_provider.dart';
import '../l10n/app_strings.dart';
import '../network/api_client.dart';
import '../theme/app_theme.dart';
import 'ui.dart';

/// Receipt photos for expenses and staff claims: take or choose a photo, keep it on the server (private to the
/// company) and let AI read the shop, date and amounts.

class ReceiptResult {
  final Uint8List bytes;
  final String url;
  final Map<String, dynamic>? read;
  final bool readerReady;
  final String? engine;
  const ReceiptResult({required this.bytes, required this.url, this.read, required this.readerReady, this.engine});
}

/// Asks camera or photos, then uploads (and reads) the receipt. Null if the person cancelled.
Future<ReceiptResult?> captureReceipt(BuildContext context, WidgetRef ref, {ImageSource? source, bool read = true}) async {
  final s = AppStrings.of(ref);
  final src = source ??
      await showModalBottomSheet<ImageSource>(
        context: context,
        showDragHandle: true,
        builder: (ctx) => SafeArea(
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            ListTile(
              leading: const Icon(Icons.photo_camera_outlined),
              title: Text(s.t('Take a photo', 'ថតរូប')),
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
  if (src == null) return null;
  final XFile? file;
  try {
    file = await ImagePicker().pickImage(source: src, maxWidth: 1800, maxHeight: 2400, imageQuality: 82);
  } catch (e) {
    if (context.mounted) showSnack(context, s.t('Could not open the camera or photos.', 'មិនអាចបើកកាមេរ៉ា ឬរូបភាពបានទេ។'), error: true);
    return null;
  }
  if (file == null) return null;
  final bytes = await file.readAsBytes();
  final name = file.name.toLowerCase();
  final type = name.endsWith('.png') ? 'image/png' : name.endsWith('.webp') ? 'image/webp' : 'image/jpeg';
  final res = await ref.read(apiClientProvider).uploadFile(
        '/mobile/money/receipts',
        bytes,
        filename: file.name.isEmpty ? 'receipt.jpg' : file.name,
        contentType: type,
        fields: {'read': read ? '1' : '0'},
      );
  final reader = res.objOrNull('reader');
  return ReceiptResult(
    bytes: bytes,
    url: res.str('receiptUrl'),
    read: res.objOrNull('read'),
    readerReady: reader?.flag('ready') ?? false,
    engine: reader?.strOrNull('engine'),
  );
}

final receiptBytesProvider = FutureProvider.autoDispose.family<Uint8List, String>((ref, url) {
  ref.keepAlive();
  return scopedApi(ref).getBytes(url);
});

/// A stored receipt (from its server URL) or one just taken (bytes). Tap to see it full screen.
class ReceiptThumb extends ConsumerWidget {
  final String? url;
  final Uint8List? bytes;
  final double size;
  const ReceiptThumb({super.key, this.url, this.bytes, this.size = 52});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final Widget img;
    if (bytes != null) {
      img = Image.memory(bytes!, fit: BoxFit.cover, width: size, height: size);
    } else if (url != null && url!.isNotEmpty) {
      img = ref.watch(receiptBytesProvider(url!)).when(
            data: (b) => Image.memory(b, fit: BoxFit.cover, width: size, height: size),
            loading: () => SizedBox(width: size, height: size, child: const Center(child: SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)))),
            error: (_, _) => Icon(Icons.broken_image_outlined, size: size * 0.5, color: NexoraColors.mutedText),
          );
    } else {
      return Icon(Icons.receipt_long_outlined, size: size * 0.6, color: NexoraColors.mutedText);
    }
    return GestureDetector(
      onTap: () => showReceipt(context, ref, url: url, bytes: bytes),
      child: ClipRRect(borderRadius: BorderRadius.circular(10), child: SizedBox(width: size, height: size, child: img)),
    );
  }
}

Future<void> showReceipt(BuildContext context, WidgetRef ref, {String? url, Uint8List? bytes}) async {
  Uint8List? b = bytes;
  if (b == null && url != null) {
    try {
      b = await ref.read(receiptBytesProvider(url).future);
    } catch (e) {
      if (context.mounted) showSnack(context, e.toString(), error: true);
      return;
    }
  }
  if (b == null || !context.mounted) return;
  final img = b;
  await showDialog<void>(
    context: context,
    builder: (ctx) => Dialog.fullscreen(
      backgroundColor: Colors.black,
      child: Stack(children: [
        Positioned.fill(child: InteractiveViewer(maxScale: 5, child: Center(child: Image.memory(img)))),
        Positioned(
          top: MediaQuery.of(ctx).padding.top + 8,
          right: 8,
          child: IconButton.filledTonal(onPressed: () => Navigator.pop(ctx), icon: const Icon(Icons.close)),
        ),
      ]),
    ),
  );
}

/// What AI read from a receipt, as a short notice above the form.
class ReceiptReadNotice extends ConsumerWidget {
  final ReceiptResult result;
  const ReceiptReadNotice(this.result, {super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final r = result.read;
    final (IconData icon, Color color, String text) = r != null
        ? (
            Icons.auto_awesome,
            NexoraColors.accentPurple,
            [
              s.t('AI read the receipt — check the details before saving.', 'AI បានអានវិក្កយបត្រ — សូមពិនិត្យមុនរក្សាទុក។'),
              if (r.str('currency') == 'KHR' && r['total'] != null)
                s.t('Receipt in riel: ${fmtMoney(r.dbl('total'), 'KHR')} = ${fmtMoney(r.dbl('totalUsd'))} at ៛${r.integer('exchangeRateKhr')}/\$.',
                    'វិក្កយបត្រជារៀល៖ ${fmtMoney(r.dbl('total'), 'KHR')} = ${fmtMoney(r.dbl('totalUsd'))} អត្រា ៛${r.integer('exchangeRateKhr')}/\$។'),
            ].join('\n'),
          )
        : result.readerReady
            ? (Icons.info_outline, NexoraColors.warning, s.t('AI could not read this photo clearly. Type the amounts.', 'AI មិនអាចអានរូបនេះបានច្បាស់។ សូមវាយចំនួនទឹកប្រាក់។'))
            : (
                Icons.info_outline,
                NexoraColors.mutedText,
                s.t('Photo saved. Receipt reading is not set up on the server yet, so type the amounts.', 'បានរក្សារូប។ ម៉ាស៊ីនមេមិនទាន់រៀបចំការអានវិក្កយបត្រ សូមវាយចំនួនទឹកប្រាក់។'),
              );
    return Container(
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(color: color.withValues(alpha: 0.08), borderRadius: BorderRadius.circular(12)),
      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Icon(icon, size: 18, color: color),
        const SizedBox(width: 8),
        Expanded(child: Text(text, style: const TextStyle(fontSize: 12.5))),
      ]),
    );
  }
}

/// The receipt box at the top of an expense or claim form.
class ReceiptPickerBox extends ConsumerWidget {
  final ReceiptResult? result;
  final bool busy;
  final VoidCallback onPick;
  final VoidCallback? onRemove;
  const ReceiptPickerBox({super.key, required this.result, required this.busy, required this.onPick, this.onRemove});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    if (busy) {
      return Card(
        child: Padding(
          padding: const EdgeInsets.all(20),
          child: Row(children: [
            const SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.5)),
            const SizedBox(width: 14),
            Expanded(child: Text(s.t('Saving and reading the receipt…', 'កំពុងរក្សា និងអានវិក្កយបត្រ…'))),
          ]),
        ),
      );
    }
    if (result == null) {
      return InkWell(
        borderRadius: BorderRadius.circular(16),
        onTap: onPick,
        child: Container(
          padding: const EdgeInsets.symmetric(vertical: 22),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(16),
            border: Border.all(color: NexoraColors.primaryBlue.withValues(alpha: 0.4), width: 1.5),
            color: NexoraColors.primaryBlue.withValues(alpha: 0.05),
          ),
          child: Column(children: [
            const Icon(Icons.document_scanner_outlined, size: 34, color: NexoraColors.primaryBlue),
            const SizedBox(height: 6),
            Text(s.t('Photo of the receipt', 'ថតវិក្កយបត្រ'), style: const TextStyle(fontWeight: FontWeight.w700)),
            Text(s.t('AI fills in the shop, date and amount', 'AI បំពេញហាង កាលបរិច្ឆេទ និងចំនួនទឹកប្រាក់'), style: const TextStyle(fontSize: 12, color: NexoraColors.mutedText)),
          ]),
        ),
      );
    }
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Row(children: [
        ReceiptThumb(bytes: result!.bytes, size: 72),
        const SizedBox(width: 12),
        Expanded(child: Text(s.t('Receipt attached', 'បានភ្ជាប់វិក្កយបត្រ'), style: const TextStyle(fontWeight: FontWeight.w700))),
        TextButton.icon(onPressed: onPick, icon: const Icon(Icons.refresh, size: 18), label: Text(s.t('Retake', 'ថតម្តងទៀត'))),
        if (onRemove != null) IconButton(onPressed: onRemove, icon: const Icon(Icons.close)),
      ]),
      const SizedBox(height: 8),
      ReceiptReadNotice(result!),
    ]);
  }
}
