import 'dart:async';
import 'dart:io';
import 'package:audioplayers/audioplayers.dart';
import 'package:flutter/material.dart';
import 'package:path_provider/path_provider.dart';
import 'package:record/record.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../../core/l10n/app_strings.dart';
import '../../../core/theme/app_theme.dart';
import '../../../core/widgets/ui.dart';
import '../../auth/presentation/auth_provider.dart';
import '../data/inbox_api.dart';

/// One customer conversation: the full chat, the AI's suggested reply, and the seller's tools.
class ConversationScreen extends ConsumerStatefulWidget {
  final String id;
  const ConversationScreen({super.key, required this.id});

  @override
  ConsumerState<ConversationScreen> createState() => _ConversationScreenState();
}

class _ConversationScreenState extends ConsumerState<ConversationScreen> {
  final _reply = TextEditingController();
  final _scroll = ScrollController();
  Timer? _poll;
  bool _sending = false;
  bool _asking = false;
  int _lastCount = 0;
  // Voice reply: tap the mic to record, tap again to send.
  final _recorder = AudioRecorder();
  bool _recording = false;
  bool _sendingVoice = false;
  int _recSeconds = 0;
  Timer? _recTimer;

  @override
  void initState() {
    super.initState();
    _poll = Timer.periodic(const Duration(seconds: 8), (_) => _refresh());
  }

  @override
  void dispose() {
    _poll?.cancel();
    _recTimer?.cancel();
    _recorder.dispose();
    _reply.dispose();
    _scroll.dispose();
    super.dispose();
  }

  void _refresh() {
    if (!mounted) return;
    ref.invalidate(conversationProvider(widget.id));
    ref.invalidate(aiStateProvider(widget.id));
  }

