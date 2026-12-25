import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../core/l10n/app_strings.dart';
import '../../../core/network/api_client.dart';
import '../../../core/theme/app_theme.dart';
import '../../../core/widgets/ui.dart';
import '../../auth/presentation/auth_provider.dart';

/// The company's GDT tax setting (same as the web Tax page):
///  - VAT     every sale charges VAT
///  - NO_VAT  not VAT-registered: no VAT on sales, VAT on bills is part of the cost
///  - BOTH    each sale chooses "With VAT" or "No VAT"
class TaxModeInfo {
  final String mode;
  final double defaultVatRate;
  const TaxModeInfo(this.mode, this.defaultVatRate);
  bool get noVat => mode == 'NO_VAT';
  bool get both => mode == 'BOTH';
}

/// { mode, defaultVatRate }
final taxModeProvider = FutureProvider<TaxModeInfo>((ref) async {
  final r = await scopedApi(ref).getJson('/commerce/tax-mode');
  final mode = r['mode']?.toString() ?? 'VAT';
  return TaxModeInfo(mode, (r['defaultVatRate'] as num?)?.toDouble() ?? 10);
});

/// Owners and admins may change the tax setting.
bool canChangeTaxMode(WidgetRef ref) {
  final role = ref.watch(authProvider.select((a) => a.bootstrap?.permissions.role ?? ''));
  return role == 'OWNER' || role == 'ADMIN';
}

String taxModeLabel(AppStrings s, String mode) => switch (mode) {
      'NO_VAT' => s.t('No VAT (not VAT-registered)', 'គ្មានអតប (មិនបានចុះបញ្ជីអតប)'),
      'BOTH' => s.t('Both — choose on each sale', 'ទាំងពីរ — ជ្រើសលើការលក់នីមួយៗ'),
      _ => s.t('Charges VAT (VAT-registered)', 'គិតអតប (ចុះបញ្ជីអតប)'),
    };

/// Bottom sheet: "Does your company charge VAT?" with the three choices.
Future<void> showTaxModeSheet(BuildContext context, WidgetRef ref) {
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    showDragHandle: true,
    builder: (_) => const _TaxModeSheet(),
  );
}

class _TaxModeSheet extends ConsumerStatefulWidget {
  const _TaxModeSheet();

  @override
  ConsumerState<_TaxModeSheet> createState() => _TaxModeSheetState();
}

class _TaxModeSheetState extends ConsumerState<_TaxModeSheet> {
  bool _saving = false;

  Future<void> _choose(String mode) async {
    final s = AppStrings.of(ref);
    setState(() => _saving = true);
    try {
      await ref.read(apiClientProvider).putJson('/accounting/settings', data: {'taxMode': mode});
      ref.invalidate(taxModeProvider);
      if (mounted) {
        showSnack(context, s.t('Tax setting saved', 'បានរក្សាទុកការកំណត់ពន្ធ'));
        Navigator.pop(context);
      }
    } catch (e) {
      if (mounted) showSnack(context, e.toString(), error: true);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final current = ref.watch(taxModeProvider).valueOrNull?.mode;
    final canChange = canChangeTaxMode(ref);
    final options = [
      (
        'VAT',
        Icons.verified_outlined,
        s.t('Yes — VAT-registered', 'បាទ/ចាស — ចុះបញ្ជីអតប'),
        s.t('Every sale charges VAT (10%). VAT on supplier bills is claimed back.', 'ការលក់ទាំងអស់គិតអតប ១០%។ អតបលើវិក្កយបត្រទិញអាចកាត់កងបាន។'),
      ),
      (
        'NO_VAT',
        Icons.block,
        s.t('No — not VAT-registered', 'ទេ — មិនបានចុះបញ្ជីអតប'),
        s.t('Sales have no VAT. VAT paid on bills becomes part of the cost.', 'ការលក់មិនគិតអតប។ អតបលើវិក្កយបត្រទិញរាប់ជាថ្លៃដើម។'),
      ),
      (
        'BOTH',
        Icons.call_split,
        s.t('Both — choose on each sale', 'ទាំងពីរ — ជ្រើសលើការលក់នីមួយៗ'),
        s.t('Each sale picks "With VAT" or "No VAT". Only VAT sales count in the VAT return.', 'ការលក់នីមួយៗជ្រើស «មានអតប» ឬ «គ្មានអតប»។ មានតែការលក់មានអតបទេដែលរាប់ក្នុងប្រកាសអតប។'),
      ),
    ];
    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(s.t('Does your company charge VAT?', 'តើក្រុមហ៊ុនគិតអតបដែរឬទេ?'), style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700)),
            const SizedBox(height: 4),
            Text(
              canChange
                  ? s.t('Match your GDT registration. Sales, bills and the tax return follow it.', 'កំណត់តាមការចុះបញ្ជីជាមួយ អពដ។ ការលក់ វិក្កយបត្រទិញ និងប្រកាសពន្ធនឹងធ្វើតាម។')
                  : s.t('Only the owner or an admin can change this.', 'មានតែម្ចាស់ ឬអ្នកគ្រប់គ្រងទេដែលអាចប្តូរបាន។'),
              style: const TextStyle(color: NexoraColors.mutedText),
            ),
            const SizedBox(height: 12),
            for (final o in options)
              Card(
                margin: const EdgeInsets.only(bottom: 8),
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(14),
                  side: BorderSide(color: current == o.$1 ? NexoraColors.primaryBlue : Colors.transparent, width: 2),
                ),
                child: ListTile(
                  key: Key('tax-mode-${o.$1}'),
                  leading: Icon(o.$2, color: NexoraColors.primaryBlue),
                  title: Text(o.$3, style: const TextStyle(fontWeight: FontWeight.w600)),
                  subtitle: Text(o.$4),
                  trailing: Icon(current == o.$1 ? Icons.radio_button_checked : Icons.radio_button_unchecked,
                      color: current == o.$1 ? NexoraColors.primaryBlue : NexoraColors.mutedText),
                  onTap: !canChange || _saving || current == o.$1 ? null : () => _choose(o.$1),
                ),
              ),
            if (_saving) const LinearProgressIndicator(),
          ],
        ),
      ),
    );
  }
}
