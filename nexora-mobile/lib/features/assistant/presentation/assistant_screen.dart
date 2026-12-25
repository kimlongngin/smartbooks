import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_tts/flutter_tts.dart';
import 'package:go_router/go_router.dart';
import 'package:path_provider/path_provider.dart';
import 'package:record/record.dart';
import 'package:speech_to_text/speech_to_text.dart' as stt;
import '../../../core/l10n/app_strings.dart';
import '../../../core/network/api_client.dart';
import '../../../core/theme/app_theme.dart';
import '../../../core/widgets/pdf_view.dart';
import '../../../core/widgets/ui.dart';
import '../../auth/domain/auth_models.dart';
import '../../auth/presentation/auth_provider.dart';
import '../../products/presentation/product_widgets.dart';

/// One message in the assistant chat. Answers carry structured parts from the server: tables, product cards
/// with photos, links into app screens and notices (e.g. "not part of your access").
class ChatMsg {
  final bool fromUser;
  final String text;
  final String source; // ai | summary | policy | error
  final List<Map<String, dynamic>> blocks;
  final List<String> followUps;
  final String question;
  final DateTime at;
  ChatMsg({
    required this.fromUser,
    required this.text,
    this.source = 'ai',
    this.blocks = const [],
    this.followUps = const [],
    this.question = '',
    DateTime? at,
  }) : at = at ?? DateTime.now();
}

/// The conversation survives opening a linked screen and coming back.
final assistantChatProvider = StateProvider<List<ChatMsg>>((ref) => []);

/// Screens that live in the bottom tabs: open them with go (a push from here would land behind this page).
const _tabRoutes = {
  '/home', '/inbox', '/orders', '/approvals', '/pos', '/finance', '/finance/receivables', '/finance/payments', '/finance/close', //
  '/me/attendance', '/me/leave', '/me/payslips', '/more',
};

IconData _icon(String name) => switch (name) {
      'inventory_2' => Icons.inventory_2_outlined,
      'warehouse' => Icons.warehouse_outlined,
      'account_balance_wallet' => Icons.account_balance_wallet_outlined,
      'receipt_long' => Icons.receipt_long_outlined,
      'payments' => Icons.payments_outlined,
      'insights' => Icons.insights_outlined,
      'event_busy' => Icons.event_busy_outlined,
      'schedule' => Icons.schedule_outlined,
      'forum' => Icons.forum_outlined,
      'request_quote' => Icons.request_quote_outlined,
      'fact_check' => Icons.fact_check_outlined,
      _ => Icons.open_in_new,
    };

/// Ask about your own work in English or Khmer. The server answers from your role's data only.
class AssistantScreen extends ConsumerStatefulWidget {
  const AssistantScreen({super.key});

  @override
  ConsumerState<AssistantScreen> createState() => _AssistantScreenState();
}

class _AssistantScreenState extends ConsumerState<AssistantScreen> {
  final _ctrl = TextEditingController();
  final _scroll = ScrollController();
  final _speech = stt.SpeechToText();
  final _recorder = AudioRecorder();
  final _tts = FlutterTts();
  bool _sending = false;
  bool _speechReady = false;
  bool _listening = false;
  bool _recordingWhisper = false;
  bool _transcribing = false;
  String _voiceLocale = 'auto'; // 'auto' | 'en_US' | 'km_KH' | 'zh_CN'
  String? _detectedLang;
  DateTime? _speakingAt;
  final List<String> _queue = [];

  String _detectScript(String text) {
    if (RegExp(r'[\u1780-\u17FF]').hasMatch(text)) return 'km';
    if (RegExp(r'[\u4E00-\u9FFF]').hasMatch(text)) return 'zh';
    return 'en';
  }

  @override
  void initState() {
    super.initState();
    _tts.setCompletionHandler(() {
      if (mounted) setState(() => _speakingAt = null);
    });
    _tts.setErrorHandler((_) {
      if (mounted) setState(() => _speakingAt = null);
    });
    _toEnd(jump: true);
  }

  @override
  void dispose() {
    _speech.stop();
    _recorder.dispose();
    _tts.stop();
    _ctrl.dispose();
    _scroll.dispose();
    super.dispose();
  }

