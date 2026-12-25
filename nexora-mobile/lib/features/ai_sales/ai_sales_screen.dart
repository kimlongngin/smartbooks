import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../core/alerts/order_alerts.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/network/api_client.dart';
import '../../core/theme/app_theme.dart';
import '../../core/widgets/pdf_view.dart';
import '../../core/widgets/ui.dart';
import '../auth/presentation/auth_provider.dart';

/// The AI salesperson on the phone: switch it on/off, Auto or Suggest per channel, the customer chat link
/// (copy, QR, printable poster), drafts waiting for approval and the last 7 days. Admins change settings;
/// sales staff see the same screen read-only and can approve drafts in their own chats.

final aiSalesProvider = FutureProvider.autoDispose<Map<String, dynamic>>((ref) => scopedApi(ref).getJson('/mobile/ai'));

String channelName(AppStrings s, String c) => switch (c) {
      'TELEGRAM' => 'Telegram',
      'FACEBOOK_MESSENGER' => 'Facebook Messenger',
      'FACEBOOK_COMMENT' => s.t('Facebook comments', 'មតិ Facebook'),
      'TIKTOK_COMMENT' => s.t('TikTok comments', 'មតិ TikTok'),
      'WEB_CHAT' => s.t('Web chat link', 'តំណឆាតគេហទំព័រ'),
      'INSTAGRAM_DM' => 'Instagram',
      _ => humanize(c),
    };

IconData channelIcon(String c) => switch (c) {
      'TELEGRAM' => Icons.send_rounded,
      'FACEBOOK_MESSENGER' => Icons.messenger_outline,
      'FACEBOOK_COMMENT' => Icons.comment_outlined,
      'TIKTOK_COMMENT' => Icons.music_note_rounded,
      'WEB_CHAT' => Icons.language,
      _ => Icons.chat_bubble_outline,
    };

Color channelColor(String c) => switch (c) {
      'TELEGRAM' => const Color(0xFF229ED9),
      'FACEBOOK_MESSENGER' || 'FACEBOOK_COMMENT' => const Color(0xFF1877F2),
      'TIKTOK_COMMENT' => Colors.black,
      _ => NexoraColors.primaryBlue,
    };

class AiSalesScreen extends ConsumerWidget {
  const AiSalesScreen({super.key});