  void _scrollToEnd() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_scroll.hasClients) {
        _scroll.animateTo(
          _scroll.position.maxScrollExtent,
          duration: const Duration(milliseconds: 250),
          curve: Curves.easeOut,
        );
      }
    });
  }

  InboxActions get _actions => ref.read(inboxActionsProvider);

  Future<void> _send() async {
    final text = _reply.text.trim();
    if (text.isEmpty || _sending) return;
    setState(() => _sending = true);
    final ok = await runAction(context, () => _actions.reply(widget.id, text));
    if (!mounted) return;
    setState(() => _sending = false);
    if (ok) {
      _reply.clear();
      _refresh();
    }
  }

  Future<void> _toggleVoice() async {
    final s = AppStrings.of(ref);
    if (_sendingVoice) return;
    if (_recording) {
      _recTimer?.cancel();
      final path = await _recorder.stop();
      setState(() => _recording = false);
      if (path == null || _recSeconds < 1) return;
      final bytes = await File(path).readAsBytes();
      if (!mounted) return;
      setState(() => _sendingVoice = true);
      final ok = await runAction(
        context,
        () => _actions.sendVoice(widget.id, bytes),
        success: s.t('Voice message sent', 'បានផ្ញើសារសំឡេង'),
      );
      File(path).delete().ignore();
      if (!mounted) return;
      setState(() => _sendingVoice = false);
      if (ok) _refresh();
      return;
    }
    if (!await _recorder.hasPermission()) {
      if (mounted)
        showSnack(
          context,
          s.t(
            'Allow the microphone to record a voice reply.',
            'សូមអនុញ្ញាតមីក្រូហ្វូន ដើម្បីថតសារសំឡេង។',
          ),
          error: true,
        );
      return;
    }
    final dir = await getTemporaryDirectory();
    await _recorder.start(
      const RecordConfig(
        encoder: AudioEncoder.aacLc,
        sampleRate: 44100,
        numChannels: 1,
      ),
      path:
          '${dir.path}/autobooks_reply_${DateTime.now().millisecondsSinceEpoch}.m4a',
    );
    setState(() {
      _recording = true;
      _recSeconds = 0;
    });
    _recTimer = Timer.periodic(const Duration(seconds: 1), (_) {
      if (!mounted) return;
      setState(() => _recSeconds++);
      if (_recSeconds >= 120) _toggleVoice(); // two minutes at most
    });
  }

  Future<void> _askAi() async {
    final s = AppStrings.of(ref);
    setState(() => _asking = true);
    await runAction(
      context,
      () => _actions.askAi(widget.id),
      success: s.t('AI suggestion ready', 'AI បានរៀបចំចម្លើយ'),
    );
    if (!mounted) return;
    setState(() => _asking = false);
    _refresh();
  }

  Future<void> _setStatus(String status) async {
    final s = AppStrings.of(ref);
    String? reason;
    if (status == 'LOST') {
      reason = await _askText(
        title: s.t('Why was this customer lost?', 'ហេតុអ្វីបាត់អតិថិជននេះ?'),
        hint: s.t(
          'e.g. Price too high, bought elsewhere',
          'ឧ. តម្លៃខ្ពស់ ទិញកន្លែងផ្សេង',
        ),
        confirm: s.t('Mark lost', 'កំណត់ថាបាត់បង់'),
      );
      if (reason == null) return;
    }
    if (!mounted) return;
    final ok = await runAction(
      context,
      () => _actions.setStatus(widget.id, status, lostReason: reason),
    );
    if (ok) _refresh();
  }

  Future<String?> _askText({
    required String title,
    required String hint,
    required String confirm,
    String initial = '',
    int maxLines = 2,
  }) {
    final ctrl = TextEditingController(text: initial);
    final s = AppStrings.of(ref);
    return showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(title),
        content: TextField(
          controller: ctrl,
          autofocus: true,
          minLines: 1,
          maxLines: maxLines,
          decoration: InputDecoration(hintText: hint),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: Text(s.t('Cancel', 'បោះបង់')),
          ),
          FilledButton(
            style: FilledButton.styleFrom(minimumSize: const Size(96, 42)),
            onPressed: () => Navigator.pop(ctx, ctrl.text.trim()),
            child: Text(confirm),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final async = ref.watch(conversationProvider(widget.id));
    final ai = ref.watch(aiStateProvider(widget.id)).valueOrNull;
    final me = ref.watch(authProvider).bootstrap?.user.id;
    final canReply =
        ref
            .watch(authProvider)
            .bootstrap
            ?.permissions
            .canWrite('sales_commerce') ??
        false;

    return AsyncView(
      value: async,
      onRetry: _refresh,
      builder: (data) {
        final conv = data.obj('conversation');
        final timeline = data.list('timeline');
        if (timeline.length != _lastCount) {
          _lastCount = timeline.length;
          _scrollToEnd();
        }
        final ch = ChannelStyle.of(conv.str('channel'));
        final status = conv.str('status');
        final assignedId = conv.strOrNull('assignedUserId');
        final isMine = assignedId != null && assignedId == me;
        final canClaim =
            !isMine &&
            (assignedId == null || conv.flag('canReassign')) &&
            status != 'WON';
        final isWebChat = conv.str('channel') == 'WEB_CHAT';
        final orderId = conv.strOrNull('linkedOrderId');

        return Scaffold(
          appBar: AppBar(
            titleSpacing: 0,
            title: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  conv.str('customerName', 'Customer'),
                  style: const TextStyle(
                    fontSize: 16,
                    fontWeight: FontWeight.w700,
                  ),
                ),
                Row(
                  children: [
                    Icon(ch.icon, size: 12, color: ch.color),
                    const SizedBox(width: 4),
                    Text(
                      ch.label,
                      style: const TextStyle(
                        fontSize: 12,
                        color: NexoraColors.mutedText,
                      ),
                    ),
                    if (conv.strOrNull('customerPhone') != null)
                      Text(
                        ' · ${conv.str('customerPhone')}',
                        style: const TextStyle(
                          fontSize: 12,
                          color: NexoraColors.mutedText,
                        ),
                      ),
                  ],
                ),
              ],
            ),
            actions: [
              if (orderId != null)
                IconButton(
                  tooltip: s.t('Open order', 'បើកការបញ្ជាទិញ'),
                  icon: const Icon(Icons.receipt_long),
                  onPressed: () => context.push('/orders/$orderId'),
                ),
              PopupMenuButton<String>(
                onSelected: (v) async {
                  if (v == 'claim') {
                    if (await runAction(
                      context,
                      () => _actions.claim(widget.id),
                      success: s.t(
                        'This customer is yours now',
                        'អតិថិជននេះជារបស់អ្នកហើយ',
                      ),
                    ))
                      _refresh();
                  } else if (v == 'endweb') {
                    final ok = await confirmDialog(
                      context,
                      title: s.t('End this chat link?', 'បញ្ចប់តំណជជែកនេះ?'),
                      message: s.t(
                        'The customer can no longer open this chat. They can still start a new one.',
                        'អតិថិជនមិនអាចបើកការជជែកនេះទៀតទេ ប៉ុន្តែអាចចាប់ផ្តើមថ្មីបាន។',
                      ),
                      confirmLabel: s.t('End link', 'បញ្ចប់'),
                      danger: true,
                    );
                    if (ok && context.mounted)
                      await runAction(
                        context,
                        () => _actions.endWebChat(widget.id),
                        success: s.t('Chat link ended', 'បានបញ្ចប់តំណ'),
                      );
                  } else {
                    await _setStatus(v);
                  }
                },
                itemBuilder: (_) => [
                  if (canClaim)
                    PopupMenuItem(
                      value: 'claim',
                      child: Text(s.t('Take this customer', 'យកអតិថិជននេះ')),
                    ),
                  if (conv.flag('canUpdate') && status != 'WON') ...[
                    if (status != 'WAITING')
                      PopupMenuItem(
                        value: 'WAITING',
                        child: Text(
                          s.t('Mark waiting for customer', 'រង់ចាំអតិថិជន'),
                        ),
                      ),
                    if (status != 'LOST')
                      PopupMenuItem(
                        value: 'LOST',
                        child: Text(s.t('Mark lost', 'កំណត់ថាបាត់បង់')),
                      ),
                    if (status == 'LOST' || status == 'WAITING')
                      PopupMenuItem(
                        value: 'NEW',
                        child: Text(s.t('Reopen', 'បើកឡើងវិញ')),
                      ),
                  ],
                  if (isWebChat && conv.flag('canUpdate'))
                    PopupMenuItem(
                      value: 'endweb',
                      child: Text(s.t('End chat link', 'បញ្ចប់តំណជជែក')),
                    ),
                ],
              ),
            ],
          ),
          body: Column(
            children: [
              _AssignmentBar(
                status: status,
                assignee: conv.strOrNull('assignedUserName'),
                isMine: isMine,
                canClaim: canClaim,
                onClaim: () async {
                  if (await runAction(
                    context,
                    () => _actions.claim(widget.id),
                    success: s.t(
                      'This customer is yours now',
                      'អតិថិជននេះជារបស់អ្នកហើយ',
                    ),
                  ))
                    _refresh();
                },
              ),
              Expanded(
                child: RefreshIndicator(
                  onRefresh: () async => _refresh(),
                  child: ListView.builder(
                    controller: _scroll,
                    padding: const EdgeInsets.fromLTRB(12, 12, 12, 12),
                    itemCount: timeline.length + 1,
                    itemBuilder: (_, i) {
                      if (i == timeline.length) {
                        return ai == null
                            ? const SizedBox.shrink()
                            : _AiPanel(
                                ai: ai,
                                asking: _asking,
                                onAsk: _askAi,
                                onChanged: _refresh,
                                convId: widget.id,
                              );
                      }
                      final prev = i > 0 ? timeline[i - 1] : null;
                      return _Bubble(
                        entry: timeline[i],
                        showDay:
                            prev == null ||
                            !_sameDay(prev.date('at'), timeline[i].date('at')),
                      );
                    },
                  ),
                ),
              ),
              if (canReply)
                _Composer(
                  controller: _reply,
                  sending: _sending,
                  onSend: _send,
                  onAskAi: _asking ? null : _askAi,
                  // Comment threads can only be answered with text.
                  onVoice: conv.str('channel').endsWith('_COMMENT')
                      ? null
                      : _toggleVoice,
                  recording: _recording,
                  recSeconds: _recSeconds,
                  sendingVoice: _sendingVoice,
                )
              else
                Container(
                  width: double.infinity,
                  padding: const EdgeInsets.all(14),
                  color: NexoraColors.borderLight.withValues(alpha: 0.4),
                  child: Text(
                    s.t(
                      'You can read this chat. Ask your admin for Sales write access to reply.',
                      'អ្នកអាចអានបាន។ សុំសិទ្ធិពីអ្នកគ្រប់គ្រងដើម្បីឆ្លើយ។',
                    ),
                    textAlign: TextAlign.center,
                    style: const TextStyle(color: NexoraColors.mutedText),
                  ),
                ),
            ],
          ),
        );
      },
    );
  }

  static bool _sameDay(DateTime? a, DateTime? b) =>
      a != null &&
      b != null &&
      a.year == b.year &&
      a.month == b.month &&
      a.day == b.day;
}

