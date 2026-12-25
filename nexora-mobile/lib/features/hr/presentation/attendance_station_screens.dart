import 'dart:async';
import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../../core/l10n/app_strings.dart';
import '../../../core/network/api_client.dart';
import '../../../core/theme/app_theme.dart';
import '../../../core/widgets/ui.dart';
import '../../auth/presentation/auth_provider.dart';

/// QR attendance for owners: stations (the QR staff scan at the door), the "QR only" rule, the door-screen link,
/// and a full-screen station view so a spare phone or tablet can stand at the door.

final attendanceStationsProvider =
    FutureProvider.autoDispose<Map<String, dynamic>>((ref) => scopedApi(ref).getJson('/ess/admin/qr-sessions'));

class AttendanceStationsScreen extends ConsumerWidget {
  const AttendanceStationsScreen({super.key});

  Future<void> _create(BuildContext context, WidgetRef ref) async {
    final s = AppStrings.of(ref);
    final label = TextEditingController(text: s.t('Front door', 'មាត់ទ្វារមុខ'));
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(s.t('New attendance station', 'ស្ថានីយវត្តមានថ្មី')),
        content: TextField(
          key: const Key('station-name'),
          controller: label,
          autofocus: true,
          maxLength: 120,
          decoration: InputDecoration(labelText: s.t('Where is it? (e.g. Front door)', 'នៅឯណា? (ឧ. មាត់ទ្វារមុខ)')),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(s.t('Cancel', 'បោះបង់'))),
          FilledButton(
            key: const Key('station-create'),
            style: FilledButton.styleFrom(minimumSize: const Size(96, 42)),
            onPressed: () => Navigator.pop(ctx, label.text.trim().length >= 2),
            child: Text(s.t('Create', 'បង្កើត')),
          ),
        ],
      ),
    );
    if (ok != true || !context.mounted) return;
    final done = await runAction(
      context,
      () => ref.read(apiClientProvider).postJson('/ess/admin/qr-sessions', data: {'label': label.text.trim(), 'rotationSeconds': 60}),
      success: s.t('Station created', 'បានបង្កើតស្ថានីយ'),
    );
    if (done) ref.invalidate(attendanceStationsProvider);
  }

  Future<void> _doorLink(BuildContext context, WidgetRef ref, Map<String, dynamic> st) async {
    final s = AppStrings.of(ref);
    if (st.flag('hasDisplayLink')) {
      final ok = await confirmDialog(
        context,
        title: s.t('Make a new door-screen link?', 'បង្កើតតំណអេក្រង់ថ្មី?'),
        message: s.t('The old link stops working. Open the new one on the door screen.', 'តំណចាស់នឹងលែងដំណើរការ។'),
        confirmLabel: s.t('New link', 'តំណថ្មី'),
        cancelLabel: s.t('Cancel', 'បោះបង់'),
      );
      if (!ok || !context.mounted) return;
    }
    try {
      final res = await ref.read(apiClientProvider).postJson('/ess/admin/qr-sessions/${st.str('id')}/display-link');
      final url = res.str('url');
      await Clipboard.setData(ClipboardData(text: url));
      ref.invalidate(attendanceStationsProvider);
      if (!context.mounted) return;
      await showDialog<void>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text(s.t('Door-screen link copied', 'បានចម្លងតំណ')),
          content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(s.t('Open it in the browser of the tablet or PC at the door. It shows the QR full screen; nobody signs in there.',
                'បើកក្នុង browser នៃ tablet ឬកុំព្យូទ័រនៅមាត់ទ្វារ។ មិនចាំបាច់ចូលគណនីទេ។')),
            const SizedBox(height: 10),
            SelectableText(url, style: const TextStyle(fontSize: 12, fontFamily: 'monospace')),
            const SizedBox(height: 10),
            Text(s.t('Do not send this link to staff: with it they could check in from anywhere.', 'កុំផ្ញើតំណនេះទៅបុគ្គលិក។'),
                style: const TextStyle(color: NexoraColors.danger, fontSize: 12.5)),
          ]),
          actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: Text(s.t('OK', 'យល់ព្រម')))],
        ),
      );
    } catch (e) {
      if (context.mounted) showSnack(context, e.toString(), error: true);
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final async = ref.watch(attendanceStationsProvider);
    final api = ref.read(apiClientProvider);
    return Scaffold(
      appBar: AppBar(title: Text(s.t('QR attendance', 'វត្តមាន QR'))),
      floatingActionButton: FloatingActionButton.extended(
        key: const Key('station-add'),
        onPressed: () => _create(context, ref),
        icon: const Icon(Icons.add),
        label: Text(s.t('New station', 'ស្ថានីយថ្មី')),
      ),
      body: RefreshIndicator(
        onRefresh: () async {
          final _ = await ref.refresh(attendanceStationsProvider.future);
        },
        child: AsyncView(
          value: async,
          onRetry: () => ref.invalidate(attendanceStationsProvider),
          builder: (d) {
            final stations = d.list('stations').where((x) => x.flag('isActive')).toList();
            return ListView(
              padding: const EdgeInsets.fromLTRB(16, 12, 16, 96),
              children: [
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(14),
                    child: Text(
                      s.t('Put a screen at the door showing the station QR. Staff open AutoBooks and tap “Scan the door QR”. The code changes every minute, so a photo of it does not work later.',
                          'ដាក់អេក្រង់នៅមាត់ទ្វារបង្ហាញ QR។ បុគ្គលិកបើក AutoBooks ហើយចុច «ស្កេន QR»។ កូដប្តូររៀងរាល់នាទី ដូច្នេះរូបថតមិនអាចប្រើបានទេ។'),
                    ),
                  ),
                ),
                Card(
                  child: SwitchListTile(
                    key: const Key('station-qr-only'),
                    value: d.flag('qrOnly'),
                    onChanged: stations.isEmpty && !d.flag('qrOnly')
                        ? null
                        : (v) async {
                            final ok = await runAction(
                              context,
                              () => api.putJson('/ess/admin/attendance-settings', data: {'qrOnly': v}),
                              success: v
                                  ? s.t('Staff now check in by scanning the QR', 'បុគ្គលិកត្រូវស្កេន QR ដើម្បីចុះវត្តមាន')
                                  : s.t('The check-in button works again', 'ប៊ូតុងចុះវត្តមានដំណើរការវិញ'),
                            );
                            if (ok) ref.invalidate(attendanceStationsProvider);
                          },
                    title: Text(s.t('Staff must scan the QR', 'ត្រូវស្កេន QR ទើបចុះវត្តមានបាន'), style: const TextStyle(fontWeight: FontWeight.w700)),
                    subtitle: Text(stations.isEmpty
                        ? s.t('Create a station first', 'បង្កើតស្ថានីយជាមុនសិន')
                        : s.t('The plain check-in button stops working, so staff must be at the door', 'ប៊ូតុងចុះវត្តមានធម្មតានឹងមិនដំណើរការ')),
                  ),
                ),
                _OfficeWifiCard(data: d),
                SectionTitle(s.t('Stations', 'ស្ថានីយ')),
                if (stations.isEmpty)
                  EmptyState(
                    icon: Icons.qr_code_2,
                    title: s.t('No station yet', 'មិនទាន់មានស្ថានីយ'),
                    message: s.t('Tap “New station” to make the QR staff scan.', 'ចុច «ស្ថានីយថ្មី» ដើម្បីបង្កើត QR។'),
                  ),
                for (final st in stations)
                  Card(
                    key: Key('station-${st.str('id')}'),
                    child: Column(children: [
                      ListTile(
                        leading: const Icon(Icons.qr_code_2, color: NexoraColors.primaryBlue, size: 32),
                        title: Text(st.str('label'), style: const TextStyle(fontWeight: FontWeight.w800)),
                        subtitle: Text('${st.integer('scansToday')} ${s.t('scans in the last 24 h', 'ការស្កេនក្នុង ២៤ ម៉ោង')}'
                            '${st.flag('hasDisplayLink') ? ' · ${s.t('door screen linked', 'មានអេក្រង់មាត់ទ្វារ')}' : ''}'),
                      ),
                      OverflowBar(
                        alignment: MainAxisAlignment.end,
                        spacing: 4,
                        children: [
                          TextButton.icon(
                            onPressed: () async {
                              final ok = await confirmDialog(context,
                                  title: s.t('Switch off ${st.str('label')}?', 'បិទ ${st.str('label')}?'),
                                  message: s.t('Its QR and door link stop working.', 'QR និងតំណនឹងលែងដំណើរការ។'),
                                  confirmLabel: s.t('Switch off', 'បិទ'),
                                  cancelLabel: s.t('Cancel', 'បោះបង់'),
                                  danger: true);
                              if (!ok || !context.mounted) return;
                              final done = await runAction(context, () => api.patchJson('/ess/admin/qr-sessions/${st.str('id')}', data: {'isActive': false}));
                              if (done) ref.invalidate(attendanceStationsProvider);
                            },
                            style: TextButton.styleFrom(foregroundColor: NexoraColors.danger),
                            icon: const Icon(Icons.block, size: 18),
                            label: Text(s.t('Switch off', 'បិទ')),
                          ),
                          TextButton.icon(
                            key: Key('station-link-${st.str('id')}'),
                            onPressed: () => _doorLink(context, ref, st),
                            icon: const Icon(Icons.tablet_mac, size: 18),
                            label: Text(s.t('Door screen link', 'តំណអេក្រង់')),
                          ),
                          FilledButton.icon(
                            key: Key('station-show-${st.str('id')}'),
                            style: FilledButton.styleFrom(minimumSize: const Size(64, 40)),
                            onPressed: () => context.push('/attendance/stations/${st.str('id')}'),
                            icon: const Icon(Icons.fullscreen, size: 18),
                            label: Text(s.t('Show QR', 'បង្ហាញ QR')),
                          ),
                        ],
                      ),
                    ]),
                  ),
              ],
            );
          },
        ),
      ),
    );
  }
}