  Future<void> _toggleListen() async {
    final s = AppStrings.of(ref);

    // Stop active recording -> transcribe via local Khmer Whisper / Whisper-large-v3-turbo
    if (_recordingWhisper) {
      setState(() {
        _recordingWhisper = false;
        _listening = false;
        _transcribing = true;
      });
      try {
        final path = await _recorder.stop();
        if (path != null && File(path).existsSync()) {
          final bytes = await File(path).readAsBytes();
          unawaited(File(path).delete().catchError((_) => File(path)));
          if (bytes.isNotEmpty) {
            final res = await ref.read(apiClientProvider).postJson('/assistant/transcribe', data: {
              'audioBase64': base64Encode(bytes),
              'mimeType': 'audio/wav',
              'languageHint': _voiceLocale == 'km_KH' ? 'km' : 'auto',
            });
            final text = res.str('text').trim();
            final lang = res.str('language');
            if (mounted && text.isNotEmpty) {
              setState(() => _detectedLang = lang.isNotEmpty ? lang : _detectScript(text));
              _send(text);
            } else if (mounted) {
              showSnack(context, s.t('No speech detected. Try speaking closer to the mic.', 'មិនឮសំឡេងទេ។ សូមនិយាយជិតមីក្រូហ្វូនបន្តិច។'), error: true);
            }
          }
        }
      } on ApiException catch (e) {
        if (mounted) showSnack(context, e.message, error: true);
      } catch (e) {
        if (mounted) showSnack(context, e.toString(), error: true);
      } finally {
        if (mounted) setState(() => _transcribing = false);
      }
      return;
    }

    if (_listening) {
      await _speech.stop();
      if (mounted) setState(() => _listening = false);
      final spoken = _ctrl.text.trim();
      if (spoken.isNotEmpty) _send(spoken);
      return;
    }
    await _tts.stop();
    if (mounted) setState(() => _speakingAt = null);

    // For Khmer (km_KH) and Auto (KM/EN/ZH), record native M4A audio and transcribe with local Khmer_Whisper_Final / Whisper-large-v3-turbo!
    // (iOS Apple Speech does NOT include Khmer natively.)
    if (_voiceLocale == 'km_KH' || _voiceLocale == 'auto') {
      final hasPerm = await _recorder.hasPermission();
      if (!hasPerm) {
        if (mounted) {
          showSnack(context, s.t('Microphone permission is needed to speak to AI.', 'ត្រូវការសិទ្ធិមីក្រូហ្វូនដើម្បីនិយាយសួរ AI។'), error: true);
        }
        return;
      }
      final dir = await getTemporaryDirectory();
      final outPath = '${dir.path}/autobooks_voice_${DateTime.now().millisecondsSinceEpoch}.wav';
      await _recorder.start(
        const RecordConfig(encoder: AudioEncoder.wav, sampleRate: 16000, numChannels: 1),
        path: outPath,
      );
      if (mounted) {
        setState(() {
          _recordingWhisper = true;
          _listening = true;
        });
      }
      return;
    }

    // Explicit EN or ZH: use fast on-device speech recognition
    if (!_speechReady) {
      _speechReady = await _speech.initialize(
        onStatus: (status) {
          if (status == 'done' || status == 'notListening') {
            if (mounted && _listening) {
              setState(() => _listening = false);
              final spoken = _ctrl.text.trim();
              if (spoken.isNotEmpty) _send(spoken);
            }
          }
        },
        onError: (err) {
          if (mounted) {
            setState(() => _listening = false);
            if (err.errorMsg != 'error_speech_timeout' && err.errorMsg != 'error_no_match') {
              showSnack(context, '${s.t('Voice error', 'កំហុសសំឡេង')}: ${err.errorMsg}', error: true);
            }
          }
        },
      );
    }
    if (!_speechReady) {
      if (mounted) {
        showSnack(context, s.t('Microphone permission is needed to speak to AI.', 'ត្រូវការសិទ្ធិមីក្រូហ្វូនដើម្បីនិយាយសួរ AI។'), error: true);
      }
      return;
    }

    setState(() => _listening = true);
    await _speech.listen(
      localeId: _voiceLocale,
      listenOptions: stt.SpeechListenOptions(partialResults: true, cancelOnError: true),
      onResult: (res) {
        if (!mounted) return;
        _ctrl.text = res.recognizedWords;
        _ctrl.selection = TextSelection.fromPosition(TextPosition(offset: _ctrl.text.length));
        if (res.recognizedWords.trim().isNotEmpty) {
          setState(() => _detectedLang = _detectScript(res.recognizedWords));
        }
        if (res.finalResult && res.recognizedWords.trim().isNotEmpty) {
          setState(() => _listening = false);
          _send(res.recognizedWords.trim());
        }
      },
    );
  }

  Future<void> _speakReply(ChatMsg msg) async {
    if (_speakingAt == msg.at) {
      await _tts.stop();
      if (mounted) setState(() => _speakingAt = null);
      return;
    }
    await _tts.stop();
    final clean = msg.text.replaceAll('**', '').replaceAll(RegExp(r'[#*_`>|]'), ' ').replaceAll(RegExp(r'\s+'), ' ').trim();
    if (clean.isEmpty) return;
    final lang = _detectScript(clean);
    await _tts.setLanguage(lang == 'km' ? 'km-KH' : lang == 'zh' ? 'zh-CN' : 'en-US');
    await _tts.setSpeechRate(0.5);
    if (mounted) setState(() => _speakingAt = msg.at);
    await _tts.speak(clean);
  }

  List<(IconData, String)> _suggestions(AppStrings s, Persona? p) => switch (p) {
        Persona.owner => [
            (Icons.trending_up, s.t('How is the business this month?', 'អាជីវកម្មខែនេះយ៉ាងម៉េច?')),
            (Icons.account_balance_wallet_outlined, s.t('Who owes us the most?', 'អ្នកណាជំពាក់យើងច្រើនជាងគេ?')),
            (Icons.inventory_2_outlined, s.t('What is running low on stock?', 'ទំនិញអ្វីជិតអស់?')),
            (Icons.local_fire_department_outlined, s.t('What sells best this month?', 'អ្វីលក់ដាច់ជាងគេខែនេះ?')),
          ],
        Persona.sales => [
            (Icons.trending_up, s.t('How are my sales today?', 'ការលក់ខ្ញុំថ្ងៃនេះយ៉ាងម៉េច?')),
            (Icons.account_balance_wallet_outlined, s.t('Which customers still owe me?', 'អតិថិជនណាខ្លះនៅជំពាក់?')),
            (Icons.local_fire_department_outlined, s.t('What sells best this month?', 'អ្វីលក់ដាច់ជាងគេខែនេះ?')),
            (Icons.search, s.t('Show me products', 'បង្ហាញទំនិញ')),
          ],
        Persona.accountant => [
            (Icons.warning_amber_rounded, s.t('How much is overdue?', 'ប្រាក់ហួសកាលកំណត់ប៉ុន្មាន?')),
            (Icons.payments_outlined, s.t('Payments received this month by method', 'ប្រាក់ទទួលបានខែនេះតាមវិធីបង់')),
            (Icons.compare_arrows, s.t('Compare sales with last month', 'ប្រៀបធៀបការលក់នឹងខែមុន')),
          ],
        Persona.employee => [
            (Icons.event_busy_outlined, s.t('How many leave days do I have?', 'ខ្ញុំនៅសល់ច្បាប់ប៉ុន្មានថ្ងៃ?')),
            (Icons.schedule_outlined, s.t('Was I late this month?', 'ខែនេះខ្ញុំយឺតទេ?')),
            (Icons.account_balance_wallet_outlined, s.t('What was my last net pay?', 'ប្រាក់ខែចុងក្រោយប៉ុន្មាន?')),
          ],
        null => const [],
      };