  Future<void> _save(BuildContext context, WidgetRef ref, Map<String, dynamic> body, String success) async {
    final ok = await runAction(context, () => ref.read(apiClientProvider).putJson('/sales/ai/settings', data: body), success: success);
    if (ok) ref.invalidate(aiSalesProvider);
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final async = ref.watch(aiSalesProvider);
    return Scaffold(
      appBar: AppBar(title: Text(s.t('AI Sales', 'AI លក់'))),
      body: RefreshIndicator(
        onRefresh: () async {
          final _ = await ref.refresh(aiSalesProvider.future);
        },
        child: AsyncView(
          value: async,
          onRetry: () => ref.invalidate(aiSalesProvider),
          builder: (d) {
            final canManage = d.flag('canManage');
            final agent = d.obj('agent');
            final on = agent.flag('enabled');
            final mode = agent.str('mode');
            final week = d.obj('week');
            final drafts = d.list('draftList');
            final handoffs = d.integer('handoffsOpen');
            return ListView(
              padding: const EdgeInsets.fromLTRB(16, 12, 16, 32),
              children: [
                Consumer(builder: (context, ref, _) {
                  final aiOrders = ref.watch(orderAlertsProvider.select((a) => a.ai));
                  if (aiOrders == 0) return const SizedBox.shrink();
                  return Card(
                    key: const Key('ai-new-orders'),
                    color: NexoraColors.danger,
                    child: ListTile(
                      leading: const Icon(Icons.shopping_bag_outlined, color: Colors.white),
                      title: Text(s.t('$aiOrders new order${aiOrders == 1 ? '' : 's'} from AI chat', 'ការបញ្ជាទិញថ្មី $aiOrders ពី AI'),
                          style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w800)),
                      subtitle: Text(s.t('Tap to see them in Orders', 'ចុចដើម្បីមើលក្នុងការបញ្ជាទិញ'), style: const TextStyle(color: Colors.white70)),
                      trailing: const Icon(Icons.chevron_right, color: Colors.white),
                      onTap: () => context.go('/orders'),
                    ),
                  );
                }),
                // ── The agent ──
                HeroPanel(
                  colors: on ? const [NexoraColors.primaryBlue, NexoraColors.accentPurple] : const [Color(0xFF475569), Color(0xFF334155)],
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Row(children: [
                      const Icon(Icons.smart_toy_outlined, color: Colors.white, size: 30),
                      const SizedBox(width: 10),
                      Expanded(
                        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                          Text(agent.str('name').isEmpty ? s.t('AI salesperson', 'អ្នកលក់ AI') : agent.str('name'),
                              style: const TextStyle(fontSize: 19, fontWeight: FontWeight.w800, color: Colors.white)),
                          Text(
                            on
                                ? (mode == 'AUTO'
                                    ? s.t('On · replies to customers by itself', 'បើក · ឆ្លើយអតិថិជនដោយខ្លួនឯង')
                                    : s.t('On · writes drafts for staff to approve', 'បើក · សរសេរព្រាងឲ្យបុគ្គលិកអនុម័ត'))
                                : s.t('Off · customers get no AI replies', 'បិទ · អតិថិជនមិនទទួលចម្លើយ AI'),
                            style: const TextStyle(color: Colors.white70, fontSize: 12.5),
                          ),
                        ]),
                      ),
                      Switch(
                        key: const Key('ai-enabled'),
                        value: on,
                        onChanged: canManage
                            ? (v) => _save(context, ref, {'enabled': v}, v ? s.t('AI salesperson is on', 'បានបើក AI') : s.t('AI salesperson is off', 'បានបិទ AI'))
                            : null,
                      ),
                    ]),
                    const SizedBox(height: 12),
                    SegmentedButton<String>(
                      style: SegmentedButton.styleFrom(
                        backgroundColor: Colors.white.withValues(alpha: 0.12),
                        foregroundColor: Colors.white,
                        selectedBackgroundColor: Colors.white,
                        selectedForegroundColor: NexoraColors.navy,
                      ),
                      segments: [
                        ButtonSegment(value: 'SUGGEST', icon: const Icon(Icons.rate_review_outlined, size: 18), label: Text(s.t('Suggest', 'ស្នើ'))),
                        ButtonSegment(value: 'AUTO', icon: const Icon(Icons.bolt, size: 18), label: Text(s.t('Auto', 'ស្វ័យប្រវត្តិ'))),
                      ],
                      selected: {mode == 'AUTO' ? 'AUTO' : 'SUGGEST'},
                      onSelectionChanged: canManage
                          ? (v) => _save(
                                context,
                                ref,
                                {'mode': v.first},
                                v.first == 'AUTO' ? s.t('Auto: the AI replies by itself', 'ស្វ័យប្រវត្តិ៖ AI ឆ្លើយដោយខ្លួនឯង') : s.t('Suggest: staff approve each reply', 'ស្នើ៖ បុគ្គលិកអនុម័តចម្លើយ'),
                              )
                          : null,
                    ),
                    if (!agent.flag('modelReady') && on) ...[
                      const SizedBox(height: 10),
                      Row(children: [
                        const Icon(Icons.warning_amber_rounded, color: Colors.amberAccent, size: 18),
                        const SizedBox(width: 6),
                        Expanded(
                          child: Text(
                            s.t('The AI model is not running on the server, so nothing is answered. Start Ollama on the server computer.',
                                'ម៉ូដែល AI មិនដំណើរការលើម៉ាស៊ីនមេ ដូច្នេះគ្មានការឆ្លើយទេ។ សូមបើក Ollama លើម៉ាស៊ីនមេ។'),
                            style: const TextStyle(color: Colors.amberAccent, fontSize: 12.5),
                          ),
                        ),
                      ]),
                    ],
                  ]),
                ),
                if (!canManage)
                  Padding(
                    padding: const EdgeInsets.only(top: 8),
                    child: Text(s.t('Only an owner or admin can change these settings.', 'មានតែម្ចាស់ ឬអ្នកគ្រប់គ្រងទេដែលអាចប្តូរការកំណត់។'),
                        style: const TextStyle(fontSize: 12, color: NexoraColors.mutedText)),
                  ),

                // ── Needs a person ──
                if (drafts.isNotEmpty || handoffs > 0) SectionTitle(s.t('Waiting for you', 'រង់ចាំអ្នក')),
                if (handoffs > 0)
                  ActionTile(
                    icon: Icons.support_agent,
                    color: NexoraColors.warning,
                    title: s.t('$handoffs chats handed to a person', '$handoffs ឆាតផ្ទេរឲ្យមនុស្ស'),
                    subtitle: s.t('The AI stopped and asked staff to reply', 'AI ឈប់ ហើយស្នើបុគ្គលិកឆ្លើយ'),
                    onTap: () => context.go('/inbox'),
                  ),
                for (final dr in drafts) _DraftCard(dr),

                // ── Customer chat link ──
                SectionTitle(s.t('Customer chat link', 'តំណឆាតសម្រាប់អតិថិជន')),
                _WebChatCard(data: d.obj('webChat'), canManage: canManage, onToggle: (v) => _save(context, ref, {'webChatEnabled': v}, v ? s.t('Chat link is on', 'បានបើកតំណឆាត') : s.t('Chat link is off', 'បានបិទតំណឆាត'))),

                // ── Last 7 days ──
                SectionTitle(s.t('Last 7 days', '៧ ថ្ងៃចុងក្រោយ')),
                StatGrid(children: [
                  StatCard(label: s.t('AI answers', 'ចម្លើយ AI'), value: '${week.integer('answers')}', icon: Icons.forum_outlined, color: NexoraColors.primaryBlue),
                  StatCard(label: s.t('Sent by itself', 'ផ្ញើដោយខ្លួនឯង'), value: '${week.integer('autoSent')}', icon: Icons.bolt, color: NexoraColors.accentPurple),
                  StatCard(label: s.t('Approved by staff', 'បុគ្គលិកអនុម័ត'), value: '${week.integer('approved')}', icon: Icons.task_alt, color: NexoraColors.success),
                  StatCard(label: s.t('Orders from AI chats', 'ការបញ្ជាទិញពី AI'), value: '${week.integer('orders')}', icon: Icons.shopping_bag_outlined, color: NexoraColors.warning),
                ]),

                // ── Channels ──
                SectionTitle(s.t('Channels', 'ឆានែល')),
                for (final c in d.list('channels'))
                  _ChannelCard(
                    c: c,
                    canManage: canManage,
                    agentOn: on,
                    onChange: (enabled, m) => _save(
                      context,
                      ref,
                      {
                        'channelRules': {
                          c.str('channel'): {'enabled': enabled, 'mode': m},
                        },
                      },
                      s.t('${channelName(s, c.str('channel'))} updated', 'បានកែ ${channelName(s, c.str('channel'))}'),
                    ),
                  ),
              ],
            );
          },
        ),
      ),
    );
  }
}

