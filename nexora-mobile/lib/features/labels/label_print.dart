import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/theme/app_theme.dart';
import '../../core/widgets/pdf_view.dart';

/// Print sheets for labels: product price tags (with sale price), parcel labels for delivery orders, and table QR
/// cards. Each makes a PDF on the server and opens it with the phone's print / share screen.

class _Choice<T> {
  final T value;
  final String label;
  final String? hint;
  const _Choice(this.value, this.label, [this.hint]);
}

Widget _choiceChips<T>(List<_Choice<T>> items, T selected, ValueChanged<T> onPick, String keyPrefix) => Wrap(
      spacing: 8,
      runSpacing: 8,
      children: [
        for (final c in items)
          ChoiceChip(
            key: Key('$keyPrefix-${c.value}'),
            label: Text(c.label),
            selected: c.value == selected,
            onSelected: (_) => onPick(c.value),
          ),
      ],
    );

/// Price tags for the given products: name, price, barcode or QR. Products on sale show the sale price in red with
/// the old price crossed out and a SALE tag.
Future<void> printProductLabels(BuildContext context, WidgetRef ref, {required List<String> productIds, String? title}) async {
  final s = AppStrings.of(ref);
  var paper = 'THERMAL_50X30';
  var mode = 'BARCODE';
  var copies = 1;
  var showPrice = true;
  final go = await showModalBottomSheet<bool>(
    context: context,
    isScrollControlled: true,
    showDragHandle: true,
    builder: (ctx) => StatefulBuilder(
      builder: (ctx, set) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(20, 0, 20, 20),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(s.t('Print price labels', 'បោះពុម្ពស្លាកតម្លៃ'), style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
              const SizedBox(height: 14),
              Text(s.t('Paper', 'ក្រដាស'), style: const TextStyle(fontWeight: FontWeight.w700)),
              const SizedBox(height: 6),
              _choiceChips(
                [
                  _Choice('THERMAL_50X30', s.t('Label printer 50×30 mm', 'ម៉ាស៊ីនស្លាក 50×30')),
                  _Choice('A4_SHEET', s.t('A4 sticker sheet (24)', 'ក្រដាសស្ទីគ័រ A4 (24)')),
                ],
                paper,
                (v) => set(() => paper = v),
                'label-paper',
              ),
              const SizedBox(height: 14),
              Text(s.t('Code', 'កូដ'), style: const TextStyle(fontWeight: FontWeight.w700)),
              const SizedBox(height: 6),
              _choiceChips(
                [
                  _Choice('BARCODE', s.t('Barcode', 'បាកូដ')),
                  _Choice('QR', 'QR'),
                  _Choice('BOTH', s.t('Both', 'ទាំងពីរ')),
                ],
                mode,
                (v) => set(() => mode = v),
                'label-mode',
              ),
              const SizedBox(height: 10),
              SwitchListTile(
                contentPadding: EdgeInsets.zero,
                value: showPrice,
                onChanged: (v) => set(() => showPrice = v),
                title: Text(s.t('Show price (sale price when discounted)', 'បង្ហាញតម្លៃ (តម្លៃបញ្ចុះពេលមានបញ្ចុះ)')),
              ),
              Row(
                children: [
                  Expanded(child: Text(s.t('Copies of each', 'ចំនួនច្បាប់'), style: const TextStyle(fontWeight: FontWeight.w700))),
                  IconButton(onPressed: copies > 1 ? () => set(() => copies--) : null, icon: const Icon(Icons.remove_circle_outline)),
                  Text('$copies', key: const Key('label-copies'), style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
                  IconButton(onPressed: copies < 120 ? () => set(() => copies++) : null, icon: const Icon(Icons.add_circle_outline)),
                ],
              ),
              const SizedBox(height: 12),
              SizedBox(
                width: double.infinity,
                child: FilledButton.icon(
                  key: const Key('label-print'),
                  onPressed: () => Navigator.pop(ctx, true),
                  icon: const Icon(Icons.print_outlined),
                  label: Text(s.t('Make labels', 'បង្កើតស្លាក')),
                ),
              ),
            ],
          ),
        ),
      ),
    ),
  );
  if (go != true || !context.mounted) return;
  await openPdf(
    context,
    title: title ?? s.t('Price labels', 'ស្លាកតម្លៃ'),
    path: '/commerce/products/labels/pdf',
    fileName: 'price-labels',
    body: {
      'paper': paper,
      'mode': mode,
      'showPrice': showPrice,
      'salePrice': true,
      'items': [for (final id in productIds) {'productId': id, 'copies': copies}],
    },
  );
}

/// A label for the order's package: from, to (name, phone, address), cash to collect or PAID, and the order QR.
Future<void> printParcelLabels(BuildContext context, WidgetRef ref, {required List<String> orderIds, required String title}) async {
  final s = AppStrings.of(ref);
  final paper = await showModalBottomSheet<String>(
    context: context,
    showDragHandle: true,
    builder: (ctx) => SafeArea(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          ListTile(title: Text(s.t('Parcel label size', 'ទំហំស្លាកកញ្ចប់'), style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 17))),
          ListTile(
            key: const Key('parcel-LABEL_100X150'),
            leading: const Icon(Icons.local_shipping_outlined, color: NexoraColors.primaryBlue),
            title: Text(s.t('Label printer 100×150 mm', 'ម៉ាស៊ីនស្លាក 100×150')),
            subtitle: Text(s.t('Standard shipping label', 'ស្លាកដឹកជញ្ជូនស្តង់ដារ')),
            onTap: () => Navigator.pop(ctx, 'LABEL_100X150'),
          ),
          ListTile(
            key: const Key('parcel-A6'),
            leading: const Icon(Icons.crop_portrait),
            title: const Text('A6'),
            onTap: () => Navigator.pop(ctx, 'A6'),
          ),
          ListTile(
            key: const Key('parcel-A4_4UP'),
            leading: const Icon(Icons.grid_view),
            title: Text(s.t('A4 paper, 4 per page', 'ក្រដាស A4 ៤ ក្នុងមួយទំព័រ')),
            onTap: () => Navigator.pop(ctx, 'A4_4UP'),
          ),
        ],
      ),
    ),
  );
  if (paper == null || !context.mounted) return;
  await openPdf(
    context,
    title: title,
    path: '/commerce/parcel-labels/pdf',
    fileName: 'parcel-label',
    body: {'paper': paper, 'orderIds': orderIds},
  );
}

