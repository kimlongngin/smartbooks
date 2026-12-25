import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:mobile_scanner/mobile_scanner.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/theme/app_theme.dart';

/// Barcode scanning for products: every common retail format (EAN-13/8, UPC-A/E, Code 128/39/93, ITF, Codabar)
/// plus QR and Data Matrix. One code at a time ([scanCode]) or many in a row with the camera kept open
/// ([scanMany]), for selling, receiving and counting.

class ScannedCode {
  final String value;
  final String? format;
  const ScannedCode(this.value, [this.format]);
}

enum ScanTone { ok, warn, error }

/// What the screen shows after each code in [scanMany]. [close] ends scanning (e.g. after a code that needs a form).
class ScanFeedback {
  final String message;
  final ScanTone tone;
  final bool close;
  const ScanFeedback(this.message, {this.tone = ScanTone.ok, this.close = false});
}

const _productFormats = [
  BarcodeFormat.ean13,
  BarcodeFormat.ean8,
  BarcodeFormat.upcA,
  BarcodeFormat.upcE,
  BarcodeFormat.code128,
  BarcodeFormat.code39,
  BarcodeFormat.code93,
  BarcodeFormat.itf14,
  BarcodeFormat.itf2of5,
  BarcodeFormat.codabar,
  BarcodeFormat.qrCode,
  BarcodeFormat.dataMatrix,
];

String? _formatName(BarcodeFormat f) => switch (f) {
      BarcodeFormat.ean13 => 'EAN_13',
      BarcodeFormat.ean8 => 'EAN_8',
      BarcodeFormat.upcA => 'UPC_A',
      BarcodeFormat.upcE => 'UPC_E',
      BarcodeFormat.code128 => 'CODE_128',
      BarcodeFormat.code39 => 'CODE_39',
      BarcodeFormat.code93 => 'CODE_93',
      BarcodeFormat.qrCode => 'QR',
      BarcodeFormat.dataMatrix => 'DATA_MATRIX',
      _ => null,
    };

/// Opens the camera and returns the first product code it reads (null if the person goes back).
Future<ScannedCode?> scanCode(BuildContext context, {required String title, String? hint}) {
  return Navigator.of(context, rootNavigator: true).push<ScannedCode>(
    MaterialPageRoute(fullscreenDialog: true, builder: (_) => CodeScanScreen(title: title, hint: hint)),
  );
}

/// Keeps the camera open: each code goes to [onCode], whose answer shows at the bottom (green, amber or red).
/// The same code is ignored for 2.5 seconds so one item is not added twice by accident.
Future<void> scanMany(
  BuildContext context, {
  required String title,
  String? hint,
  required Future<ScanFeedback> Function(ScannedCode code) onCode,
}) {
  return Navigator.of(context, rootNavigator: true).push<void>(
    MaterialPageRoute(fullscreenDialog: true, builder: (_) => CodeScanScreen(title: title, hint: hint, onCode: onCode)),
  );
}

class CodeScanScreen extends ConsumerStatefulWidget {
  final String title;
  final String? hint;
  final Future<ScanFeedback> Function(ScannedCode code)? onCode;
  const CodeScanScreen({super.key, required this.title, this.hint, this.onCode});

  @override
  ConsumerState<CodeScanScreen> createState() => _CodeScanScreenState();
}

class _CodeScanScreenState extends ConsumerState<CodeScanScreen> {
  final _controller = MobileScannerController(detectionSpeed: DetectionSpeed.normal, formats: _productFormats);
  bool _busy = false;
  bool _done = false;
  String? _lastCode;
  DateTime _lastAt = DateTime.fromMillisecondsSinceEpoch(0);
  ScanFeedback? _feedback;
  int _count = 0;

  bool get _many => widget.onCode != null;

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  Future<void> _handle(ScannedCode code) async {
    if (_done || _busy) return;
    final v = code.value.trim();
    if (v.isEmpty) return;
    final now = DateTime.now();
    if (v == _lastCode && now.difference(_lastAt) < const Duration(milliseconds: 2500)) return;
    _lastCode = v;
    _lastAt = now;

    if (!_many) {
      _done = true;
      HapticFeedback.mediumImpact();
      SystemSound.play(SystemSoundType.click);
      Navigator.of(context).pop(ScannedCode(v, code.format));
      return;
    }
    setState(() => _busy = true);
    ScanFeedback fb;
    try {
      fb = await widget.onCode!(ScannedCode(v, code.format));
    } catch (e) {
      fb = ScanFeedback(e.toString(), tone: ScanTone.error);
    }
    if (!mounted) return;
    switch (fb.tone) {
      case ScanTone.ok:
        HapticFeedback.mediumImpact();
        SystemSound.play(SystemSoundType.click);
      case ScanTone.warn:
        HapticFeedback.heavyImpact();
      case ScanTone.error:
        HapticFeedback.heavyImpact();
        Future.delayed(const Duration(milliseconds: 160), HapticFeedback.heavyImpact);
    }
    setState(() {
      _busy = false;
      _feedback = fb;
      if (fb.tone == ScanTone.ok) _count++;
    });
    if (fb.close) {
      _done = true;
      Navigator.of(context).pop();
    }
  }

