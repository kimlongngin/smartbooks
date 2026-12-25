import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../core/network/api_client.dart';
import '../../../core/theme/app_theme.dart';
import '../../auth/presentation/auth_provider.dart';

typedef InboxQuery = ({String view, String status, String q});

/// GET /sales/inbox → { items, counts: {mine, unassigned, open, won, lost}, me }
final inboxListProvider = FutureProvider.autoDispose
    .family<Map<String, dynamic>, InboxQuery>((ref, query) {
      return scopedApi(ref).getJson(
        '/sales/inbox',
        queryParameters: {
          'view': query.view,
          'status': query.status,
          'q': query.q,
        },
      );
    });

/// GET /sales/inbox/:id → { conversation, timeline }
final conversationProvider = FutureProvider.autoDispose
    .family<Map<String, dynamic>, String>((ref, id) {
      return scopedApi(ref).getJson('/sales/inbox/$id');
    });

/// GET /sales/ai/conversations/:id → { enabled, mode, agentName, aiPaused, draft, pending, canUpdate }
final aiStateProvider = FutureProvider.autoDispose
    .family<Map<String, dynamic>, String>((ref, id) {
      return scopedApi(ref).getJson('/sales/ai/conversations/$id');
    });

class InboxActions {
  final ApiClient _api;
  InboxActions(this._api);

  Future<void> claim(String id) => _api.postJson('/sales/inbox/$id/claim');
  Future<void> setStatus(String id, String status, {String? lostReason}) =>
      _api.postJson(
        '/sales/inbox/$id/status',
        data: {'status': status, 'lostReason': ?lostReason},
      );
  Future<void> reply(String id, String text) =>
      _api.postJson('/sales/inbox/$id/reply', data: {'text': text});
  Future<Map<String, dynamic>> askAi(String id) => _api.postJson(
    '/sales/ai/conversations/$id/ask',
    queryParameters: {'wait': '1'},
  );
  Future<void> pauseAi(String id, bool paused) => _api.postJson(
    '/sales/ai/conversations/$id/pause',
    data: {'paused': paused},
  );
  Future<void> sendDraft(String turnId, {String? text}) =>
      _api.postJson('/sales/ai/turns/$turnId/send', data: {'text': ?text});
  Future<void> discardDraft(String turnId) =>
      _api.postJson('/sales/ai/turns/$turnId/discard');
  Future<void> endWebChat(String id) =>
      _api.postJson('/sales/ai/conversations/$id/web-chat/end');

  /// The seller's recording: the customer gets it as a voice note (Telegram, Messenger, web chat); the server
  /// transcribes it, and the text shows in the inbox.
  Future<void> sendVoice(
    String id,
    List<int> bytes, {
    String filename = 'voice.m4a',
    String contentType = 'audio/mp4',
  }) => _api.uploadFile(
    '/sales/inbox/$id/voice',
    bytes,
    filename: filename,
    contentType: contentType,
    field: 'audio',
  );

  /// A voice message of a conversation (MP3).
  Future<List<int>> voiceBytes(String messageId) =>
      _api.getBytes('/sales/inbox/messages/$messageId/audio');
}

final inboxActionsProvider = Provider<InboxActions>(
  (ref) => InboxActions(ref.watch(apiClientProvider)),
);

class ChannelStyle {
  final String label;
  final IconData icon;
  final Color color;
  const ChannelStyle(this.label, this.icon, this.color);

  static ChannelStyle of(String channel) {
    switch (channel) {
      case 'FACEBOOK_MESSENGER':
        return const ChannelStyle(
          'Messenger',
          Icons.chat_bubble,
          Color(0xFF0866FF),
        );
      case 'FACEBOOK_COMMENT':
        return const ChannelStyle(
          'Facebook comment',
          Icons.comment,
          Color(0xFF0866FF),
        );
      case 'INSTAGRAM_DM':
        return const ChannelStyle(
          'Instagram',
          Icons.camera_alt,
          Color(0xFFE1306C),
        );
      case 'INSTAGRAM_COMMENT':
        return const ChannelStyle(
          'Instagram comment',
          Icons.camera_alt_outlined,
          Color(0xFFE1306C),
        );
      case 'TIKTOK_COMMENT':
        return const ChannelStyle(
          'TikTok comment',
          Icons.music_note,
          Color(0xFF111827),
        );
      case 'TELEGRAM':
        return const ChannelStyle('Telegram', Icons.send, Color(0xFF229ED9));
      case 'WHATSAPP':
        return const ChannelStyle(
          'WhatsApp',
          Icons.phone_in_talk,
          Color(0xFF25D366),
        );
      case 'WEB_CHAT':
        return const ChannelStyle(
          'Web chat',
          Icons.language,
          NexoraColors.accentPurple,
        );
      default:
        return ChannelStyle(
          channel,
          Icons.forum_outlined,
          NexoraColors.mutedText,
        );
    }
  }
}