  Future<void> _send([String? preset]) async {
    final text = (preset ?? _ctrl.text).trim();
    if (text.isEmpty) return;
    if (preset == null) _ctrl.clear();
    if (_sending) {
      setState(() => _queue.add(text));
      return;
    }
    await _runQuestion(text);
  }

  Future<void> _runQuestion(String text) async {
    final persona = ref.read(activePersonaProvider);
    final chat = ref.read(assistantChatProvider.notifier);
    final history = [
      for (final m in chat.state.where((m) => m.source == 'ai' || m.fromUser)) {'role': m.fromUser ? 'user' : 'assistant', 'content': m.text},
    ];
    chat.state = [...chat.state, ChatMsg(fromUser: true, text: text)];
    if (mounted) setState(() => _sending = true);
    _toEnd();
    try {
      final res = await ref.read(apiClientProvider).postJson('/mobile/ai/chat', data: {
        'message': text,
        'persona': ?persona?.code,
        'history': history.length > 6 ? history.sublist(history.length - 6) : history,
      });
      chat.state = [
        ...chat.state,
        ChatMsg(
          fromUser: false,
          text: res.str('reply'),
          source: res.str('source').isEmpty ? 'ai' : res.str('source'),
          blocks: res.list('blocks'),
          followUps: [for (final f in (res['followUps'] as List? ?? const [])) f.toString()],
          question: text,
        ),
      ];
    } catch (e) {
      chat.state = [...chat.state, ChatMsg(fromUser: false, text: e.toString(), source: 'error', question: text)];
    } finally {
      if (mounted) {
        if (_queue.isNotEmpty) {
          final next = _queue.removeAt(0);
          setState(() {});
          _toEnd();
          unawaited(_runQuestion(next));
        } else {
          setState(() => _sending = false);
          _toEnd();
        }
      }
    }
  }