class _DraftCard extends ConsumerWidget {
  const _DraftCard(this.d);
  final Map<String, dynamic> d;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final ch = d.str('channel');
    return Card(
      margin: const EdgeInsets.only(bottom: 8),
      child: InkWell(
        onTap: () => context.push('/inbox/${d.str('conversationId')}'),
        child: Padding(
          padding: const EdgeInsets.fromLTRB(12, 10, 8, 6),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Row(children: [
              Icon(channelIcon(ch), size: 16, color: channelColor(ch)),
              const SizedBox(width: 6),
              Expanded(child: Text(d.str('customerName').isEmpty ? s.t('Customer', 'អតិថិជន') : d.str('customerName'), style: const TextStyle(fontWeight: FontWeight.w800))),
              Text(fmtAgo(d.date('createdAt')), style: const TextStyle(fontSize: 11.5, color: NexoraColors.mutedText)),
            ]),
            if (d.str('customerText').isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(top: 4),
                child: Text('“${d.str('customerText')}”', maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 13, color: NexoraColors.mutedText)),
              ),
            Container(
              width: double.infinity,
              margin: const EdgeInsets.only(top: 6),
              padding: const EdgeInsets.all(8),
              decoration: BoxDecoration(color: NexoraColors.accentPurple.withValues(alpha: 0.08), borderRadius: BorderRadius.circular(10)),
              child: Text(d.str('replyText'), maxLines: 3, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 13, height: 1.35)),
            ),
            Row(mainAxisAlignment: MainAxisAlignment.end, children: [
              TextButton(
                onPressed: () => context.push('/inbox/${d.str('conversationId')}'),
                child: Text(s.t('Open chat', 'បើកឆាត')),
              ),
              FilledButton.icon(
                style: FilledButton.styleFrom(minimumSize: const Size(64, 36), visualDensity: VisualDensity.compact),
                onPressed: () async {
                  final ok = await runAction(
                    context,
                    () => ref.read(apiClientProvider).postJson('/sales/ai/turns/${d.str('turnId')}/send'),
                    success: s.t('Sent to the customer', 'បានផ្ញើទៅអតិថិជន'),
                  );
                  if (ok) ref.invalidate(aiSalesProvider);
                },
                icon: const Icon(Icons.send, size: 16),
                label: Text(s.t('Send', 'ផ្ញើ')),
              ),
            ]),
          ]),
        ),
      ),
    );
  }
}