class _AssignmentBar extends ConsumerWidget {
  final String status;
  final String? assignee;
  final bool isMine;
  final bool canClaim;
  final VoidCallback onClaim;
  const _AssignmentBar({
    required this.status,
    required this.assignee,
    required this.isMine,
    required this.canClaim,
    required this.onClaim,
  });

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final text = isMine
        ? s.t('Your customer', 'អតិថិជនរបស់អ្នក')
        : assignee != null
        ? s.t('Handled by $assignee', 'ទទួលបន្ទុកដោយ $assignee')
        : s.t(
            'No one is handling this customer yet',
            'មិនទាន់មាននរណាទទួលអតិថិជននេះ',
          );
    return Container(
      padding: const EdgeInsets.fromLTRB(14, 8, 8, 8),
      decoration: const BoxDecoration(
        border: Border(bottom: BorderSide(color: NexoraColors.borderLight)),
      ),
      child: Row(
        children: [
          StatusPill.forStatus(status),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              text,
              style: const TextStyle(
                fontSize: 13,
                color: NexoraColors.mutedText,
              ),
            ),
          ),
          if (canClaim)
            TextButton.icon(
              onPressed: onClaim,
              icon: const Icon(Icons.pan_tool_alt_outlined, size: 18),
              label: Text(s.t('Take', 'យក')),
            ),
        ],
      ),
    );
  }
}