/// The station QR full screen on this phone or tablet, renewed each time it changes.
class AttendanceStationDisplayScreen extends ConsumerStatefulWidget {
  final String id;
  const AttendanceStationDisplayScreen({super.key, required this.id});

  @override
  ConsumerState<AttendanceStationDisplayScreen> createState() => _AttendanceStationDisplayScreenState();
}

class _AttendanceStationDisplayScreenState extends ConsumerState<AttendanceStationDisplayScreen> {
  Timer? _next;
  Timer? _tick;
  Uint8List? _image;
  String _label = '';
  int _left = 0;
  int _period = 60;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
    _tick = Timer.periodic(const Duration(seconds: 1), (_) {
      if (mounted) setState(() => _left = _left > 0 ? _left - 1 : 0);
    });
  }

  @override
  void dispose() {
    _next?.cancel();
    _tick?.cancel();
    super.dispose();
  }

  Future<void> _load() async {
    _next?.cancel();
    try {
      final res = await ref.read(apiClientProvider).getJson('/ess/admin/qr-sessions/${widget.id}/token');
      final dataUrl = res.str('qrDataUrl');
      final comma = dataUrl.indexOf(',');
      if (!mounted) return;
      setState(() {
        _image = comma > 0 ? base64Decode(dataUrl.substring(comma + 1)) : null;
        _label = res.str('label');
        _period = res.integer('rotationSeconds').clamp(15, 300);
        _left = res.integer('changesInSeconds');
        _error = null;
      });
      _next = Timer(Duration(seconds: _left + 1), _load);
    } on ApiException catch (e) {
      if (!mounted) return;
      setState(() => _error = e.message);
      _next = Timer(Duration(seconds: e.isNetwork ? 5 : 30), _load);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final now = DateTime.now();
    return Scaffold(
      backgroundColor: const Color(0xFF020617),
      appBar: AppBar(backgroundColor: Colors.transparent, foregroundColor: Colors.white, title: Text(_label)),
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: Column(
              children: [
                Text(fmtTime(now), style: const TextStyle(color: Colors.white, fontSize: 48, fontWeight: FontWeight.w800)),
                Text(fmtDate(now), style: const TextStyle(color: Colors.white60)),
                const SizedBox(height: 24),
                Container(
                  padding: const EdgeInsets.all(16),
                  decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(24)),
                  child: SizedBox.square(
                    dimension: (MediaQuery.of(context).size.shortestSide * 0.72).clamp(200, 520).toDouble(),
                    child: _image != null
                        ? Image.memory(_image!, key: const Key('station-qr-image'), gaplessPlayback: true, filterQuality: FilterQuality.none)
                        : Center(
                            child: _error != null
                                ? Text(_error!, textAlign: TextAlign.center)
                                : const CircularProgressIndicator(),
                          ),
                  ),
                ),
                const SizedBox(height: 18),
                if (_image != null) ...[
                  SizedBox(
                    width: 260,
                    child: LinearProgressIndicator(value: _period == 0 ? 0 : _left / _period, color: NexoraColors.success, backgroundColor: Colors.white12),
                  ),
                  const SizedBox(height: 6),
                  Text(s.t('New code in ${_left}s', 'កូដថ្មីក្នុង $_left វិនាទី'), style: const TextStyle(color: Colors.white60, fontSize: 12)),
                ],
                const SizedBox(height: 20),
                Text(s.t('Open AutoBooks → Scan the door QR', 'បើក AutoBooks → ស្កេន QR'),
                    textAlign: TextAlign.center, style: const TextStyle(color: Colors.white, fontSize: 18, fontWeight: FontWeight.w700)),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// Office WiFi rule: staff check in or out (button or QR) only while on a saved network.
/// The owner saves a network by tapping "Use this WiFi" while their phone is on it.
class _OfficeWifiCard extends ConsumerWidget {
  const _OfficeWifiCard({required this.data});
  final Map<String, dynamic> data;

  Future<void> _save(BuildContext context, WidgetRef ref) async {
    final s = AppStrings.of(ref);
    final name = TextEditingController(text: s.t('Office WiFi', 'WiFi ការិយាល័យ'));
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(s.t('Save this WiFi', 'រក្សាទុក WiFi នេះ')),
        content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(s.t('Make sure this phone is connected to the office WiFi now (not mobile data).',
              'សូមប្រាកដថាទូរស័ព្ទនេះកំពុងភ្ជាប់ WiFi ការិយាល័យ (មិនមែនទិន្នន័យទូរស័ព្ទ)។')),
          const SizedBox(height: 10),
          TextField(
            controller: name,
            autofocus: true,
            maxLength: 60,
            decoration: InputDecoration(labelText: s.t('Name (e.g. Main shop)', 'ឈ្មោះ (ឧ. ហាងធំ)')),
          ),
        ]),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(s.t('Cancel', 'បោះបង់'))),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(s.t('Save', 'រក្សាទុក'))),
        ],
      ),
    );
    if (ok != true || !context.mounted) return;
    final done = await runAction(
      context,
      () => ref.read(apiClientProvider).postJson('/ess/admin/attendance-networks', data: {'label': name.text.trim()}),
      success: s.t('Office WiFi saved', 'បានរក្សាទុក WiFi ការិយាល័យ'),
    );
    if (done) ref.invalidate(attendanceStationsProvider);
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final api = ref.read(apiClientProvider);
    final networks = data.list('networks');
    final cur = data.obj('currentNetwork');
    final wifiOnly = data.flag('wifiOnly');
    return Card(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(4, 4, 4, 8),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          SwitchListTile(
            key: const Key('station-wifi-only'),
            value: wifiOnly,
            onChanged: networks.isEmpty && !wifiOnly
                ? null
                : (v) async {
                    final ok = await runAction(
                      context,
                      () => api.putJson('/ess/admin/attendance-settings', data: {'wifiOnly': v}),
                      success: v
                          ? s.t('Staff can check in only on the office WiFi', 'បុគ្គលិកចុះវត្តមានបានតែលើ WiFi ការិយាល័យ')
                          : s.t('Staff can check in from any network', 'បុគ្គលិកចុះវត្តមានពីបណ្តាញណាក៏បាន'),
                    );
                    if (ok) ref.invalidate(attendanceStationsProvider);
                  },
            secondary: Icon(wifiOnly ? Icons.wifi : Icons.wifi_off, color: wifiOnly ? NexoraColors.success : NexoraColors.mutedText),
            title: Text(s.t('Office WiFi only', 'ចុះវត្តមានតែលើ WiFi ការិយាល័យ'), style: const TextStyle(fontWeight: FontWeight.w700)),
            subtitle: Text(networks.isEmpty
                ? s.t('Save the office WiFi first', 'រក្សាទុក WiFi ការិយាល័យជាមុនសិន')
                : s.t('Check-in button and QR scan work only on the WiFi below', 'ប៊ូតុង និងការស្កេន QR ដំណើរការតែលើ WiFi ខាងក្រោម')),
          ),
          for (final n in networks)
            ListTile(
              dense: true,
              leading: const Icon(Icons.wifi, color: NexoraColors.success),
              title: Text(n.str('label'), style: const TextStyle(fontWeight: FontWeight.w700)),
              subtitle: Text(
                '${n.str('ip')}${n.str('key') == cur.str('key') ? ' · ${s.t('you are on it now', 'អ្នកកំពុងភ្ជាប់')}' : ''}',
                style: const TextStyle(fontSize: 12),
              ),
              trailing: IconButton(
                tooltip: s.t('Remove', 'លុប'),
                icon: const Icon(Icons.delete_outline, color: NexoraColors.danger),
                onPressed: () async {
                  final ok = await confirmDialog(
                    context,
                    title: s.t('Remove ${n.str('label')}?', 'លុប ${n.str('label')}?'),
                    message: networks.length == 1
                        ? s.t('It is the last saved WiFi, so the WiFi rule turns off.', 'នេះជា WiFi ចុងក្រោយ ដូច្នេះច្បាប់ WiFi នឹងបិទ។')
                        : s.t('Staff on this WiFi can no longer check in.', 'បុគ្គលិកលើ WiFi នេះនឹងមិនអាចចុះវត្តមានបាន។'),
                    confirmLabel: s.t('Remove', 'លុប'),
                    cancelLabel: s.t('Cancel', 'បោះបង់'),
                    danger: true,
                  );
                  if (!ok || !context.mounted) return;
                  final done = await runAction(context, () => api.deleteJson('/ess/admin/attendance-networks?key=${Uri.encodeQueryComponent(n.str('key'))}'));
                  if (done) ref.invalidate(attendanceStationsProvider);
                },
              ),
            ),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16),
            child: cur.flag('saved')
                ? Text(s.t('This phone is on a saved office WiFi.', 'ទូរស័ព្ទនេះកំពុងភ្ជាប់ WiFi ការិយាល័យដែលបានរក្សាទុក។'),
                    style: const TextStyle(fontSize: 12.5, color: NexoraColors.success))
                : Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text('${s.t('This phone\'s network', 'បណ្តាញទូរស័ព្ទនេះ')}: ${cur.str('ip')}',
                        style: const TextStyle(fontSize: 12.5, color: NexoraColors.mutedText)),
                    const SizedBox(height: 6),
                    OutlinedButton.icon(
                      key: const Key('station-wifi-save'),
                      onPressed: () => _save(context, ref),
                      icon: const Icon(Icons.add, size: 18),
                      label: Text(s.t('Use this WiFi', 'ប្រើ WiFi នេះ')),
                    ),
                  ]),
          ),
        ]),
      ),
    );
  }
}