  void _toEnd({bool jump = false}) {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!_scroll.hasClients) return;
      final end = _scroll.position.maxScrollExtent;
      jump ? _scroll.jumpTo(end) : _scroll.animateTo(end, duration: const Duration(milliseconds: 250), curve: Curves.easeOut);
    });
  }

  void _openRoute(String route) {
    if (_tabRoutes.contains(route)) {
      context.go(route);
    } else {
      context.push(route);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(ref);
    final persona = ref.watch(activePersonaProvider);
    final messages = ref.watch(assistantChatProvider);
    final firstName = (ref.watch(authProvider).bootstrap?.user.name ?? '').split(' ').first;
    final lastAnswer = messages.lastWhere((m) => !m.fromUser, orElse: () => ChatMsg(fromUser: true, text: ''));
    return Scaffold(
      appBar: AppBar(
        titleSpacing: 0,
        title: Row(children: [
          const _Avatar(size: 34),
          const SizedBox(width: 10),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(s.t('AutoBooks Assistant', 'ជំនួយការ AutoBooks'), style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w800)),
              if (persona != null)
                Text('${s.t('Answering as', 'ឆ្លើយជា')} ${s.personaName(persona)} · ${s.t('your data only', 'តែទិន្នន័យរបស់អ្នក')}',
                    style: const TextStyle(fontSize: 11.5, color: NexoraColors.mutedText)),
            ]),
          ),
        ]),
        actions: [
          if (messages.isNotEmpty)
            IconButton(
              tooltip: s.t('New chat', 'ជជែកថ្មី'),
              onPressed: () => ref.read(assistantChatProvider.notifier).state = [],
              icon: const Icon(Icons.add_comment_outlined),
            ),
        ],
      ),
      body: Column(
        children: [
          Expanded(
            child: messages.isEmpty
                ? ListView(
                    padding: const EdgeInsets.fromLTRB(20, 28, 20, 20),
                    children: [
                      const Center(child: _Avatar(size: 64)),
                      const SizedBox(height: 14),
                      Text(
                        firstName.isEmpty ? s.t('How can I help?', 'តើខ្ញុំអាចជួយអ្វីបាន?') : s.t('Hi $firstName, how can I help?', 'សួស្តី $firstName តើខ្ញុំអាចជួយអ្វីបាន?'),
                        textAlign: TextAlign.center,
                        style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w800),
                      ),
                      const SizedBox(height: 6),
                      Text(
                        s.t('Ask about sales, stock, money or your own work. I show tables, product photos and links, and you can print any answer.',
                            'សួរអំពីការលក់ ស្តុក ប្រាក់ ឬការងាររបស់អ្នក។ ខ្ញុំបង្ហាញតារាង រូបទំនិញ និងតំណ ហើយអ្នកអាចបោះពុម្ពចម្លើយបាន។'),
                        textAlign: TextAlign.center,
                        style: const TextStyle(color: NexoraColors.mutedText, height: 1.4),
                      ),
                      const SizedBox(height: 22),
                      for (final (icon, q) in _suggestions(s, persona))
                        Card(
                          margin: const EdgeInsets.only(bottom: 8),
                          child: ListTile(
                            leading: Icon(icon, color: NexoraColors.primaryBlue),
                            title: Text(q, style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 14)),
                            trailing: const Icon(Icons.north_east, size: 16, color: NexoraColors.mutedText),
                            onTap: () => _send(q),
                          ),
                        ),
                    ],
                  )
                : ListView.builder(
                    controller: _scroll,
                    padding: const EdgeInsets.fromLTRB(12, 12, 12, 8),
                    itemCount: messages.length + (_sending ? 1 : 0),
                    itemBuilder: (context, i) {
                      if (i == messages.length) return const _Typing();
                      final m = messages[i];
                      if (m.fromUser) return _UserBubble(m);
                      return _Answer(
                        msg: m,
                        showFollowUps: identical(m, lastAnswer) && !_sending,
                        speaking: _speakingAt == m.at,
                        onSpeak: () => _speakReply(m),
                        onAsk: _send,
                        onOpen: _openRoute,
                      );
                    },
                  ),
          ),
          SafeArea(
            top: false,
            child: Container(
              padding: const EdgeInsets.fromLTRB(12, 8, 8, 8),
              decoration: BoxDecoration(
                color: Theme.of(context).colorScheme.surface,
                border: Border(top: BorderSide(color: Theme.of(context).dividerColor.withValues(alpha: 0.3))),
              ),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  if (_queue.isNotEmpty)
                    Container(
                      margin: const EdgeInsets.only(bottom: 8),
                      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                      decoration: BoxDecoration(
                        color: NexoraColors.primaryBlue.withValues(alpha: 0.08),
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(color: NexoraColors.primaryBlue.withValues(alpha: 0.25)),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            children: [
                              Text(
                                s.t('Queued (${_queue.length})', 'កំពុងរង់ចាំ (${_queue.length})'),
                                style: const TextStyle(fontSize: 11.5, fontWeight: FontWeight.w800, color: NexoraColors.primaryBlue),
                              ),
                              const Spacer(),
                              InkWell(
                                onTap: () => setState(() => _queue.clear()),
                                child: Text(s.t('Clear', 'លុប'), style: const TextStyle(fontSize: 11.5, fontWeight: FontWeight.w700, color: NexoraColors.mutedText)),
                              ),
                            ],
                          ),
                          const SizedBox(height: 4),
                          Wrap(
                            spacing: 6,
                            runSpacing: 4,
                            children: [
                              for (var qi = 0; qi < _queue.length; qi++)
                                InputChip(
                                  visualDensity: VisualDensity.compact,
                                  label: Text('${qi + 1}. ${_queue[qi]}', maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 11.5)),
                                  onDeleted: () => setState(() => _queue.removeAt(qi)),
                                ),
                            ],
                          ),
                        ],
                      ),
                    ),
                  // Voice language bar: Auto / EN / ខ្មែរ / 中文
                  Padding(
                    padding: const EdgeInsets.only(bottom: 6),
                    child: Row(
                      children: [
                        Text(s.t('Voice:', 'សំឡេង៖'), style: const TextStyle(fontSize: 11.5, fontWeight: FontWeight.w700, color: NexoraColors.mutedText)),
                        const SizedBox(width: 6),
                        for (final (code, label) in const [('auto', 'Auto'), ('en_US', 'EN'), ('km_KH', 'ខ្មែរ'), ('zh_CN', '中文')])
                          Padding(
                            padding: const EdgeInsets.only(right: 5),
                            child: InkWell(
                              borderRadius: BorderRadius.circular(8),
                              onTap: () => setState(() => _voiceLocale = code),
                              child: Container(
                                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                                decoration: BoxDecoration(
                                  color: _voiceLocale == code ? NexoraColors.primaryBlue : NexoraColors.borderLight.withValues(alpha: 0.4),
                                  borderRadius: BorderRadius.circular(8),
                                ),
                                child: Text(
                                  label,
                                  style: TextStyle(
                                    fontSize: 11,
                                    fontWeight: FontWeight.w800,
                                    color: _voiceLocale == code ? Colors.white : NexoraColors.mutedText,
                                  ),
                                ),
                              ),
                            ),
                          ),
                        const Spacer(),
                        if (_detectedLang != null)
                          Container(
                            padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
                            decoration: BoxDecoration(
                              color: NexoraColors.success.withValues(alpha: 0.12),
                              borderRadius: BorderRadius.circular(99),
                            ),
                            child: Text(
                              _detectedLang == 'km' ? 'ខ្មែរ' : _detectedLang == 'zh' ? '中文' : 'EN',
                              style: const TextStyle(fontSize: 10.5, fontWeight: FontWeight.w800, color: NexoraColors.success),
                            ),
                          ),
                      ],
                    ),
                  ),
                  if (_transcribing)
                    Container(
                      margin: const EdgeInsets.only(bottom: 8),
                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                      decoration: BoxDecoration(
                        color: NexoraColors.primaryBlue.withValues(alpha: 0.1),
                        borderRadius: BorderRadius.circular(12),
                      ),
                      child: Row(
                        children: [
                          const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2)),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              s.t('Transcribing with AutoBooks Voice AI…', 'កំពុងបម្លែងសំឡេងជាអក្សរ (AutoBooks AI)…'),
                              style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: NexoraColors.primaryBlue),
                            ),
                          ),
                        ],
                      ),
                    ),
                  if (_listening)
                    Container(
                      margin: const EdgeInsets.only(bottom: 8),
                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                      decoration: BoxDecoration(
                        color: NexoraColors.danger.withValues(alpha: 0.1),
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(color: NexoraColors.danger.withValues(alpha: 0.3)),
                      ),
                      child: Row(
                        children: [
                          const Icon(Icons.graphic_eq, size: 18, color: NexoraColors.danger),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              _recordingWhisper
                                  ? s.t('Recording… tap Done when finished speaking', 'កំពុងថតសំឡេង… ចុច រួចរាល់ ពេលនិយាយចប់')
                                  : s.t('Listening… speak in EN, ខ្មែរ or 中文', 'កំពុងស្តាប់… សូមនិយាយ ខ្មែរ / EN / 中文'),
                              style: const TextStyle(fontSize: 12.5, fontWeight: FontWeight.w700, color: NexoraColors.danger),
                            ),
                          ),
                          if (_recordingWhisper)
                            FilledButton(
                              style: FilledButton.styleFrom(backgroundColor: NexoraColors.danger, visualDensity: VisualDensity.compact),
                              onPressed: _toggleListen,
                              child: Text(s.t('Done', 'រួចរាល់')),
                            ),
                        ],
                      ),
                    ),
                  Row(children: [
                    Expanded(
                      child: TextField(
                        controller: _ctrl,
                        minLines: 1,
                        maxLines: 4,
                        textInputAction: TextInputAction.send,
                        decoration: InputDecoration(
                          hintText: s.t('Ask or tap mic to speak…', 'សួរ ឬចុចមីក្រូហ្វូនដើម្បីនិយាយ…'),
                          isDense: true,
                          contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
                          border: OutlineInputBorder(borderRadius: BorderRadius.circular(24)),
                        ),
                        onSubmitted: (_) => _send(),
                      ),
                    ),
                    const SizedBox(width: 6),
                    IconButton.filledTonal(
                      key: const Key('assistant-mic'),
                      tooltip: _listening ? s.t('Stop listening', 'ឈប់ស្តាប់') : s.t('Speak to Ask AI', 'និយាយសួរ AI'),
                      style: _listening
                          ? IconButton.styleFrom(backgroundColor: NexoraColors.danger, foregroundColor: Colors.white)
                          : null,
                      onPressed: _toggleListen,
                      icon: Icon(_listening ? Icons.mic_off : Icons.mic),
                    ),
                    const SizedBox(width: 4),
                    IconButton.filled(
                      key: const Key('assistant-send'),
                      tooltip: _sending ? s.t('Queue question', 'ដាក់ក្នុងជួររង់ចាំ') : s.t('Send', 'ផ្ញើ'),
                      onPressed: _send,
                      icon: Icon(_sending ? Icons.playlist_add : Icons.arrow_upward),
                    ),
                  ]),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _Avatar extends StatelessWidget {
  const _Avatar({required this.size});
  final double size;
  @override
  Widget build(BuildContext context) => Container(
        width: size,
        height: size,
        decoration: const BoxDecoration(
          shape: BoxShape.circle,
          gradient: LinearGradient(colors: [NexoraColors.primaryBlue, NexoraColors.accentPurple]),
        ),
        child: Icon(Icons.auto_awesome, color: Colors.white, size: size * 0.5),
      );
}