class _WebChatCard extends ConsumerWidget {
  const _WebChatCard({required this.data, required this.canManage, required this.onToggle});
  final Map<String, dynamic> data;
  final bool canManage;
  final void Function(bool) onToggle;

  Future<void> _showQr(BuildContext context, WidgetRef ref, String url) async {
    final s = AppStrings.of(ref);
    Uint8List? png;
    try {
      png = await ref.read(apiClientProvider).getBytes('/mobile/ai/web-chat/qr');
    } catch (e) {
      if (context.mounted) showSnack(context, e.toString(), error: true);
      return;
    }
    if (!context.mounted) return;
    await showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(s.t('Scan to chat & order', 'ស្កេនដើម្បីឆាត និងកម្មង់')),
        content: Column(mainAxisSize: MainAxisSize.min, children: [
          ClipRRect(borderRadius: BorderRadius.circular(12), child: Image.memory(png!, width: 260, height: 260)),
          const SizedBox(height: 10),
          Text(s.t('Show this to a customer: they scan it with their phone camera, no app needed.', 'បង្ហាញទៅអតិថិជន៖ គាត់ស្កេនដោយកាមេរ៉ាទូរស័ព្ទ មិនចាំបាច់មានកម្មវិធី។'),
              textAlign: TextAlign.center, style: const TextStyle(fontSize: 12.5, color: NexoraColors.mutedText)),
        ]),
        actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: Text(s.t('Close', 'បិទ')))],
      ),
    );
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final on = data.flag('enabled');
    final url = data.strOrNull('url');
    final wk = data.obj('week');
    return Card(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(4, 4, 4, 10),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          SwitchListTile(
            key: const Key('ai-webchat'),
            value: on,
            onChanged: canManage ? onToggle : null,
            secondary: const Icon(Icons.language, color: NexoraColors.primaryBlue),
            title: Text(s.t('Chat link for customers', 'តំណឆាតសម្រាប់អតិថិជន'), style: const TextStyle(fontWeight: FontWeight.w700)),
            subtitle: Text(s.t('Customers chat and buy in the browser, no app or account. Pay by KHQR first.', 'អតិថិជនឆាត និងទិញក្នុង browser មិនចាំបាច់មានកម្មវិធី។ បង់ KHQR មុន។')),
          ),
          if (on && url != null) ...[
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16),
              child: Container(
                width: double.infinity,
                padding: const EdgeInsets.all(10),
                decoration: BoxDecoration(color: Theme.of(context).colorScheme.surfaceContainerHighest, borderRadius: BorderRadius.circular(10)),
                child: SelectableText(url, style: const TextStyle(fontFamily: 'monospace', fontSize: 12.5)),
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(12, 8, 12, 0),
              child: Wrap(spacing: 8, runSpacing: 8, children: [
                FilledButton.icon(
                  key: const Key('ai-webchat-copy'),
                  style: FilledButton.styleFrom(minimumSize: const Size(64, 38)),
                  onPressed: () async {
                    await Clipboard.setData(ClipboardData(text: url));
                    if (context.mounted) showSnack(context, s.t('Link copied: paste it in Telegram, Facebook or SMS', 'បានចម្លងតំណ៖ បិទភ្ជាប់ក្នុង Telegram, Facebook ឬ SMS'));
                  },
                  icon: const Icon(Icons.copy, size: 18),
                  label: Text(s.t('Copy link', 'ចម្លងតំណ')),
                ),
                OutlinedButton.icon(
                  onPressed: () => _showQr(context, ref, url),
                  icon: const Icon(Icons.qr_code_2, size: 18),
                  label: Text(s.t('Show QR', 'បង្ហាញ QR')),
                ),
                OutlinedButton.icon(
                  onPressed: () => openPdf(context, title: s.t('Chat QR poster', 'ផ្ទាំង QR ឆាត'), path: '/mobile/ai/web-chat/poster', fileName: 'chat-qr-poster.pdf'),
                  icon: const Icon(Icons.print_outlined, size: 18),
                  label: Text(s.t('Print poster', 'បោះពុម្ពផ្ទាំង')),
                ),
                if (canManage)
                  TextButton.icon(
                    style: TextButton.styleFrom(foregroundColor: NexoraColors.danger),
                    onPressed: () async {
                      final ok = await confirmDialog(
                        context,
                        title: s.t('Make a new link?', 'បង្កើតតំណថ្មី?'),
                        message: s.t('The current link and any printed QR stop working at once. Use this if the link was shared where it should not be.',
                            'តំណបច្ចុប្បន្ន និង QR ដែលបានបោះពុម្ពនឹងឈប់ដំណើរការភ្លាមៗ។'),
                        confirmLabel: s.t('New link', 'តំណថ្មី'),
                        cancelLabel: s.t('Cancel', 'បោះបង់'),
                        danger: true,
                      );
                      if (!ok || !context.mounted) return;
                      final done = await runAction(context, () => ref.read(apiClientProvider).postJson('/sales/ai/web-chat/new-link'), success: s.t('New link made', 'បានបង្កើតតំណថ្មី'));
                      if (done) ref.invalidate(aiSalesProvider);
                    },
                    icon: const Icon(Icons.autorenew, size: 18),
                    label: Text(s.t('New link', 'តំណថ្មី')),
                  ),
              ]),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 10, 16, 0),
              child: Text(
                '${s.t('Items held', 'រក្សាទំនិញ')} ${data.integer('holdMinutes')} ${s.t('min while paying', 'នាទីពេលបង់')} · '
                '${s.t('max order', 'ការបញ្ជាទិញអតិបរមា')} ${fmtMoney(data.dbl('maxOrderTotal'))} · '
                '${s.t('7 days', '៧ ថ្ងៃ')}: ${wk.integer('answers')} ${s.t('answers', 'ចម្លើយ')}, ${wk.integer('orders')} ${s.t('orders', 'ការបញ្ជាទិញ')}',
                style: const TextStyle(fontSize: 12, color: NexoraColors.mutedText),
              ),
            ),
          ],
        ]),
      ),
    );
  }
}

