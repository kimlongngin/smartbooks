import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';
import 'package:pdf/pdf.dart';
import 'package:pdf/widgets.dart' as pw;
import 'package:printing/printing.dart';
import '../../../core/l10n/app_strings.dart';
import '../../../core/widgets/pdf_view.dart';
import '../../../core/widgets/ui.dart';
import '../../auth/presentation/auth_provider.dart';
import '../data/cart.dart';

/// Thermal-style "Invoice POS" modal matching the POS receipt template,
/// complete with Company header, itemized lines, dotted dividers, PAID BY summary,
/// Queue No., barcode, and 1-tap Print (server PDF or local 80mm thermal PDF).
Future<bool?> showInvoicePosDialog(
  BuildContext context,
  WidgetRef ref, {
  required Map<String, dynamic> order,
  required Cart soldCart,
  required double change,
  required String? paymentMethod,
  required double? tendered,
  required int queueNo,
  String? docId,
}) {
  return showDialog<bool>(
    context: context,
    barrierDismissible: false,
    builder: (ctx) => _InvoicePosDialog(
      order: order,
      soldCart: soldCart,
      change: change,
      paymentMethod: paymentMethod,
      tendered: tendered,
      queueNo: queueNo,
      docId: docId,
    ),
  );
}

class _InvoicePosDialog extends ConsumerWidget {
  final Map<String, dynamic> order;
  final Cart soldCart;
  final double change;
  final String? paymentMethod;
  final double? tendered;
  final int queueNo;
  final String? docId;

  const _InvoicePosDialog({
    required this.order,
    required this.soldCart,
    required this.change,
    required this.paymentMethod,
    required this.tendered,
    required this.queueNo,
    this.docId,
  });

  String _methodLabel(String? m, AppStrings s) => switch ((m ?? '').toUpperCase()) {
        'CASH' => s.t('Cash', 'សាច់ប្រាក់'),
        'KHQR' => 'KHQR',
        'BANK_TRANSFER' => s.t('Bank Transfer', 'ផ្ទេរតាមធនាគារ'),
        'CARD' => s.t('Card', 'កាត'),
        _ => s.t('Unpaid', 'មិនទាន់បង់'),
      };

  Future<Uint8List> _buildThermalPdf({
    required String companyName,
    required String dateStr,
    required String email,
    required String customer,
    required String orderNumber,
    required String currency,
    required double totalAmount,
    required double discount,
    required double tax,
    required double shipping,
    required double grandTotal,
    required double paidAmount,
    required String paidBy,
  }) async {
    final doc = pw.Document();
    const pageFormat = PdfPageFormat(80 * PdfPageFormat.mm, double.infinity, marginAll: 5 * PdfPageFormat.mm);
    final fmt = (double v) => fmtMoney(v, currency);

    doc.addPage(
      pw.Page(
        pageFormat: pageFormat,
        build: (_) => pw.Column(
          crossAxisAlignment: pw.CrossAxisAlignment.stretch,
          children: [
            pw.Center(
              child: pw.Text(companyName, style: pw.TextStyle(fontSize: 13, fontWeight: pw.FontWeight.bold)),
            ),
            pw.SizedBox(height: 4),
            pw.Text('Date: $dateStr', style: const pw.TextStyle(fontSize: 8.5)),
            if (email.isNotEmpty) pw.Text('Email: $email', style: const pw.TextStyle(fontSize: 8.5)),
            pw.Text('Customer: $customer', style: const pw.TextStyle(fontSize: 8.5)),
            pw.SizedBox(height: 6),
            pw.Divider(borderStyle: pw.BorderStyle.dashed, thickness: 0.6),
            for (final l in soldCart.lines) ...[
              pw.Row(
                mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
                children: [
                  pw.Expanded(
                    child: pw.Text(
                      '${l.product.name} ${l.qty} X ${fmt(l.unitPrice)}',
                      style: const pw.TextStyle(fontSize: 8.5),
                    ),
                  ),
                  pw.Text(fmt(l.total), style: const pw.TextStyle(fontSize: 8.5)),
                ],
              ),
              if (l.variant != null)
                pw.Text('  ${l.variant!.label}', style: const pw.TextStyle(fontSize: 7.5, color: PdfColors.grey700)),
              pw.SizedBox(height: 2),
            ],
            pw.Divider(borderStyle: pw.BorderStyle.dashed, thickness: 0.6),
            _pdfRow('Total Amount:', fmt(totalAmount)),
            _pdfRow('Discount:', fmt(discount)),
            if (tax > 0) _pdfRow('Tax:', fmt(tax)),
            if (shipping > 0) _pdfRow('Shipping:', fmt(shipping)),
            _pdfRow('Grand Total:', fmt(grandTotal), bold: true),
            _pdfRow('Total Paid Amount:', fmt(paidAmount), bold: true),
            if (change > 0) _pdfRow('Change:', fmt(change)),
            pw.Divider(borderStyle: pw.BorderStyle.dashed, thickness: 0.6),
            _pdfRow('PAID BY', 'PAID', bold: true),
            _pdfRow(paidBy, fmt(paidAmount)),
            pw.SizedBox(height: 8),
            pw.Center(
              child: pw.Text('Queue No.: $queueNo', style: pw.TextStyle(fontSize: 13, fontWeight: pw.FontWeight.bold)),
            ),
            pw.SizedBox(height: 3),
            pw.Center(child: pw.Text('Thanks for order', style: const pw.TextStyle(fontSize: 8.5))),
            pw.SizedBox(height: 6),
            pw.Center(
              child: pw.BarcodeWidget(
                barcode: pw.Barcode.code128(),
                data: orderNumber.isNotEmpty ? orderNumber : 'POS',
                width: 120,
                height: 28,
                drawText: true,
                textStyle: const pw.TextStyle(fontSize: 8),
              ),
            ),
          ],
        ),
      ),
    );
    return doc.save();
  }