  Future<void> _typeCode() async {
    final s = AppStrings.of(ref);
    final text = TextEditingController();
    final v = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(s.t('Type the barcode or SKU', 'វាយបាកូដ ឬ SKU')),
        content: TextField(
          key: const Key('code-scan-manual'),
          controller: text,
          autofocus: true,
          textInputAction: TextInputAction.done,
          onSubmitted: (t) => Navigator.pop(ctx, t),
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
    if (v != null && v.trim().isNotEmpty) {
      _lastCode = null; // typing the same code again on purpose is allowed
      await _handle(ScannedCode(v.trim()));
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final size = MediaQuery.sizeOf(context);
    final windowW = (size.width * 0.8).clamp(220.0, 420.0);
    final fb = _feedback;
    final fbColor = switch (fb?.tone) {
      ScanTone.warn => NexoraColors.warning,
      ScanTone.error => NexoraColors.danger,
      _ => NexoraColors.success,
    };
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
          IconButton(
            tooltip: s.t('Switch camera', 'ប្តូរកាមេរ៉ា'),
            onPressed: () => _controller.switchCamera(),
            icon: const Icon(Icons.cameraswitch_outlined),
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
                if (v != null && v.isNotEmpty) {
                  _handle(ScannedCode(v, _formatName(b.format)));
                  return;
                }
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
              child: AnimatedContainer(
                duration: const Duration(milliseconds: 200),
                width: windowW,
                height: windowW * 0.62,
                decoration: BoxDecoration(
                  border: Border.all(color: _busy ? NexoraColors.warning : (fb == null ? Colors.white : fbColor), width: 3),
                  borderRadius: BorderRadius.circular(20),
                ),
                child: _busy ? const Center(child: CircularProgressIndicator(color: Colors.white)) : null,
              ),
            ),
          ),
          Positioned(
            left: 16,
            right: 16,
            bottom: 24,
            child: SafeArea(
              top: false,
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  if (fb != null)
                    Container(
                      key: const Key('code-scan-feedback'),
                      width: double.infinity,
                      margin: const EdgeInsets.only(bottom: 12),
                      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
                      decoration: BoxDecoration(color: fbColor, borderRadius: BorderRadius.circular(14)),
                      child: Row(
                        children: [
                          Icon(
                            fb.tone == ScanTone.ok ? Icons.check_circle : (fb.tone == ScanTone.warn ? Icons.info : Icons.error),
                            color: Colors.white,
                          ),
                          const SizedBox(width: 10),
                          Expanded(
                            child: Text(fb.message, style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w700, fontSize: 15)),
                          ),
                        ],
                      ),
                    )
                  else
                    Padding(
                      padding: const EdgeInsets.only(bottom: 12),
                      child: Text(
                        widget.hint ?? s.t('Point the camera at the barcode', 'តម្រង់កាមេរ៉ាទៅបាកូដ'),
                        textAlign: TextAlign.center,
                        style: const TextStyle(color: Colors.white, fontSize: 16, fontWeight: FontWeight.w600),
                      ),
                    ),
                  Row(
                    children: [
                      Expanded(
                        child: OutlinedButton.icon(
                          key: const Key('code-scan-type'),
                          style: OutlinedButton.styleFrom(
                            foregroundColor: Colors.white,
                            side: const BorderSide(color: Colors.white54),
                            minimumSize: const Size(0, 48),
                          ),
                          onPressed: _typeCode,
                          icon: const Icon(Icons.keyboard),
                          label: Text(s.t('Type code', 'វាយកូដ')),
                        ),
                      ),
                      if (_many) ...[
                        const SizedBox(width: 10),
                        Expanded(
                          child: FilledButton.icon(
                            key: const Key('code-scan-done'),
                            style: FilledButton.styleFrom(minimumSize: const Size(0, 48)),
                            onPressed: () {
                              _done = true;
                              Navigator.of(context).pop();
                            },
                            icon: const Icon(Icons.check),
                            label: Text(_count > 0 ? s.t('Done ($_count)', 'រួចរាល់ ($_count)') : s.t('Done', 'រួចរាល់')),
                          ),
                        ),
                      ],
                    ],
                  ),
                ],
              ),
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

/// Bluetooth and USB barcode guns type the code very fast and press Enter. While [child] is on screen and no text
/// field has the focus, such a burst becomes one [onCode] call (counters and tablets with a scanner attached).
class HardwareScanListener extends StatefulWidget {
  final void Function(String code) onCode;
  final Widget child;
  final bool enabled;
  const HardwareScanListener({super.key, required this.onCode, required this.child, this.enabled = true});

  @override
  State<HardwareScanListener> createState() => _HardwareScanListenerState();
}

class _HardwareScanListenerState extends State<HardwareScanListener> {
  final _buffer = StringBuffer();
  DateTime _last = DateTime.fromMillisecondsSinceEpoch(0);

  @override
  void initState() {
    super.initState();
    HardwareKeyboard.instance.addHandler(_onKey);
  }

  @override
  void dispose() {
    HardwareKeyboard.instance.removeHandler(_onKey);
    super.dispose();
  }

  bool _typingInField() {
    final ctx = FocusManager.instance.primaryFocus?.context;
    if (ctx == null) return false;
    return ctx.widget is EditableText || ctx.findAncestorWidgetOfExactType<EditableText>() != null;
  }

  bool _onKey(KeyEvent event) {
    if (!widget.enabled || !mounted || event is! KeyDownEvent) return false;
    if (_typingInField()) return false;
    // Only the top screen listens (a sheet or another page on top keeps its own keys).
    if (ModalRoute.of(context)?.isCurrent == false) return false;
    final now = DateTime.now();
    if (now.difference(_last) > const Duration(milliseconds: 120)) _buffer.clear();
    _last = now;
    if (event.logicalKey == LogicalKeyboardKey.enter || event.logicalKey == LogicalKeyboardKey.numpadEnter) {
      final code = _buffer.toString().trim();
      _buffer.clear();
      if (code.length >= 3) {
        widget.onCode(code);
        return true;
      }
      return false;
    }
    final ch = event.character;
    if (ch != null && ch.length == 1 && ch.codeUnitAt(0) >= 32) {
      _buffer.write(ch);
      return true;
    }
    return false;
  }

  @override
  Widget build(BuildContext context) => widget.child;
}