class _UserBubble extends StatelessWidget {
  const _UserBubble(this.m);
  final ChatMsg m;
  @override
  Widget build(BuildContext context) => Align(
        alignment: Alignment.centerRight,
        child: Container(
          margin: const EdgeInsets.only(bottom: 12, left: 48),
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
          decoration: const BoxDecoration(
            color: NexoraColors.primaryBlue,
            borderRadius: BorderRadius.only(
              topLeft: Radius.circular(16),
              topRight: Radius.circular(16),
              bottomLeft: Radius.circular(16),
              bottomRight: Radius.circular(4),
            ),
          ),
          child: SelectableText(m.text, style: const TextStyle(color: Colors.white, height: 1.4)),
        ),
      );
}

/// Three pulsing dots while the answer is on its way.
class _Typing extends StatefulWidget {
  const _Typing();
  @override
  State<_Typing> createState() => _TypingState();
}

class _TypingState extends State<_Typing> with SingleTickerProviderStateMixin {
  late final AnimationController _c = AnimationController(vsync: this, duration: const Duration(milliseconds: 1200))..repeat();
  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.only(bottom: 12),
        child: Row(children: [
          const _Avatar(size: 28),
          const SizedBox(width: 8),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
            decoration: BoxDecoration(color: Theme.of(context).colorScheme.surfaceContainerHighest, borderRadius: BorderRadius.circular(16)),
            child: AnimatedBuilder(
              animation: _c,
              builder: (_, _) => Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  for (var i = 0; i < 3; i++)
                    Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 2),
                      child: Opacity(
                        opacity: 0.3 + 0.7 * (((_c.value * 3 - i) % 3) < 1 ? 1 - ((_c.value * 3 - i) % 3) : 0),
                        child: const CircleAvatar(radius: 3.5, backgroundColor: NexoraColors.mutedText),
                      ),
                    ),
                ],
              ),
            ),
          ),
        ]),
      );
}