/// Table QR cards to stand on tables (all active tables when no ids are given).
Future<void> printTableCards(BuildContext context, WidgetRef ref, {List<String>? tableIds}) async {
  final s = AppStrings.of(ref);
  final paper = await showModalBottomSheet<String>(
    context: context,
    showDragHandle: true,
    builder: (ctx) => SafeArea(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          ListTile(title: Text(s.t('Table QR cards', 'កាត QR តុ'), style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 17))),
          ListTile(
            key: const Key('table-cards-A6'),
            leading: const Icon(Icons.crop_portrait),
            title: Text(s.t('A6 stand card (one per page)', 'កាត A6 (មួយក្នុងមួយទំព័រ)')),
            onTap: () => Navigator.pop(ctx, 'A6'),
          ),
          ListTile(
            key: const Key('table-cards-A4_4UP'),
            leading: const Icon(Icons.grid_view),
            title: Text(s.t('A4 paper, 4 per page', 'ក្រដាស A4 ៤ ក្នុងមួយទំព័រ')),
            onTap: () => Navigator.pop(ctx, 'A4_4UP'),
          ),
        ],
      ),
    ),
  );
  if (paper == null || !context.mounted) return;
  await openPdf(
    context,
    title: s.t('Table QR cards', 'កាត QR តុ'),
    path: '/commerce/tables/labels/pdf',
    fileName: 'table-qr',
    body: {'paper': paper, 'tableIds': ?tableIds},
  );
}

/// Kitchen ticket for the cook: table number, what to make and the customer's notes (no prices, no address).
/// [round] prints one round; otherwise the sheet asks for "not served yet" or "whole order" and the paper width.
Future<void> printKitchenTicket(BuildContext context, WidgetRef ref, {required String orderId, required String orderNumber, int? round}) async {
  final s = AppStrings.of(ref);
  var scope = round != null ? 'ROUND' : 'UNSERVED';
  var paper = 'RECEIPT_80';
  final ok = await showModalBottomSheet<bool>(
    context: context,
    showDragHandle: true,
    builder: (ctx) => StatefulBuilder(
      builder: (ctx, setSheet) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(s.t('Kitchen ticket', 'សំបុត្រផ្ទះបាយ'), style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 17)),
              const SizedBox(height: 4),
              Text(s.t('For the cook: table, items and notes. No prices.', 'សម្រាប់ចុងភៅ៖ តុ មុខម្ហូប និងចំណាំ។ គ្មានតម្លៃ។'), style: const TextStyle(color: NexoraColors.mutedText)),
              const SizedBox(height: 14),
              Text(s.t('What to print', 'បោះពុម្ពអ្វី'), style: const TextStyle(fontWeight: FontWeight.w700)),
              const SizedBox(height: 8),
              _choiceChips<String>([
                if (round != null) _Choice('ROUND', '${s.t('Round', 'លើកទី')} $round'),
                _Choice('UNSERVED', s.t('Not served yet', 'មិនទាន់បម្រើ')),
                _Choice('ALL', s.t('Whole order', 'ទាំងអស់')),
              ], scope, (v) => setSheet(() => scope = v), 'kitchen-scope'),
              const SizedBox(height: 14),
              Text(s.t('Paper', 'ក្រដាស'), style: const TextStyle(fontWeight: FontWeight.w700)),
              const SizedBox(height: 8),
              _choiceChips<String>([
                _Choice('RECEIPT_80', s.t('Receipt 80 mm', 'បង្កាន់ដៃ 80 mm')),
                _Choice('RECEIPT_58', s.t('Receipt 58 mm', 'បង្កាន់ដៃ 58 mm')),
                const _Choice('A6', 'A6'),
              ], paper, (v) => setSheet(() => paper = v), 'kitchen-paper'),
              const SizedBox(height: 18),
              SizedBox(
                width: double.infinity,
                child: FilledButton.icon(
                  key: const Key('kitchen-print'),
                  onPressed: () => Navigator.pop(ctx, true),
                  icon: const Icon(Icons.print_outlined),
                  label: Text(s.t('Print', 'បោះពុម្ព')),
                ),
              ),
            ],
          ),
        ),
      ),
    ),
  );
  if (ok != true || !context.mounted) return;
  await openPdf(
    context,
    title: '${s.t('Kitchen', 'ផ្ទះបាយ')} $orderNumber',
    path: '/commerce/kitchen-tickets/pdf',
    fileName: 'kitchen-$orderNumber',
    body: {
      'orderId': orderId,
      'paper': paper,
      if (scope == 'ROUND') 'round': round else 'scope': scope,
    },
  );
}