class _Bubble extends StatelessWidget {
  final Map<String, dynamic> entry;
  final bool showDay;
  const _Bubble({required this.entry, required this.showDay});

  @override
  Widget build(BuildContext context) {
    final out = entry.str('direction') == 'OUTBOUND';
    final at = entry.date('at');
    final by = entry.strOrNull('by');
    final scheme = Theme.of(context).colorScheme;
    return Column(
      children: [
        if (showDay)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 10),
            child: Text(
              fmtDate(at),
              style: const TextStyle(
                fontSize: 12,
                color: NexoraColors.mutedText,
                fontWeight: FontWeight.w600,
              ),
            ),
          ),
        Align(
          alignment: out ? Alignment.centerRight : Alignment.centerLeft,
          child: Container(
            constraints: BoxConstraints(
              maxWidth: MediaQuery.of(context).size.width * 0.78,
            ),
            margin: const EdgeInsets.only(bottom: 6),
            padding: const EdgeInsets.fromLTRB(12, 8, 12, 6),
            decoration: BoxDecoration(
              color: out
                  ? NexoraColors.primaryBlue
                  : scheme.surfaceContainerHighest,
              borderRadius: BorderRadius.only(
                topLeft: const Radius.circular(16),
                topRight: const Radius.circular(16),
                bottomLeft: Radius.circular(out ? 16 : 4),
                bottomRight: Radius.circular(out ? 4 : 16),
              ),
            ),
            child: Column(
              crossAxisAlignment: out
                  ? CrossAxisAlignment.end
                  : CrossAxisAlignment.start,
              children: [
                if (entry['voiceSeconds'] != null)
                  _VoicePlayer(
                    messageId: entry.str('id'),
                    seconds: (entry['voiceSeconds'] as num?)?.toDouble() ?? 0,
                    light: out,
                  ),
                if (!(entry['voiceSeconds'] != null &&
                    entry.str('text') == '🎤'))
                  SelectableText(
                    entry.str('text'),
                    style: TextStyle(
                      color: out ? Colors.white : null,
                      fontSize: entry['voiceSeconds'] != null ? 13.5 : 14.5,
                      fontStyle: entry['voiceSeconds'] != null
                          ? FontStyle.italic
                          : null,
                      height: 1.35,
                    ),
                  ),
                const SizedBox(height: 3),
                Text(
                  [if (out && by != null) by, fmtTime(at)].join(' · '),
                  style: TextStyle(
                    fontSize: 10.5,
                    color: out ? Colors.white70 : NexoraColors.mutedText,
                  ),
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }
}

/// The AI sales agent for this customer: its suggested reply (send / edit / discard), and pause or ask.
class _AiPanel extends ConsumerWidget {
  final Map<String, dynamic> ai;
  final bool asking;
  final VoidCallback onAsk;
  final VoidCallback onChanged;
  final String convId;
  const _AiPanel({
    required this.ai,
    required this.asking,
    required this.onAsk,
    required this.onChanged,
    required this.convId,
  });

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final actions = ref.read(inboxActionsProvider);
    final draft = ai.objOrNull('draft');
    final paused = ai.flag('aiPaused');
    final pending = ai.flag('pending') || asking;
    final agent = ai.str('agentName', 'AI');

    return Card(
      margin: const EdgeInsets.only(top: 8),
      color: NexoraColors.accentPurple.withValues(alpha: 0.05),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(16),
        side: BorderSide(
          color: NexoraColors.accentPurple.withValues(alpha: 0.25),
        ),
      ),
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                const Icon(
                  Icons.auto_awesome,
                  size: 18,
                  color: NexoraColors.accentPurple,
                ),
                const SizedBox(width: 6),
                Expanded(
                  child: Text(
                    ai.flag('enabled')
                        ? '$agent · ${ai.str('mode') == 'AUTO' ? s.t('answers by itself', 'ឆ្លើយដោយស្វ័យប្រវត្តិ') : s.t('suggests replies', 'ផ្ដល់យោបល់')}'
                        : s.t('AI sales agent is off', 'AI លក់បានបិទ'),
                    style: const TextStyle(
                      fontWeight: FontWeight.w700,
                      fontSize: 13,
                    ),
                  ),
                ),
                if (ai.flag('enabled') && ai.flag('canUpdate'))
                  TextButton(
                    onPressed: () async {
                      if (await runAction(
                        context,
                        () => actions.pauseAi(convId, !paused),
                        success: paused
                            ? s.t(
                                'AI answers this customer again',
                                'AI ឆ្លើយម្ដងទៀត',
                              )
                            : s.t(
                                'AI paused: you answer this customer',
                                'AI ផ្អាក៖ អ្នកឆ្លើយ',
                              ),
                      )) {
                        onChanged();
                      }
                    },
                    child: Text(
                      paused
                          ? s.t('Resume AI', 'បន្ត AI')
                          : s.t('Pause AI', 'ផ្អាក AI'),
                    ),
                  ),
              ],
            ),
            if (paused && ai.strOrNull('aiHandoffReason') != null)
              Padding(
                padding: const EdgeInsets.only(top: 2, bottom: 4),
                child: Text(
                  ai.str('aiHandoffReason'),
                  style: const TextStyle(
                    fontSize: 12,
                    color: NexoraColors.mutedText,
                  ),
                ),
              ),
            if (pending)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 8),
                child: Row(
                  children: [
                    const SizedBox(
                      width: 16,
                      height: 16,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    ),
                    const SizedBox(width: 10),
                    Text(
                      s.t(
                        '$agent is writing a reply…',
                        '$agent កំពុងសរសេរចម្លើយ…',
                      ),
                    ),
                  ],
                ),
              )
            else if (draft != null) ...[
              const SizedBox(height: 8),
              Container(
                width: double.infinity,
                padding: const EdgeInsets.all(10),
                decoration: BoxDecoration(
                  color: Theme.of(context).colorScheme.surface,
                  borderRadius: BorderRadius.circular(12),
                ),
                child: SelectableText(
                  draft.str('replyText'),
                  style: const TextStyle(height: 1.35),
                ),
              ),
              if (draft.list('actions').isNotEmpty) ...[
                const SizedBox(height: 6),
                Wrap(
                  spacing: 6,
                  runSpacing: 4,
                  children: [
                    for (final a in draft.list('actions'))
                      StatusPill(
                        _actionLabel(s, a),
                        color: NexoraColors.accentPurple,
                        icon: Icons.bolt,
                      ),
                  ],
                ),
              ],
              if (draft.strOrNull('error') != null)
                Padding(
                  padding: const EdgeInsets.only(top: 6),
                  child: Text(
                    draft.str('error'),
                    style: const TextStyle(
                      color: NexoraColors.danger,
                      fontSize: 12,
                    ),
                  ),
                ),
              const SizedBox(height: 8),
              Row(
                children: [
                  Expanded(
                    child: FilledButton.icon(
                      style: FilledButton.styleFrom(
                        minimumSize: const Size.fromHeight(40),
                        backgroundColor: NexoraColors.accentPurple,
                      ),
                      onPressed: () async {
                        if (await runAction(
                          context,
                          () => actions.sendDraft(draft.str('id')),
                          success: s.t('Sent', 'បានផ្ញើ'),
                        ))
                          onChanged();
                      },
                      icon: const Icon(Icons.send, size: 18),
                      label: Text(s.t('Send', 'ផ្ញើ')),
                    ),
                  ),
                  const SizedBox(width: 6),
                  IconButton.outlined(
                    tooltip: s.t('Edit, then send', 'កែ រួចផ្ញើ'),
                    onPressed: () async {
                      final edited = await _editDraft(
                        context,
                        s,
                        draft.str('replyText'),
                      );
                      if (edited == null || edited.isEmpty || !context.mounted)
                        return;
                      if (await runAction(
                        context,
                        () => actions.sendDraft(draft.str('id'), text: edited),
                        success: s.t('Sent', 'បានផ្ញើ'),
                      ))
                        onChanged();
                    },
                    icon: const Icon(Icons.edit_outlined),
                  ),
                  IconButton.outlined(
                    tooltip: s.t('Discard', 'បោះបង់'),
                    onPressed: () async {
                      if (await runAction(
                        context,
                        () => actions.discardDraft(draft.str('id')),
                      ))
                        onChanged();
                    },
                    icon: const Icon(Icons.close),
                  ),
                ],
              ),
            ] else
              Align(
                alignment: Alignment.centerLeft,
                child: TextButton.icon(
                  onPressed: onAsk,
                  icon: const Icon(Icons.auto_awesome, size: 18),
                  label: Text(s.t('Ask AI for a reply', 'សុំ AI សរសេរចម្លើយ')),
                ),
              ),
          ],
        ),
      ),
    );
  }

  static String _actionLabel(AppStrings s, Map<String, dynamic> a) {
    switch (a.str('type')) {
      case 'CREATE_ORDER':
        return s.t('Creates an order', 'បង្កើតការបញ្ជាទិញ');
      case 'PAY_LINK':
        return s.t('Sends a payment link', 'ផ្ញើតំណបង់ប្រាក់');
      case 'PRODUCTS':
        return s.t('Shows products', 'បង្ហាញទំនិញ');
      case 'HANDOFF':
        return s.t('Hands over to you', 'ប្រគល់ឱ្យអ្នក');
      default:
        return humanize(a.str('type'));
    }
  }

  static Future<String?> _editDraft(
    BuildContext context,
    AppStrings s,
    String text,
  ) {
    final ctrl = TextEditingController(text: text);
    return showModalBottomSheet<String>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (ctx) => Padding(
        padding: EdgeInsets.fromLTRB(
          16,
          0,
          16,
          MediaQuery.of(ctx).viewInsets.bottom + 16,
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              s.t('Edit reply', 'កែចម្លើយ'),
              style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w700),
            ),
            const SizedBox(height: 10),
            TextField(
              controller: ctrl,
              autofocus: true,
              minLines: 3,
              maxLines: 8,
            ),
            const SizedBox(height: 12),
            FilledButton.icon(
              onPressed: () => Navigator.pop(ctx, ctrl.text.trim()),
              icon: const Icon(Icons.send),
              label: Text(s.t('Send', 'ផ្ញើ')),
            ),
          ],
        ),
      ),
    );
  }
}