class _ChannelCard extends ConsumerWidget {
  const _ChannelCard({required this.c, required this.canManage, required this.agentOn, required this.onChange});
  final Map<String, dynamic> c;
  final bool canManage;
  final bool agentOn;
  final void Function(bool enabled, String mode) onChange;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final ch = c.str('channel');
    final supported = c.flag('supported');
    final enabled = c.flag('enabled');
    final mode = c.str('mode') == 'AUTO' ? 'AUTO' : 'SUGGEST';
    final accounts = c.list('accounts');
    final receiving = c.flag('receiving');
    final wk = c.obj('week');
    final editable = canManage && supported;
    String status;
    Color statusColor;
    if (!supported) {
      status = s.t('TikTok has no way for apps to read or answer comments', 'TikTok មិនអនុញ្ញាតឲ្យកម្មវិធីអាន ឬឆ្លើយមតិ');
      statusColor = NexoraColors.mutedText;
    } else if (accounts.isEmpty) {
      status = s.t('Not connected · connect it in Social Selling on the web', 'មិនទាន់ភ្ជាប់ · ភ្ជាប់ក្នុង Social Selling លើវេប');
      statusColor = NexoraColors.warning;
    } else if (!receiving) {
      final err = accounts.map((a) => a.strOrNull('inboxError')).whereType<String>().firstOrNull;
      status = err ?? s.t('Connected, but messages are not coming in yet', 'បានភ្ជាប់ ប៉ុន្តែសារមិនទាន់ចូល');
      statusColor = NexoraColors.warning;
    } else {
      status = '${s.t('Receiving from', 'ទទួលពី')} ${accounts.map((a) => a.str('name')).join(', ')}';
      statusColor = NexoraColors.success;
    }
    return Card(
      margin: const EdgeInsets.only(bottom: 8),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(12, 10, 8, 10),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            CircleAvatar(radius: 16, backgroundColor: channelColor(ch), child: Icon(channelIcon(ch), color: Colors.white, size: 16)),
            const SizedBox(width: 10),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(channelName(s, ch), style: const TextStyle(fontWeight: FontWeight.w800)),
                Text(status, style: TextStyle(fontSize: 12, color: statusColor)),
              ]),
            ),
            Switch(value: supported && enabled, onChanged: editable ? (v) => onChange(v, mode) : null),
          ]),
          if (supported && enabled) ...[
            const SizedBox(height: 8),
            Row(children: [
              const SizedBox(width: 42),
              ChoiceChip(
                label: Text(s.t('Suggest', 'ស្នើ')),
                avatar: const Icon(Icons.rate_review_outlined, size: 16),
                selected: mode == 'SUGGEST',
                onSelected: editable ? (_) => onChange(true, 'SUGGEST') : null,
              ),
              const SizedBox(width: 6),
              ChoiceChip(
                label: Text(s.t('Auto', 'ស្វ័យប្រវត្តិ')),
                avatar: const Icon(Icons.bolt, size: 16),
                selected: mode == 'AUTO',
                onSelected: editable ? (_) => onChange(true, 'AUTO') : null,
              ),
            ]),
          ],
          if (supported)
            Padding(
              padding: const EdgeInsets.only(left: 42, top: 6),
              child: Text(
                [
                  '${s.t('7 days', '៧ ថ្ងៃ')}: ${wk.integer('answers')} ${s.t('answers', 'ចម្លើយ')}',
                  if (wk.integer('drafts') > 0) '${wk.integer('drafts')} ${s.t('drafts', 'ព្រាង')}',
                  if (wk.integer('handoffs') > 0) '${wk.integer('handoffs')} ${s.t('handed to staff', 'ផ្ទេរបុគ្គលិក')}',
                  '${wk.integer('orders')} ${s.t('orders', 'ការបញ្ជាទិញ')}',
                  if (!agentOn) s.t('AI is off', 'AI បិទ'),
                ].join(' · '),
                style: const TextStyle(fontSize: 12, color: NexoraColors.mutedText),
              ),
            ),
        ]),
      ),
    );
  }
}
