import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:printing/printing.dart';
import '../l10n/app_strings.dart';
import '../network/api_client.dart';
import 'ui.dart';

/// Opens a PDF from the server (invoice, receipt, payslip, report) with Print and Share buttons.
Future<void> openPdf(
  BuildContext context, {
  required String title,
  required String path,
  Map<String, dynamic>? query,
  String? fileName,

  /// When given, the PDF is made by POSTing this (label sheets, table QR cards).
  Map<String, dynamic>? body,
}) {
  return Navigator.of(context, rootNavigator: true).push(
    MaterialPageRoute(builder: (_) => PdfScreen(title: title, path: path, query: query, fileName: fileName, body: body)),
  );
}

class PdfScreen extends ConsumerStatefulWidget {
  final String title;
  final String path;
  final Map<String, dynamic>? query;
  final String? fileName;
  final Map<String, dynamic>? body;
  const PdfScreen({super.key, required this.title, required this.path, this.query, this.fileName, this.body});

  @override
  ConsumerState<PdfScreen> createState() => _PdfScreenState();
}

class _PdfScreenState extends ConsumerState<PdfScreen> {
  late Future<Uint8List> _pdf = _load();

  Future<Uint8List> _load() {
    final api = ref.read(apiClientProvider);
    return widget.body != null ? api.postBytes(widget.path, data: widget.body) : api.getBytes(widget.path, queryParameters: widget.query);
  }

  String get _fileName {
    final raw = (widget.fileName ?? widget.title).replaceAll(RegExp(r'[^A-Za-z0-9._-]+'), '-');
    return raw.toLowerCase().endsWith('.pdf') ? raw : '$raw.pdf';
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    return Scaffold(
      appBar: AppBar(title: Text(widget.title)),
      body: FutureBuilder<Uint8List>(
        future: _pdf,
        builder: (context, snap) {
          if (snap.hasError) {
            return ErrorState(error: snap.error!, onRetry: () => setState(() => _pdf = _load()));
          }
          if (!snap.hasData) return const Center(child: CircularProgressIndicator());
          final bytes = snap.data!;
          return PdfPreview(
            build: (_) async => bytes,
            pdfFileName: _fileName,
            canChangePageFormat: false,
            canChangeOrientation: false,
            canDebug: false,
            allowPrinting: true,
            allowSharing: true,
            loadingWidget: const Center(child: CircularProgressIndicator()),
            onError: (context, error) => Center(child: Text(s.t('Could not show this file.', 'មិនអាចបង្ហាញឯកសារនេះបាន។'))),
          );
        },
      ),
    );
  }
}