  pw.Widget _pdfRow(String l, String r, {bool bold = false}) => pw.Padding(
        padding: const pw.EdgeInsets.symmetric(vertical: 1),
        child: pw.Row(
          mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
          children: [
            pw.Text(l, style: pw.TextStyle(fontSize: 8.5, fontWeight: bold ? pw.FontWeight.bold : pw.FontWeight.normal)),
            pw.Text(r, style: pw.TextStyle(fontSize: 8.5, fontWeight: bold ? pw.FontWeight.bold : pw.FontWeight.normal)),
          ],
        ),
      );

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final boot = ref.watch(authProvider).bootstrap;
    final companyName = boot?.activeCompany?.name ?? 'AutoBooks';
    final email = boot?.user.email ?? '';
    final currency = order.str('currency', soldCart.currency);
    final orderNumber = order.str('orderNumber', 'SA_${DateTime.now().millisecondsSinceEpoch % 1000000}');
    final customer = order.strOrNull('customerName') ??
        (soldCart.customerName.trim().isNotEmpty ? soldCart.customerName.trim() : 'walk-in-customer');
    final dateStr = DateFormat('yyyy-MM-dd hh:mm a').format(DateTime.now());
    final totalAmount = soldCart.subtotal;
    final discount = order.dbl('discountAmount') > 0 ? order.dbl('discountAmount') : soldCart.discountAmount;
    final tax = order.dbl('taxAmount') > 0 ? order.dbl('taxAmount') : soldCart.tax;
    final shipping = soldCart.shipping;
    final grandTotal = order.dbl('grandTotal') > 0 ? order.dbl('grandTotal') : soldCart.total;
    final paidAmount = tendered ?? (order.dbl('paidAmount') > 0 ? order.dbl('paidAmount') : grandTotal);
    final paidBy = _methodLabel(paymentMethod, s);
    final paid = order.str('paymentStatus') == 'PAID' || (paymentMethod != null && paidAmount >= grandTotal);

