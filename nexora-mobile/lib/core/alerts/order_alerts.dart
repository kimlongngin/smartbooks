import 'dart:async';
import 'package:audioplayers/audioplayers.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_tts/flutter_tts.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../../features/auth/presentation/auth_provider.dart';
import '../network/api_client.dart';

/// Red badges for new orders and the "new order" sound, while the app is open.
/// online / ai: orders that came in after this person last opened Orders (or AI Sales);
/// table: table bills with food not served yet; quotes: accepted quotations waiting to become a sale.
class OrderAlerts {
  final int online, ai, table, quotes;
  final Map<String, dynamic>? latest;
  const OrderAlerts({this.online = 0, this.ai = 0, this.table = 0, this.quotes = 0, this.latest});
  int get orders => online + ai;
  int get total => online + ai + table + quotes;

  factory OrderAlerts.fromJson(Map<String, dynamic> j) {
    int n(String k) => (j[k] as num?)?.toInt() ?? 0;
    return OrderAlerts(online: n('online'), ai: n('ai'), table: n('table'), quotes: n('quotes'), latest: j['latest'] as Map<String, dynamic>?);
  }
}

const _soundKey = 'order_alert_sound';

/// Whether this phone rings and speaks for new orders (on unless the person switched it off).
final orderSoundProvider = StateNotifierProvider<_SoundSetting, bool>((ref) => _SoundSetting());

class _SoundSetting extends StateNotifier<bool> {
  _SoundSetting() : super(true) {
    SharedPreferences.getInstance().then((p) => state = p.getBool(_soundKey) ?? true);
  }
  Future<void> set(bool on) async {
    state = on;
    (await SharedPreferences.getInstance()).setBool(_soundKey, on);
  }
}

final orderAlertsProvider = NotifierProvider<OrderAlertsNotifier, OrderAlerts>(OrderAlertsNotifier.new);

class OrderAlertsNotifier extends Notifier<OrderAlerts> with WidgetsBindingObserver {
  Timer? _timer;
  ApiClient? _api;
  String? _lastAt;
  bool _first = true;

  @override
  OrderAlerts build() {
    final canRead = ref.watch(authProvider.select((a) => a.bootstrap?.permissions.canRead('sales_commerce') ?? false));
    _api = scopedApi(ref);
    _timer?.cancel();
    _first = true;
    _lastAt = null;
    WidgetsBinding.instance.removeObserver(this);
    if (!canRead) return const OrderAlerts();
    WidgetsBinding.instance.addObserver(this);
    _timer = Timer.periodic(const Duration(seconds: 15), (_) => refresh());
    ref.onDispose(() {
      _timer?.cancel();
      WidgetsBinding.instance.removeObserver(this);
    });
    Future.microtask(refresh);
    return const OrderAlerts();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) refresh();
  }

  Future<void> refresh() async {
    final api = _api;
    if (api == null) return;
    try {
      _apply(await api.getJson('/commerce/order-alerts'));
    } catch (_) {
      // Offline or signed out: keep the last badges.
    }
  }

  /// The person opened Orders (ALL) or AI Sales (AI): those orders are no longer new for them.
  Future<void> markSeen(String area) async {
    final api = _api;
    if (api == null || (area == 'AI' ? state.ai : state.orders) == 0) return;
    try {
      _apply(await api.postJson('/commerce/order-alerts/seen', data: {'area': area}));
    } catch (_) {}
  }

  void _apply(Map<String, dynamic> j) {
    final next = OrderAlerts.fromJson(j);
    final at = next.latest?['at'] as String?;
    // Ring once per arrival: never on the first check after opening the app.
    if (!_first && at != null && (_lastAt == null || at.compareTo(_lastAt!) > 0) && ref.read(orderSoundProvider)) {
      unawaited(OrderAlertSound.play(next.latest!));
    }
    _lastAt = at ?? _lastAt;
    _first = false;
    state = next;
  }
}

/// A recorded clip (chime, Khmer, English); for tables the phone's voice then says the table number.
class OrderAlertSound {
  static final _player = AudioPlayer();
  static final _tts = FlutterTts();
  static bool _ready = false;
  static bool _busy = false;

  static Future<void> _setup() async {
    if (_ready) return;
    _ready = true;
    // Ring even when the phone's silent switch is on: a seller must not miss an order.
    await _player.setAudioContext(AudioContextConfig(respectSilence: false, focus: AudioContextConfigFocus.mixWithOthers).build());
    await _tts.setSharedInstance(true);
    await _tts.setIosAudioCategory(
      IosTextToSpeechAudioCategory.playback,
      [IosTextToSpeechAudioCategoryOptions.mixWithOthers, IosTextToSpeechAudioCategoryOptions.duckOthers],
      IosTextToSpeechAudioMode.voicePrompt,
    );
    await _tts.awaitSpeakCompletion(true);
    await _tts.setSpeechRate(0.48);
  }

  static Future<void> play(Map<String, dynamic> latest) async {
    if (_busy) return;
    _busy = true;
    try {
      await _setup();
      final kind = latest['kind'] as String? ?? 'ORDER';
      final table = latest['table'] as String? ?? '';
      final addOn = ((latest['round'] as num?)?.toInt() ?? 1) > 1;
      // Recorded clip: chime, then the words in Khmer and English.
      final clip = switch (kind) {
        'TABLE' => addOn ? 'sounds/new-table-addon.m4a' : 'sounds/new-table-order.m4a',
        'AI' => 'sounds/new-ai-order.m4a',
        _ => 'sounds/new-order.m4a',
      };
      final done = _player.onPlayerComplete.first.timeout(const Duration(seconds: 9), onTimeout: () {});
      await _player.play(AssetSource(clip));
      await done;
      // The clip cannot know which table: the phone's voice says it.
      if (kind == 'TABLE' && table.isNotEmpty) {
        await _tts.setLanguage('en-US');
        await _tts.speak('Table $table');
      }
    } catch (_) {
      // Sound is a nice-to-have; the red badge still shows.
    } finally {
      _busy = false;
    }
  }
}

/// Wrap a list screen: a few seconds after it opens, its new orders stop counting as new (badge clears).
class MarkOrdersSeen extends ConsumerStatefulWidget {
  final String area;
  final Widget child;
  const MarkOrdersSeen({super.key, required this.area, required this.child});

  @override
  ConsumerState<MarkOrdersSeen> createState() => _MarkOrdersSeenState();
}

class _MarkOrdersSeenState extends ConsumerState<MarkOrdersSeen> {
  Timer? _timer;

  @override
  void initState() {
    super.initState();
    _timer = Timer(const Duration(seconds: 3), () => ref.read(orderAlertsProvider.notifier).markSeen(widget.area));
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => widget.child;
}