/// Bold (**text**), bullets ("- ") and headings ("### ") from the model, drawn as rich text.
class _RichAnswer extends StatelessWidget {
  const _RichAnswer(this.text);
  final String text;

  List<InlineSpan> _inline(String line, TextStyle base) {
    final spans = <InlineSpan>[];
    final re = RegExp(r'\*\*(.+?)\*\*');
    var last = 0;
    for (final m in re.allMatches(line)) {
      if (m.start > last) spans.add(TextSpan(text: line.substring(last, m.start)));
      spans.add(TextSpan(text: m.group(1), style: base.copyWith(fontWeight: FontWeight.w800)));
      last = m.end;
    }
    if (last < line.length) spans.add(TextSpan(text: line.substring(last)));
    return spans;
  }

  @override
  Widget build(BuildContext context) {
    final base = DefaultTextStyle.of(context).style.copyWith(height: 1.45, fontSize: 14.5);
    final lines = text.trim().split('\n');
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        for (final raw in lines)
          if (raw.trim().isEmpty)
            const SizedBox(height: 6)
          else if (RegExp(r'^\s*[-*•]\s+').hasMatch(raw))
            Padding(
              padding: const EdgeInsets.only(left: 4, bottom: 3),
              child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Padding(padding: const EdgeInsets.only(top: 8, right: 8), child: CircleAvatar(radius: 2.5, backgroundColor: base.color ?? Colors.black)),
                Expanded(child: SelectableText.rich(TextSpan(style: base, children: _inline(raw.replaceFirst(RegExp(r'^\s*[-*•]\s+'), ''), base)))),
              ]),
            )
          else if (raw.startsWith('#'))
            Padding(
              padding: const EdgeInsets.only(top: 4, bottom: 2),
              child: Text(raw.replaceFirst(RegExp(r'^#+\s*'), ''), style: base.copyWith(fontWeight: FontWeight.w800, fontSize: 15.5)),
            )
          else
            Padding(padding: const EdgeInsets.only(bottom: 2), child: SelectableText.rich(TextSpan(style: base, children: _inline(raw, base)))),
      ],
    );
  }
}

class _Answer extends ConsumerWidget {
  const _Answer({
    required this.msg,
    required this.showFollowUps,
    required this.speaking,
    required this.onSpeak,
    required this.onAsk,
    required this.onOpen,
  });
  final ChatMsg msg;
  final bool showFollowUps;
  final bool speaking;
  final VoidCallback onSpeak;
  final void Function(String) onAsk;
  final void Function(String) onOpen;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final isError = msg.source == 'error';
    final isPolicy = msg.source == 'policy';
    final printable = !isError && (msg.text.isNotEmpty || msg.blocks.any((b) => b.str('type') == 'table' || b.str('type') == 'products'));
    return Padding(
      padding: const EdgeInsets.only(bottom: 14),
      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        const _Avatar(size: 28),
        const SizedBox(width: 8),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Row(children: [
              Text(s.t('AutoBooks', 'AutoBooks'), style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 13)),
              const SizedBox(width: 6),
              Text(fmtTime(msg.at), style: const TextStyle(fontSize: 11.5, color: NexoraColors.mutedText)),
              if (msg.source == 'summary') ...[
                const SizedBox(width: 6),
                StatusPill(s.t('AI offline · summary', 'AI បិទ · សង្ខេប'), color: NexoraColors.warning),
              ],
              const Spacer(),
              if (!isError && msg.text.isNotEmpty)
                InkWell(
                  borderRadius: BorderRadius.circular(8),
                  onTap: onSpeak,
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Icon(
                          speaking ? Icons.stop_circle_outlined : Icons.volume_up_outlined,
                          size: 16,
                          color: speaking ? NexoraColors.primaryBlue : NexoraColors.mutedText,
                        ),
                        const SizedBox(width: 3),
                        Text(
                          speaking ? s.t('Stop', 'ឈប់') : s.t('Listen', 'ស្តាប់'),
                          style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w700, color: speaking ? NexoraColors.primaryBlue : NexoraColors.mutedText),
                        ),
                      ],
                    ),
                  ),
                ),
            ]),
            const SizedBox(height: 4),
            if (isError || isPolicy)
              Container(
                width: double.infinity,
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: (isError ? NexoraColors.danger : NexoraColors.warning).withValues(alpha: 0.1),
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(color: (isError ? NexoraColors.danger : NexoraColors.warning).withValues(alpha: 0.35)),
                ),
                child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Icon(isError ? Icons.error_outline : Icons.lock_outline, size: 18, color: isError ? NexoraColors.danger : NexoraColors.warning),
                  const SizedBox(width: 8),
                  Expanded(child: Text(msg.text, style: const TextStyle(height: 1.4))),
                ]),
              )
            else if (msg.text.isNotEmpty)
              _RichAnswer(msg.text),
            for (final b in msg.blocks) ...[
              const SizedBox(height: 10),
              switch (b.str('type')) {
                'table' => _TableBlock(b),
                'products' => _ProductsBlock(b, onOpen: onOpen),
                'links' => _LinksBlock(b, onOpen: onOpen),
                'notice' => _NoticeBlock(b),
                _ => const SizedBox.shrink(),
              },
            ],
            const SizedBox(height: 4),
            Row(children: [
              if (!isError)
                _MiniAction(
                  icon: Icons.copy_rounded,
                  label: s.t('Copy', 'ចម្លង'),
                  onTap: () async {
                    await Clipboard.setData(ClipboardData(text: _plain(msg)));
                    if (context.mounted) showSnack(context, s.t('Copied', 'បានចម្លង'));
                  },
                ),
              if (printable)
                _MiniAction(
                  icon: Icons.print_outlined,
                  label: s.t('Print', 'បោះពុម្ព'),
                  onTap: () => openPdf(
                    context,
                    title: s.t('Assistant answer', 'ចម្លើយជំនួយការ'),
                    path: '/mobile/ai/print',
                    fileName: 'nexora-assistant.pdf',
                    body: {'question': msg.question, 'reply': msg.text, 'blocks': msg.blocks.where((b) => b.str('type') != 'links').toList()},
                  ),
                ),
              if (isError)
                _MiniAction(icon: Icons.refresh, label: s.t('Try again', 'សាកម្តងទៀត'), onTap: () => onAsk(msg.question)),
            ]),
            if (showFollowUps && msg.followUps.isNotEmpty)
              Wrap(spacing: 6, runSpacing: 6, children: [
                for (final f in msg.followUps)
                  ActionChip(
                    avatar: const Icon(Icons.subdirectory_arrow_right, size: 16),
                    label: Text(f, style: const TextStyle(fontSize: 12.5)),
                    onPressed: () => onAsk(f),
                  ),
              ]),
          ]),
        ),
      ]),
    );
  }

  /// The answer as plain text for the clipboard, tables included.
  static String _plain(ChatMsg m) {
    final out = StringBuffer(m.text.replaceAll('**', '').trim());
    for (final b in m.blocks) {
      final type = b.str('type');
      if (type == 'table') {
        out.write('\n\n${b.str('title')}\n');
        out.write('${(b['columns'] as List? ?? const []).join(' | ')}\n');
        for (final r in (b['rows'] as List? ?? const [])) {
          out.write('${(r as List).join(' | ')}\n');
        }
        if (b.str('footer').isNotEmpty) out.write(b.str('footer'));
      } else if (type == 'products') {
        out.write('\n\n${b.str('title')}\n');
        for (final p in b.list('items')) {
          out.write('• ${p.str('name')} — ${fmtMoney(p.dbl('price') - p.dbl('discount'), p.str('currency'))}'
              '${p.flag('trackInventory') ? ' (${p.integer('available')} ${p.str('unit')})' : ''}\n');
        }
      } else if (type == 'notice') {
        out.write('\n\n${b.str('text')}');
      }
    }
    return out.toString().trim();
  }
}

