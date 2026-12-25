import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../../core/l10n/app_strings.dart';
import '../../../core/theme/app_theme.dart';
import '../../../core/widgets/ui.dart';
import '../data/inbox_api.dart';

/// Unified sales inbox: every customer chat and comment, split into Mine / Unassigned / All.
class InboxScreen extends ConsumerStatefulWidget {
  const InboxScreen({super.key});

  @override
  ConsumerState<InboxScreen> createState() => _InboxScreenState();
}

class _InboxScreenState extends ConsumerState<InboxScreen> {
  String _view = 'mine';
  String _status = 'open';
  String _q = '';
  Timer? _debounce;
  Timer? _poll;

  InboxQuery get _query => (view: _view, status: _status, q: _q);

  @override
  void initState() {
    super.initState();
    // New customer messages arrive all the time: refresh quietly while the screen is open.
    _poll = Timer.periodic(const Duration(seconds: 20), (_) {
      if (mounted) ref.invalidate(inboxListProvider(_query));
    });
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _poll?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final async = ref.watch(inboxListProvider(_query));
    final counts = async.valueOrNull?.obj('counts') ?? const <String, dynamic>{};

    String tab(String label, String key) {
      final n = counts[key];
      return n == null ? label : '$label ($n)';
    }

    return Scaffold(
      appBar: AppBar(
        title: Text(s.salesInbox),
        actions: [
          IconButton(
            key: const Key('inbox-ai-sales'),
            tooltip: s.t('AI Sales: settings, chat link, drafts', 'AI លក់៖ ការកំណត់ តំណឆាត ព្រាង'),
            onPressed: () => context.push('/ai-sales'),
            icon: const Icon(Icons.smart_toy_outlined, color: NexoraColors.accentPurple),
          ),
        ],
        bottom: PreferredSize(
          preferredSize: const Size.fromHeight(112),
          child: Padding(
            padding: const EdgeInsets.fromLTRB(12, 0, 12, 10),
            child: Column(
              children: [
                SizedBox(
                  width: double.infinity,
                  child: SegmentedButton<String>(
                    showSelectedIcon: false,
                    segments: [
                      ButtonSegment(value: 'mine', label: Text(tab(s.t('Mine', 'របស់ខ្ញុំ'), 'mine'))),
                      ButtonSegment(value: 'unassigned', label: Text(tab(s.t('Waiting', 'រង់ចាំ'), 'unassigned'))),
                      ButtonSegment(value: 'all', label: Text(tab(s.t('All', 'ទាំងអស់'), 'open'))),
                    ],
                    selected: {_view},
                    onSelectionChanged: (v) => setState(() => _view = v.first),
                  ),
                ),
                const SizedBox(height: 8),
                Row(
                  children: [
                    Expanded(
                      child: SizedBox(
                        height: 42,
                        child: TextField(
                          decoration: InputDecoration(
                            hintText: s.t('Search name, phone, message', 'ស្វែងរកឈ្មោះ លេខទូរស័ព្ទ សារ'),
                            prefixIcon: const Icon(Icons.search, size: 20),
                            contentPadding: const EdgeInsets.symmetric(horizontal: 12),
                          ),
                          onChanged: (v) {
                            _debounce?.cancel();
                            _debounce = Timer(const Duration(milliseconds: 400), () {
                              if (mounted) setState(() => _q = v.trim());
                            });
                          },
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    PopupMenuButton<String>(
                      tooltip: s.t('Status', 'ស្ថានភាព'),
                      initialValue: _status,
                      onSelected: (v) => setState(() => _status = v),
                      itemBuilder: (_) => [
                        PopupMenuItem(value: 'open', child: Text(s.t('Open chats', 'កំពុងសន្ទនា'))),
                        PopupMenuItem(value: 'NEW', child: Text(s.t('New', 'ថ្មី'))),
                        PopupMenuItem(value: 'WAITING', child: Text(s.t('Waiting for customer', 'រង់ចាំអតិថិជន'))),
                        PopupMenuItem(value: 'WON', child: Text(s.t('Won (ordered)', 'បានលក់'))),
                        PopupMenuItem(value: 'LOST', child: Text(s.t('Lost', 'បាត់បង់'))),
                        PopupMenuItem(value: 'all', child: Text(s.t('Everything', 'ទាំងអស់'))),
                      ],
                      child: Container(
                        height: 42,
                        padding: const EdgeInsets.symmetric(horizontal: 10),
                        decoration: BoxDecoration(
                          border: Border.all(color: NexoraColors.borderLight),
                          borderRadius: BorderRadius.circular(12),
                        ),
                        child: Row(
                          children: [
                            const Icon(Icons.filter_list, size: 18),
                            const SizedBox(width: 4),
                            Text(_status == 'open' ? s.t('Open', 'បើក') : humanize(_status), style: const TextStyle(fontSize: 13)),
                          ],
                        ),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
      ),
      body: RefreshIndicator(
        onRefresh: () => ref.refresh(inboxListProvider(_query).future),
        child: AsyncView(
          value: async,
          onRetry: () => ref.invalidate(inboxListProvider(_query)),
          builder: (data) {
            final items = data.list('items');
            if (items.isEmpty) {
              return ListView(
                children: [
                  EmptyState(
                    icon: Icons.forum_outlined,
                    title: _view == 'mine'
                        ? s.t('No customers assigned to you', 'មិនមានអតិថិជនសម្រាប់អ្នកទេ')
                        : s.noConversations,
                    message: _view == 'mine' && counts['unassigned'] != null && counts['unassigned'] != 0
                        ? s.t('${counts['unassigned']} customers are waiting. Open "Waiting" to take one.',
                            'មានអតិថិជន ${counts['unassigned']} នាក់កំពុងរង់ចាំ។')
                        : null,
                  ),
                ],
              );
            }
            return ListView.builder(
              padding: const EdgeInsets.fromLTRB(12, 12, 12, 24),
              itemCount: items.length,
              itemBuilder: (_, i) => _ConversationTile(
                conv: items[i],
                onTap: () async {
                  await context.push('/inbox/${items[i].str('id')}');
                  if (mounted) ref.invalidate(inboxListProvider(_query));
                },
              ),
            );
          },
        ),
      ),
    );
  }
}

class _ConversationTile extends ConsumerWidget {
  final Map<String, dynamic> conv;
  final VoidCallback onTap;
  const _ConversationTile({required this.conv, required this.onTap});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final ch = ChannelStyle.of(conv.str('channel'));
    final status = conv.str('status');
    final unread = conv.str('lastDirection') == 'INBOUND' && ['NEW', 'REPLIED', 'WAITING'].contains(status);
    final name = conv.str('customerName', 'Customer');
    final assignee = conv.strOrNull('assignedUserName');

    return Card(
      margin: const EdgeInsets.only(bottom: 8),
      child: InkWell(
        borderRadius: BorderRadius.circular(16),
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.all(12),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Stack(
                clipBehavior: Clip.none,
                children: [
                  CircleAvatar(
                    radius: 22,
                    backgroundColor: ch.color.withValues(alpha: 0.12),
                    child: Text(
                      name.isNotEmpty ? name.characters.first.toUpperCase() : '?',
                      style: TextStyle(color: ch.color, fontWeight: FontWeight.w800),
                    ),
                  ),
                  Positioned(
                    right: -2,
                    bottom: -2,
                    child: Container(
                      padding: const EdgeInsets.all(3),
                      decoration: BoxDecoration(color: ch.color, shape: BoxShape.circle, border: Border.all(color: Colors.white, width: 1.5)),
                      child: Icon(ch.icon, size: 10, color: Colors.white),
                    ),
                  ),
                ],
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Expanded(
                          child: Text(
                            name,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(fontWeight: unread ? FontWeight.w800 : FontWeight.w600, fontSize: 15),
                          ),
                        ),
                        Text(fmtAgo(conv.date('lastMessageAt')), style: const TextStyle(fontSize: 12, color: NexoraColors.mutedText)),
                      ],
                    ),
                    const SizedBox(height: 3),
                    Text(
                      '${conv.str('lastDirection') == 'OUTBOUND' ? s.t('You: ', 'អ្នក៖ ') : ''}${conv.str('lastPreview')}',
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(color: unread ? null : NexoraColors.mutedText, fontSize: 13.5),
                    ),
                    const SizedBox(height: 6),
                    Wrap(
                      spacing: 6,
                      runSpacing: 4,
                      children: [
                        StatusPill.forStatus(status),
                        if (conv.flag('aiPaused')) StatusPill(s.t('AI paused', 'AI ផ្អាក'), color: NexoraColors.mutedText, icon: Icons.pause),
                        if (assignee != null)
                          StatusPill(assignee, color: NexoraColors.primaryBlue, icon: Icons.person_outline)
                        else
                          StatusPill(s.t('Unassigned', 'មិនទាន់មានអ្នកទទួល'), color: NexoraColors.warning, icon: Icons.person_add_alt),
                        if (conv.strOrNull('linkedOrderId') != null)
                          StatusPill(s.t('Order', 'ការបញ្ជាទិញ'), color: NexoraColors.success, icon: Icons.receipt_long),
                      ],
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
