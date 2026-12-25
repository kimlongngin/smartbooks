import 'dart:math' as math;
import 'package:camera/camera.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image/image.dart' as img;
import 'package:mobile_scanner/mobile_scanner.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/theme/app_theme.dart';

/// Live label scanning: the camera shows a frame, the person fills it with the label and taps the shutter (or
/// tap the picture to focus). The shot is cropped to the frame and cleaned up for reading (straightened, grey,
/// contrast stretched, enlarged) so the OCR sees big, sharp text, and the barcode is read from the same shot.
/// Much better than reading a whole uploaded photo with the label small in a corner.

class LabelShot {
  /// Grey, contrast-stretched crop for text reading.
  final Uint8List ocrJpeg;

  /// Colour crop, for the product picture.
  final Uint8List pictureJpeg;

  /// A barcode found in the shot (any retail format), if any.
  final String? barcode;
  const LabelShot({required this.ocrJpeg, required this.pictureJpeg, this.barcode});
}

/// The frame, as fractions of the preview (and so of the photo, which has the preview's shape).
const _frameLeft = 0.06, _frameTop = 0.18, _frameWidth = 0.88, _frameHeight = 0.56;

class _PrepIn {
  final Uint8List bytes;
  final bool crop;
  const _PrepIn(this.bytes, this.crop);
}

/// Runs in a background isolate: decode, straighten (EXIF), crop to the frame, make the picture and the OCR image.
List<Uint8List>? _prepare(_PrepIn input) {
  final decoded = img.decodeImage(input.bytes);
  if (decoded == null) return null;
  var src = img.bakeOrientation(decoded);
  if (input.crop) {
    final x = (src.width * _frameLeft).round();
    final y = (src.height * _frameTop).round();
    final w = math.min((src.width * _frameWidth).round(), src.width - x);
    final h = math.min((src.height * _frameHeight).round(), src.height - y);
    src = img.copyCrop(src, x: x, y: y, width: w, height: h);
  }
  final picture = img.encodeJpg(src.width > 1200 ? img.copyResize(src, width: 1200) : src, quality: 85);
  // Tesseract reads best with text 30+ px high: enlarge small crops, keep big ones under ~2200 px.
  final targetW = src.width < 1600 ? 1600 : math.min(src.width, 2200);
  var ocr = img.copyResize(src, width: targetW, interpolation: img.Interpolation.cubic);
  ocr = img.grayscale(ocr);
  ocr = img.normalize(ocr, min: 0, max: 255);
  return [img.encodeJpg(ocr, quality: 92), picture];
}

/// Prepares a photo chosen from the gallery (no frame to crop to).
Future<LabelShot?> prepareChosenPhoto(Uint8List bytes, {String? path}) async {
  final out = await compute(_prepare, _PrepIn(bytes, false));
  if (out == null) return null;
  return LabelShot(ocrJpeg: out[0], pictureJpeg: out[1], barcode: path == null ? null : await _barcodeIn(path));
}

Future<String?> _barcodeIn(String path) async {
  final scanner = MobileScannerController(autoStart: false);
  try {
    final cap = await scanner.analyzeImage(path);
    for (final b in cap?.barcodes ?? const <Barcode>[]) {
      final v = b.rawValue?.trim();
      if (v != null && v.isNotEmpty && b.format != BarcodeFormat.qrCode) return v;
    }
    for (final b in cap?.barcodes ?? const <Barcode>[]) {
      final v = b.rawValue?.trim();
      if (v != null && v.isNotEmpty) return v;
    }
  } catch (_) {
    // no barcode readable in this shot
  } finally {
    await scanner.dispose();
  }
  return null;
}

/// Opens the live label scanner. Null if the person goes back or the camera cannot start.
Future<LabelShot?> scanLabel(BuildContext context, {String? title}) {
  return Navigator.of(context, rootNavigator: true).push<LabelShot>(
    MaterialPageRoute(fullscreenDialog: true, builder: (_) => LabelCameraScreen(title: title)),
  );
}

class LabelCameraScreen extends ConsumerStatefulWidget {
  final String? title;
  const LabelCameraScreen({super.key, this.title});

