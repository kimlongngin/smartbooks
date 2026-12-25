import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:mobile_scanner/mobile_scanner.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/theme/app_theme.dart';

/// Opens the camera and returns the first QR code it reads (or null if the person goes back).
/// When the camera cannot be used (no permission, simulator), the code can be typed or pasted instead.
Future<String?> scanQr(BuildContext context, {required String title, String? hint}) {
  return Navigator.of(context, rootNavigator: true).push<String>(
    MaterialPageRoute(fullscreenDialog: true, builder: (_) => QrScanScreen(title: title, hint: hint)),
  );
}

class QrScanScreen extends ConsumerStatefulWidget {
  final String title;
  final String? hint;
  const QrScanScreen({super.key, required this.title, this.hint});

  @override
  ConsumerState<QrScanScreen> createState() => _QrScanScreenState();
}

class _QrScanScreenState extends ConsumerState<QrScanScreen> {
  final _controller = MobileScannerController(detectionSpeed: DetectionSpeed.noDuplicates, formats: const [BarcodeFormat.qrCode]);
  bool _done = false;

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  void _finish(String value) {
    if (_done) return;
    final v = value.trim();
    if (v.isEmpty) return;
    _done = true;
    Navigator.of(context).pop(v);
  }

  Future<void> _typeCode() async {
    final s = AppStrings.of(ref);
    final text = TextEditingController();
    final v = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(s.t('Type or paste the code', 'វាយ ឬបិទភ្ជាប់កូដ')),
        content: TextField(
          key: const Key('scan-manual-field'),
          controller: text,
          autofocus: true,
          minLines: 1,
          maxLines: 3,
          decoration: const InputDecoration(border: OutlineInputBorder()),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: Text(s.t('Cancel', 'បោះបង់'))),
          FilledButton(
            style: FilledButton.styleFrom(minimumSize: const Size(96, 42)),
            onPressed: () => Navigator.pop(ctx, text.text),
            child: Text(s.t('Use code', 'ប្រើកូដ')),
          ),
        ],
      ),
    );
    if (v != null) _finish(v);
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    return Scaffold(
      backgroundColor: Colors.black,
      appBar: AppBar(
        backgroundColor: Colors.black,
        foregroundColor: Colors.white,
        title: Text(widget.title),
        actions: [
          IconButton(
            tooltip: s.t('Light', 'ភ្លើង'),
            onPressed: () => _controller.toggleTorch(),
            icon: ValueListenableBuilder<MobileScannerState>(
              valueListenable: _controller,
              builder: (_, state, _) => Icon(state.torchState == TorchState.on ? Icons.flash_on : Icons.flash_off),
            ),
          ),
        ],
      ),
      body: Stack(
        fit: StackFit.expand,
        children: [
          MobileScanner(
            controller: _controller,
            onDetect: (capture) {
              for (final b in capture.barcodes) {
                final v = b.rawValue;
                if (v != null && v.isNotEmpty) return _finish(v);
              }
            },
            errorBuilder: (context, error) => _CameraProblem(
              message: error.errorCode == MobileScannerErrorCode.permissionDenied
                  ? s.t('AutoBooks is not allowed to use the camera. Allow it in Settings, or type the code.', 'AutoBooks មិនទាន់មានសិទ្ធិប្រើកាមេរ៉ា។ សូមអនុញ្ញាតក្នុង Settings ឬវាយកូដ។')
                  : s.t('The camera could not start. You can type the code instead.', 'កាមេរ៉ាមិនអាចបើកបាន។ អ្នកអាចវាយកូដជំនួស។'),
            ),
          ),
          IgnorePointer(
            child: Center(
              child: Container(
                width: 250,
                height: 250,
                decoration: BoxDecoration(
                  border: Border.all(color: Colors.white, width: 3),
                  borderRadius: BorderRadius.circular(24),
                ),
              ),
            ),
          ),
          Positioned(
            left: 24,
            right: 24,
            bottom: 32,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  widget.hint ?? s.t('Point the camera at the QR code', 'តម្រង់កាមេរ៉ាទៅ QR'),
                  textAlign: TextAlign.center,
                  style: const TextStyle(color: Colors.white, fontSize: 16, fontWeight: FontWeight.w600),
                ),
                const SizedBox(height: 14),
                OutlinedButton.icon(
                  key: const Key('scan-type-code'),
                  style: OutlinedButton.styleFrom(foregroundColor: Colors.white, side: const BorderSide(color: Colors.white54)),
                  onPressed: _typeCode,
                  icon: const Icon(Icons.keyboard),
                  label: Text(s.t('Type the code instead', 'វាយកូដជំនួស')),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _CameraProblem extends StatelessWidget {
  final String message;
  const _CameraProblem({required this.message});

  @override
  Widget build(BuildContext context) {
    return ColoredBox(
      color: Colors.black,
      child: Center(
        child: Padding(
          padding: const EdgeInsets.all(32),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const Icon(Icons.no_photography_outlined, color: NexoraColors.warning, size: 48),
              const SizedBox(height: 12),
              Text(message, textAlign: TextAlign.center, style: const TextStyle(color: Colors.white, fontSize: 15)),
            ],
          ),
        ),
      ),
    );
  }
}