class _Composer extends ConsumerWidget {
  final TextEditingController controller;
  final bool sending;
  final VoidCallback onSend;
  final VoidCallback? onAskAi;
  final VoidCallback? onVoice;
  final bool recording;
  final int recSeconds;
  final bool sendingVoice;
  const _Composer({
    required this.controller,
    required this.sending,
    required this.onSend,
    required this.onAskAi,
    this.onVoice,
    this.recording = false,
    this.recSeconds = 0,
    this.sendingVoice = false,
  });

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    return SafeArea(
      top: false,
      child: Container(
        padding: const EdgeInsets.fromLTRB(8, 8, 8, 8),
        decoration: BoxDecoration(
          color: Theme.of(context).colorScheme.surface,
          border: const Border(
            top: BorderSide(color: NexoraColors.borderLight),
          ),
        ),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.end,
          children: [
            IconButton(
              tooltip: s.t('Ask AI', 'សួរ AI'),
              onPressed: onAskAi,
              icon: const Icon(
                Icons.auto_awesome,
                color: NexoraColors.accentPurple,
              ),
            ),
            if (onVoice != null)
              IconButton(
                tooltip: recording
                    ? s.t('Stop and send', 'បញ្ឈប់ ហើយផ្ញើ')
                    : s.t('Record a voice reply', 'ថតសារសំឡេង'),
                onPressed: sendingVoice ? null : onVoice,
                icon: sendingVoice
                    ? const SizedBox(
                        width: 18,
                        height: 18,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : Icon(
                        recording ? Icons.stop_circle : Icons.mic_none,
                        color: recording ? NexoraColors.danger : null,
                      ),
              ),
            if (recording)
              Expanded(
                child: Padding(
                  padding: const EdgeInsets.symmetric(vertical: 12),
                  child: Text(
                    '● ${s.t('Recording', 'កំពុងថត')} ${recSeconds ~/ 60}:${(recSeconds % 60).toString().padLeft(2, '0')} — ${s.t('tap stop to send', 'ចុចបញ្ឈប់ដើម្បីផ្ញើ')}',
                    style: const TextStyle(
                      color: NexoraColors.danger,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ),
              )
            else
              Expanded(
                child: TextField(
                  controller: controller,
                  minLines: 1,
                  maxLines: 5,
                  textCapitalization: TextCapitalization.sentences,
                  decoration: InputDecoration(
                    hintText: s.t('Write a reply…', 'សរសេរចម្លើយ…'),
                    contentPadding: const EdgeInsets.symmetric(
                      horizontal: 14,
                      vertical: 10,
                    ),
                  ),
                ),
              ),
            const SizedBox(width: 6),
            IconButton.filled(
              onPressed: sending ? null : onSend,
              icon: sending
                  ? const SizedBox(
                      width: 18,
                      height: 18,
                      child: CircularProgressIndicator(
                        strokeWidth: 2,
                        color: Colors.white,
                      ),
                    )
                  : const Icon(Icons.send),
            ),
          ],
        ),
      ),
    );
  }
}

/// Plays a voice message (customer's voice note, a seller's recording, or the AI's spoken reply). The audio is fetched
/// with the app's sign-in on first play and kept in a temporary file.
class _VoicePlayer extends ConsumerStatefulWidget {
  final String messageId;
  final double seconds;
  final bool light;
  const _VoicePlayer({
    required this.messageId,
    required this.seconds,
    required this.light,
  });