class _MiniAction extends StatelessWidget {
  const _MiniAction({required this.icon, required this.label, required this.onTap});
  final IconData icon;
  final String label;
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context) => TextButton.icon(
        style: TextButton.styleFrom(
          foregroundColor: NexoraColors.mutedText,
          visualDensity: VisualDensity.compact,
          padding: const EdgeInsets.symmetric(horizontal: 8),
          textStyle: const TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600),
        ),
        onPressed: onTap,
        icon: Icon(icon, size: 16),
        label: Text(label),
      );
}

class _TableBlock extends StatelessWidget {
  const _TableBlock(this.b);
  final Map<String, dynamic> b;

  @override
  Widget build(BuildContext context) {
    final columns = [for (final c in (b['columns'] as List? ?? const [])) c.toString()];
    final rows = [
      for (final r in (b['rows'] as List? ?? const [])) [for (final c in (r as List)) c.toString()],
    ];
    final align = [for (final a in (b['align'] as List? ?? const [])) a.toString()];
    TextAlign ta(int i) => i < align.length ? (align[i] == 'right' ? TextAlign.right : align[i] == 'center' ? TextAlign.center : TextAlign.left) : TextAlign.left;
    final scheme = Theme.of(context).colorScheme;
    return Container(
      decoration: BoxDecoration(borderRadius: BorderRadius.circular(12), border: Border.all(color: scheme.outlineVariant)),
      clipBehavior: Clip.antiAlias,
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Container(
          width: double.infinity,
          color: scheme.surfaceContainerHighest,
          padding: const EdgeInsets.fromLTRB(12, 9, 12, 9),
          child: Row(children: [
            const Icon(Icons.table_chart_outlined, size: 16, color: NexoraColors.primaryBlue),
            const SizedBox(width: 6),
            Expanded(child: Text(b.str('title'), style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 13.5))),
          ]),
        ),
        SingleChildScrollView(
          scrollDirection: Axis.horizontal,
          child: ConstrainedBox(
            constraints: BoxConstraints(minWidth: MediaQuery.of(context).size.width - 70),
            child: Table(
              defaultColumnWidth: const IntrinsicColumnWidth(),
              defaultVerticalAlignment: TableCellVerticalAlignment.middle,
              children: [
                TableRow(
                  decoration: const BoxDecoration(color: NexoraColors.navy),
                  children: [
                    for (var i = 0; i < columns.length; i++)
                      Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                        child: Text(columns[i], textAlign: ta(i), style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w700, fontSize: 12.5)),
                      ),
                  ],
                ),
                for (var r = 0; r < rows.length; r++)
                  TableRow(
                    decoration: BoxDecoration(color: r.isOdd ? scheme.surfaceContainerLow : scheme.surface),
                    children: [
                      for (var i = 0; i < columns.length; i++)
                        Padding(
                          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                          child: Text(i < rows[r].length ? rows[r][i] : '', textAlign: ta(i), style: TextStyle(fontSize: 13, fontWeight: i == 0 ? FontWeight.w600 : null)),
                        ),
                    ],
                  ),
              ],
            ),
          ),
        ),
        if (b.str('footer').isNotEmpty)
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 8, 12, 10),
            child: Text(b.str('footer'), style: const TextStyle(fontSize: 12.5, color: NexoraColors.mutedText, fontWeight: FontWeight.w600)),
          ),
      ]),
    );
  }
}