    return Dialog(
      backgroundColor: Colors.white,
      surfaceTintColor: Colors.white,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18)),
      insetPadding: const EdgeInsets.symmetric(horizontal: 20, vertical: 24),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 380),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            // Top bar: "Invoice POS" + Close X
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 14, 10, 6),
              child: Row(
                children: [
                  Expanded(
                    child: Text(
                      s.t('Invoice POS', 'វិក្កយបត្រ POS'),
                      style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: Color(0xFF1E293B)),
                    ),
                  ),
                  IconButton(
                    tooltip: s.t('Close', 'បិទ'),
                    onPressed: () => Navigator.pop(context, false),
                    icon: const Icon(Icons.close_rounded, color: Color(0xFF64748B), size: 20),
                  ),
                ],
              ),
            ),
            Flexible(
              child: SingleChildScrollView(
                padding: const EdgeInsets.fromLTRB(22, 4, 22, 16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    // Company Logo Circle + Name
                    Center(
                      child: Container(
                        width: 62,
                        height: 62,
                        decoration: BoxDecoration(
                          shape: BoxShape.circle,
                          gradient: const LinearGradient(
                            colors: [Color(0xFF2563EB), Color(0xFF4F46E5)],
                            begin: Alignment.topLeft,
                            end: Alignment.bottomRight,
                          ),
                          boxShadow: [BoxShadow(color: const Color(0xFF2563EB).withValues(alpha: 0.25), blurRadius: 12, offset: const Offset(0, 4))],
                        ),
                        child: const Icon(Icons.storefront_rounded, color: Colors.white, size: 30),
                      ),
                    ),
                    const SizedBox(height: 10),
                    Text(
                      companyName,
                      textAlign: TextAlign.center,
                      style: const TextStyle(fontSize: 19, fontWeight: FontWeight.w900, color: Color(0xFF0F172A)),
                    ),
                    const SizedBox(height: 12),
                    _metaLine('Date:', dateStr),
                    if (email.isNotEmpty) _metaLine('Email:', email),
                    _metaLine('Customer:', customer),
                    const SizedBox(height: 12),
                    // Line items
                    for (final l in soldCart.lines) ...[
                      Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  '${l.product.displayName(s.isKm)}  ${l.qty} X ${fmtMoney(l.unitPrice, currency)}',
                                  style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: Color(0xFF0F172A)),
                                ),
                                if (l.variant != null)
                                  Text(
                                    l.variant!.label,
                                    style: const TextStyle(fontSize: 11.5, color: Color(0xFF64748B)),
                                  ),
                              ],
                            ),
                          ),
                          const SizedBox(width: 8),
                          Text(
                            fmtMoney(l.total, currency),
                            style: const TextStyle(
                              fontSize: 13,
                              fontWeight: FontWeight.w600,
                              color: Color(0xFF0F172A),
                              fontFeatures: [FontFeature.tabularFigures()],
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 6),
                    ],
                    const _DottedDivider(),
                    _receiptRow(s.t('Total Amount:', 'សរុបទឹកប្រាក់៖'), fmtMoney(totalAmount, currency)),
                    _receiptRow(s.t('Discount:', 'បញ្ចុះតម្លៃ៖'), fmtMoney(discount, currency)),
                    if (tax > 0) _receiptRow(s.t('Tax:', 'អាករ៖'), fmtMoney(tax, currency)),
                    if (shipping > 0) _receiptRow(s.t('Shipping:', 'ដឹកជញ្ជូន៖'), fmtMoney(shipping, currency)),
                    const _DottedDivider(),
                    _receiptRow(s.t('Grand Total:', 'សរុបរួម៖'), fmtMoney(grandTotal, currency), bold: true),
                    const _DottedDivider(),
                    _receiptRow(s.t('Total Paid Amount:', 'បានបង់សរុប៖'), fmtMoney(paidAmount, currency), bold: true),
                    if (change > 0) _receiptRow(s.t('Change:', 'លុយអាប់៖'), fmtMoney(change, currency), valueColor: const Color(0xFF10B981)),
                    const _DottedDivider(),
                    Padding(
                      padding: const EdgeInsets.symmetric(vertical: 4),
                      child: Row(
                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                        children: [
                          Text(s.t('PAID BY', 'បង់តាម'), style: const TextStyle(fontSize: 11.5, fontWeight: FontWeight.w700, color: Color(0xFF64748B))),
                          Text(paid ? s.t('PAID', 'បានបង់') : s.t('DUE', 'ជំពាក់'), style: const TextStyle(fontSize: 11.5, fontWeight: FontWeight.w700, color: Color(0xFF64748B))),
                        ],
                      ),
                    ),
                    Padding(
                      padding: const EdgeInsets.symmetric(vertical: 4),
                      child: Row(
                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                        children: [
                          Text(paidBy, style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: Color(0xFF0F172A))),
                          Text(
                            fmtMoney(paidAmount, currency),
                            style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: Color(0xFF0F172A), fontFeatures: [FontFeature.tabularFigures()]),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(height: 12),
                    Text(
                      '${s.t('Queue No.:', 'លេខរង់ចាំ៖')} $queueNo',
                      textAlign: TextAlign.center,
                      style: const TextStyle(fontSize: 21, fontWeight: FontWeight.w900, color: Color(0xFF0F172A)),
                    ),
                    const SizedBox(height: 4),
                    Text(
                      s.t('Thanks for order', 'សូមអរគុណសម្រាប់ការបញ្ជាទិញ'),
                      textAlign: TextAlign.center,
                      style: const TextStyle(fontSize: 12.5, color: Color(0xFF475569)),
                    ),
                    const SizedBox(height: 10),
                    // Crisp Barcode graphic + Order Number
                    Center(child: _BarcodeGraphic(code: orderNumber)),
                    const SizedBox(height: 18),
                    // Print & Close buttons (matching Screenshot 2)
                    Row(
                      mainAxisAlignment: MainAxisAlignment.center,
                      children: [
                        FilledButton(
                          key: const Key('pos-print'),
                          style: FilledButton.styleFrom(
                            backgroundColor: const Color(0xFF6366F1),
                            foregroundColor: Colors.white,
                            minimumSize: const Size(98, 42),
                            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
                          ),
                          onPressed: () async {
                            if (docId != null && docId!.isNotEmpty) {
                              await openPdf(
                                context,
                                title: '${s.t('Invoice POS', 'វិក្កយបត្រ POS')} $orderNumber',
                                path: '/documents/documents/$docId/pdf',
                                fileName: 'POS-$orderNumber',
                              );
                            } else {
                              await Printing.layoutPdf(
                                name: 'POS-$orderNumber',
                                onLayout: (_) => _buildThermalPdf(
                                  companyName: companyName,
                                  dateStr: dateStr,
                                  email: email,
                                  customer: customer,
                                  orderNumber: orderNumber,
                                  currency: currency,
                                  totalAmount: totalAmount,
                                  discount: discount,
                                  tax: tax,
                                  shipping: shipping,
                                  grandTotal: grandTotal,
                                  paidAmount: paidAmount,
                                  paidBy: paidBy,
                                ),
                              );
                            }
                          },
                          child: Text(s.t('Print', 'បោះពុម្ព'), style: const TextStyle(fontWeight: FontWeight.w700)),
                        ),
                        const SizedBox(width: 10),
                        FilledButton(
                          style: FilledButton.styleFrom(
                            backgroundColor: const Color(0xFF94A3B8),
                            foregroundColor: Colors.white,
                            minimumSize: const Size(98, 42),
                            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
                          ),
                          onPressed: () => Navigator.pop(context, false),
                          child: Text(s.t('Close', 'បិទ'), style: const TextStyle(fontWeight: FontWeight.w700)),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _metaLine(String label, String value) => Padding(
        padding: const EdgeInsets.only(bottom: 3),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text('$label ', style: const TextStyle(fontSize: 12.5, color: Color(0xFF475569), fontWeight: FontWeight.w500)),
            Expanded(child: Text(value, style: const TextStyle(fontSize: 12.5, color: Color(0xFF0F172A)))),
          ],
        ),
      );

  Widget _receiptRow(String label, String value, {bool bold = false, Color? valueColor}) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 2.5),
        child: Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            Text(
              label,
              style: TextStyle(fontSize: 13, fontWeight: bold ? FontWeight.w700 : FontWeight.w500, color: const Color(0xFF0F172A)),
            ),
            Text(
              value,
              style: TextStyle(
                fontSize: 13,
                fontWeight: bold ? FontWeight.w800 : FontWeight.w600,
                color: valueColor ?? const Color(0xFF0F172A),
                fontFeatures: const [FontFeature.tabularFigures()],
              ),
            ),
          ],
        ),
      );
}