  @override
  ConsumerState<_VoicePlayer> createState() => _VoicePlayerState();
}

class _VoicePlayerState extends ConsumerState<_VoicePlayer> {
  final _player = AudioPlayer();
  String? _file;
  bool _loading = false;
  bool _playing = false;
  StreamSubscription<PlayerState>? _sub;

  @override
  void initState() {
    super.initState();
    _sub = _player.onPlayerStateChanged.listen((st) {
      if (mounted) setState(() => _playing = st == PlayerState.playing);
    });
  }

  @override
  void dispose() {
    _sub?.cancel();
    _player.dispose();
    super.dispose();
  }

  Future<void> _toggle() async {
    if (_playing) {
      await _player.stop();
      return;
    }
    try {
      if (_file == null) {
        setState(() => _loading = true);
        final bytes = await ref
            .read(inboxActionsProvider)
            .voiceBytes(widget.messageId);
        final dir = await getTemporaryDirectory();
        final f = File('${dir.path}/autobooks_voice_${widget.messageId}.mp3');
        await f.writeAsBytes(bytes, flush: true);
        _file = f.path;
      }
      await _player.play(DeviceFileSource(_file!));
    } catch (_) {
      if (mounted)
        showSnack(
          context,
          AppStrings.of(ref).t(
            'This voice message could not be played.',
            'មិនអាចចាក់សារសំឡេងនេះបានទេ។',
          ),
          error: true,
        );
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final color = widget.light ? Colors.white : NexoraColors.primaryBlue;
    final secs = widget.seconds.round();
    return Padding(
      padding: const EdgeInsets.only(bottom: 4),
      child: InkWell(
        onTap: _loading ? null : _toggle,
        borderRadius: BorderRadius.circular(20),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
          decoration: BoxDecoration(
            color: color.withValues(alpha: 0.14),
            borderRadius: BorderRadius.circular(20),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              _loading
                  ? SizedBox(
                      width: 20,
                      height: 20,
                      child: CircularProgressIndicator(
                        strokeWidth: 2,
                        color: color,
                      ),
                    )
                  : Icon(
                      _playing ? Icons.stop : Icons.play_arrow,
                      color: color,
                      size: 22,
                    ),
              const SizedBox(width: 6),
              Icon(Icons.graphic_eq, color: color, size: 18),
              const SizedBox(width: 6),
              Text(
                '${secs ~/ 60}:${(secs % 60).toString().padLeft(2, '0')}',
                style: TextStyle(color: color, fontWeight: FontWeight.w600),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