class _ProductsBlock extends ConsumerWidget {
  const _ProductsBlock(this.b, {required this.onOpen});
  final Map<String, dynamic> b;
  final void Function(String) onOpen;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(ref);
    final items = b.list('items');
    final chatLink = b.strOrNull('chatLink');
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Row(children: [
        const Icon(Icons.inventory_2_outlined, size: 16, color: NexoraColors.primaryBlue),
        const SizedBox(width: 6),
        Expanded(child: Text('${b.str('title')} · ${items.length}', style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 13.5))),
      ]),
      const SizedBox(height: 6),
      for (final p in items)
        Card(
          margin: const EdgeInsets.only(bottom: 8),
          clipBehavior: Clip.antiAlias,
          child: InkWell(
            onTap: () => onOpen('/products/${p.str('id')}'),
            child: Padding(
              padding: const EdgeInsets.all(8),
              child: Row(children: [
                ProductImage(p.strOrNull('imageUrl'), width: 64, height: 64, radius: 10, iconSize: 24),
                const SizedBox(width: 10),
                Expanded(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(s.isKm && p.strOrNull('nameKm') != null ? p.str('nameKm') : p.str('name'),
                        maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 14)),
                    const SizedBox(height: 2),
                    Row(children: [
                      Text(fmtMoney(p.dbl('price') - p.dbl('discount'), p.str('currency')),
                          style: const TextStyle(fontWeight: FontWeight.w800, color: NexoraColors.primaryBlue)),
                      if (p.dbl('discount') > 0) ...[
                        const SizedBox(width: 6),
                        Text(fmtMoney(p.dbl('price'), p.str('currency')),
                            style: const TextStyle(fontSize: 12, color: NexoraColors.mutedText, decoration: TextDecoration.lineThrough)),
                      ],
                    ]),
                    const SizedBox(height: 4),
                    Wrap(spacing: 6, runSpacing: 4, children: [
                      if (p.flag('trackInventory'))
                        StatusPill(
                          '${p.integer('available')} ${p.str('unit')} ${s.t('left', 'នៅសល់')}',
                          color: p.integer('available') <= 0 ? NexoraColors.danger : (p.flag('lowStock') ? NexoraColors.warning : NexoraColors.success),
                        ),
                      if (p['soldThisMonth'] != null) StatusPill('${s.t('Sold', 'លក់')} ${p.integer('soldThisMonth')}', color: NexoraColors.accentPurple),
                      if (p['purchaseCost'] != null && p.dbl('purchaseCost') > 0)
                        StatusPill('${s.t('Cost', 'ដើម')} ${fmtMoney(p.dbl('purchaseCost'), p.str('currency'))}', color: NexoraColors.mutedText),
                    ]),
                  ]),
                ),
                if (chatLink != null)
                  IconButton(
                    tooltip: s.t('Copy buy-chat link for a customer', 'ចម្លងតំណឆាតទិញសម្រាប់អតិថិជន'),
                    icon: const Icon(Icons.share_outlined, size: 20),
                    onPressed: () async {
                      await Clipboard.setData(ClipboardData(text: '$chatLink?product=${p.str('id')}'));
                      if (context.mounted) {
                        showSnack(context, s.t('Chat link copied. Send it to the customer: they can ask and buy this product.', 'បានចម្លងតំណឆាត។ ផ្ញើទៅអតិថិជនដើម្បីសួរ និងទិញទំនិញនេះ។'));
                      }
                    },
                  )
                else
                  const Icon(Icons.chevron_right, color: NexoraColors.mutedText),
              ]),
            ),
          ),
        ),
    ]);
  }
}

class _LinksBlock extends StatelessWidget {
  const _LinksBlock(this.b, {required this.onOpen});
  final Map<String, dynamic> b;
  final void Function(String) onOpen;
  @override
  Widget build(BuildContext context) => Wrap(spacing: 6, runSpacing: 6, children: [
        for (final l in b.list('items'))
          OutlinedButton.icon(
            style: OutlinedButton.styleFrom(
              visualDensity: VisualDensity.compact,
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
              textStyle: const TextStyle(fontSize: 12.5, fontWeight: FontWeight.w700),
            ),
            onPressed: () => onOpen(l.str('route')),
            icon: Icon(_icon(l.str('icon')), size: 16),
            label: Text(l.str('label')),
          ),
      ]);
}

class _NoticeBlock extends StatelessWidget {
  const _NoticeBlock(this.b);
  final Map<String, dynamic> b;
  @override
  Widget build(BuildContext context) => Container(
        width: double.infinity,
        padding: const EdgeInsets.all(10),
        decoration: BoxDecoration(
          color: NexoraColors.warning.withValues(alpha: 0.1),
          borderRadius: BorderRadius.circular(10),
          border: Border.all(color: NexoraColors.warning.withValues(alpha: 0.35)),
        ),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          const Icon(Icons.lock_outline, size: 16, color: NexoraColors.warning),
          const SizedBox(width: 8),
          Expanded(child: Text(b.str('text'), style: const TextStyle(fontSize: 13, height: 1.35))),
        ]),
      );
}