class _DottedDivider extends StatelessWidget {
  const _DottedDivider();

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 5),
      child: LayoutBuilder(
        builder: (_, constraints) {
          final count = (constraints.maxWidth / 5.5).floor().clamp(10, 80);
          return Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: List.generate(
              count,
              (_) => const SizedBox(
                width: 2.5,
                height: 1.5,
                child: DecoratedBox(decoration: BoxDecoration(color: Color(0xFF334155))),
              ),
            ),
          );
        },
      ),
    );
  }
}

class _BarcodeGraphic extends StatelessWidget {
  final String code;
  const _BarcodeGraphic({required this.code});

  @override
  Widget build(BuildContext context) {
    final hash = code.codeUnits.fold<int>(17, (acc, c) => (acc * 31 + c) & 0x7fffffff);
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        SizedBox(
          height: 36,
          width: 148,
          child: Row(
            mainAxisAlignment: MainAxisAlignment.center,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              for (var i = 0; i < 36; i++) ...[
                Container(
                  width: ((hash >> (i % 24)) & 1) == 1 ? 2.4 : 1.2,
                  color: const Color(0xFF0F172A),
                ),
                SizedBox(width: ((hash >> ((i + 5) % 24)) & 1) == 1 ? 2.2 : 1.3),
              ],
            ],
          ),
        ),
        const SizedBox(height: 4),
        Text(
          code,
          style: const TextStyle(fontSize: 11.5, letterSpacing: 1.1, fontWeight: FontWeight.w600, color: Color(0xFF334155)),
        ),
      ],
    );
  }
}