  @override
  ConsumerState<LabelCameraScreen> createState() => _LabelCameraScreenState();
}

class _LabelCameraScreenState extends ConsumerState<LabelCameraScreen> with WidgetsBindingObserver {
  CameraController? _cam;
  String? _error;
  bool _torch = false;
  bool _busy = false;
  Offset? _focusAt;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _start();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _cam?.dispose();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    final cam = _cam;
    if (cam == null || !cam.value.isInitialized) return;
    if (state == AppLifecycleState.inactive) {
      cam.dispose();
      _cam = null;
    } else if (state == AppLifecycleState.resumed) {
      _start();
    }
  }

  Future<void> _start() async {
    try {
      final cams = await availableCameras();
      final back = cams.firstWhere((c) => c.lensDirection == CameraLensDirection.back, orElse: () => cams.first);
      final cam = CameraController(back, ResolutionPreset.veryHigh, enableAudio: false, imageFormatGroup: ImageFormatGroup.jpeg);
      await cam.initialize();
      await cam.setFocusMode(FocusMode.auto).catchError((_) {});
      await cam.lockCaptureOrientation(DeviceOrientation.portraitUp).catchError((_) {});
      if (!mounted) {
        await cam.dispose();
        return;
      }
      setState(() {
        _cam = cam;
        _error = null;
      });
    } on CameraException catch (e) {
      if (mounted) setState(() => _error = e.code);
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    }
  }

  Future<void> _focus(TapUpDetails d, BoxConstraints box) async {
    final cam = _cam;
    if (cam == null) return;
    final p = Offset(d.localPosition.dx / box.maxWidth, d.localPosition.dy / box.maxHeight);
    setState(() => _focusAt = d.localPosition);
    await cam.setFocusPoint(p).catchError((_) {});
    await cam.setExposurePoint(p).catchError((_) {});
    Future.delayed(const Duration(milliseconds: 900), () {
      if (mounted) setState(() => _focusAt = null);
    });
  }

  Future<void> _shoot() async {
    final cam = _cam;
    if (cam == null || _busy || cam.value.isTakingPicture) return;
    setState(() => _busy = true);
    try {
      final file = await cam.takePicture();
      HapticFeedback.mediumImpact();
      final bytes = await file.readAsBytes();
      final results = await Future.wait([compute(_prepare, _PrepIn(bytes, true)), _barcodeIn(file.path)]);
      final out = results[0] as List<Uint8List>?;
      if (!mounted) return;
      if (out == null) {
        setState(() => _busy = false);
        return;
      }
      Navigator.of(context).pop(LabelShot(ocrJpeg: out[0], pictureJpeg: out[1], barcode: results[1] as String?));
    } catch (e) {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final cam = _cam;
    return Scaffold(
      backgroundColor: Colors.black,
      appBar: AppBar(
        backgroundColor: Colors.black,
        foregroundColor: Colors.white,
        title: Text(widget.title ?? s.t('Scan the label', 'ស្កេនស្លាក')),
        actions: [
          if (cam != null)
            IconButton(
              tooltip: s.t('Light', 'ភ្លើង'),
              onPressed: () async {
                _torch = !_torch;
                await cam.setFlashMode(_torch ? FlashMode.torch : FlashMode.off).catchError((_) {});
                if (mounted) setState(() {});
              },
              icon: Icon(_torch ? Icons.flash_on : Icons.flash_off),
            ),
        ],
      ),
      body: _error != null
          ? Center(
              child: Padding(
                padding: const EdgeInsets.all(32),
                child: Column(mainAxisSize: MainAxisSize.min, children: [
                  const Icon(Icons.no_photography_outlined, color: NexoraColors.warning, size: 48),
                  const SizedBox(height: 12),
                  Text(
                    _error == 'CameraAccessDenied' || _error == 'CameraAccessDeniedWithoutPrompt'
                        ? s.t('AutoBooks is not allowed to use the camera. Allow it in Settings.', 'AutoBooks មិនទាន់មានសិទ្ធិប្រើកាមេរ៉ា។ សូមអនុញ្ញាតក្នុង Settings។')
                        : s.t('The camera could not start.', 'កាមេរ៉ាមិនអាចបើកបាន។'),
                    textAlign: TextAlign.center,
                    style: const TextStyle(color: Colors.white),
                  ),
                ]),
              ),
            )
          : cam == null || !cam.value.isInitialized
              ? const Center(child: CircularProgressIndicator(color: Colors.white))
              : Column(
                  children: [
                    Expanded(
                      child: Center(
                        child: AspectRatio(
                          // The preview reports landscape size; the phone is held upright.
                          aspectRatio: 1 / cam.value.aspectRatio,
                          child: LayoutBuilder(
                            builder: (context, box) => GestureDetector(
                              onTapUp: (d) => _focus(d, box),
                              child: Stack(
                                fit: StackFit.expand,
                                children: [
                                  CameraPreview(cam),
                                  const IgnorePointer(child: CustomPaint(painter: _FramePainter())),
                                  Positioned(
                                    left: box.maxWidth * _frameLeft,
                                    right: box.maxWidth * (1 - _frameLeft - _frameWidth),
                                    top: box.maxHeight * _frameTop - 34,
                                    child: Text(
                                      s.t('Fill the frame with the label', 'ដាក់ស្លាកឲ្យពេញស៊ុម'),
                                      textAlign: TextAlign.center,
                                      style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w700, fontSize: 15, shadows: [Shadow(blurRadius: 4)]),
                                    ),
                                  ),
                                  if (_focusAt != null)
                                    Positioned(
                                      left: _focusAt!.dx - 30,
                                      top: _focusAt!.dy - 30,
                                      child: Container(
                                        width: 60,
                                        height: 60,
                                        decoration: BoxDecoration(border: Border.all(color: NexoraColors.warning, width: 2), borderRadius: BorderRadius.circular(8)),
                                      ),
                                    ),
                                  if (_busy) const ColoredBox(color: Color(0x88000000), child: Center(child: CircularProgressIndicator(color: Colors.white))),
                                ],
                              ),
                            ),
                          ),
                        ),
                      ),
                    ),
                    SafeArea(
                      top: false,
                      child: Padding(
                        padding: const EdgeInsets.fromLTRB(24, 14, 24, 18),
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text(
                              s.t('Hold steady, good light, no glare. Tap the picture to focus. The barcode is read too.',
                                  'កាន់ឲ្យនឹង ពន្លឺល្អ គ្មានចាំងពន្លឺ។ ចុចលើរូបដើម្បីផ្តោត។ បាកូដក៏ត្រូវអានដែរ។'),
                              textAlign: TextAlign.center,
                              style: const TextStyle(color: Colors.white70, fontSize: 12.5),
                            ),
                            const SizedBox(height: 14),
                            GestureDetector(
                              key: const Key('label-shutter'),
                              onTap: _shoot,
                              child: Container(
                                width: 76,
                                height: 76,
                                decoration: BoxDecoration(shape: BoxShape.circle, border: Border.all(color: Colors.white, width: 4)),
                                padding: const EdgeInsets.all(5),
                                child: Container(
                                  decoration: BoxDecoration(shape: BoxShape.circle, color: _busy ? Colors.white38 : Colors.white),
                                  child: const Icon(Icons.document_scanner_outlined, color: Colors.black87, size: 30),
                                ),
                              ),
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

class _FramePainter extends CustomPainter {
  const _FramePainter();

  @override
  void paint(Canvas canvas, Size size) {
    final r = Rect.fromLTWH(size.width * _frameLeft, size.height * _frameTop, size.width * _frameWidth, size.height * _frameHeight);
    final rr = RRect.fromRectAndRadius(r, const Radius.circular(16));
    final shade = Path()
      ..addRect(Offset.zero & size)
      ..addRRect(rr)
      ..fillType = PathFillType.evenOdd;
    canvas.drawPath(shade, Paint()..color = const Color(0x99000000));
    canvas.drawRRect(rr, Paint()
      ..color = Colors.white
      ..style = PaintingStyle.stroke
      ..strokeWidth = 3);
  }

  @override
  bool shouldRepaint(covariant CustomPainter oldDelegate) => false;
}
