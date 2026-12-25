import 'dart:io' show Platform;
import 'package:flutter/foundation.dart';

class AppConfig {
  static const String _envApiUrl = String.fromEnvironment(
    'API_BASE_URL',
    defaultValue: '',
  );

  /// True when the app was built with --dart-define=API_BASE_URL (a real server address).
  static bool get hasBuiltInApiUrl => _envApiUrl.isNotEmpty;

  static String get defaultApiBaseUrl {
    if (_envApiUrl.isNotEmpty) return normalizeApiBaseUrl(_envApiUrl);
    if (kIsWeb) return 'http://127.0.0.1:4000/api/v1';
    try {
      if (Platform.isAndroid) return 'http://10.0.2.2:4000/api/v1';
    } catch (_) {}
    return 'http://127.0.0.1:4000/api/v1';
  }

  /// Accepts shorthand Wi-Fi IPs or full URLs:
  /// - "192.168.1.4" -> "http://192.168.1.4:4000/api/v1"
  /// - "192.168.1.4:4000" -> "http://192.168.1.4:4000/api/v1"
  /// - "http://192.168.1.4:4000/api/v1/" -> "http://192.168.1.4:4000/api/v1"
  static String normalizeApiBaseUrl(String raw) {
    var value = raw.trim().replaceAll(RegExp(r'/+$'), '');
    if (value.isEmpty) return defaultApiBaseUrl;

    if (!value.startsWith('http://') && !value.startsWith('https://')) {
      value = 'http://$value';
    }

    final uri = Uri.tryParse(value);
    if (uri == null || uri.host.isEmpty) return value;

    final hasPort = uri.hasPort;
    final hasPath = uri.path.isNotEmpty && uri.path != '/';
    final normalizedUri = uri.replace(
      port: hasPort ? uri.port : (uri.scheme == 'http' ? 4000 : null),
      path: hasPath ? uri.path : '/api/v1',
    );
    return normalizedUri.toString().replaceAll(RegExp(r'/+$'), '');
  }

  static const Duration connectTimeout = Duration(seconds: 15);
  static const Duration receiveTimeout = Duration(seconds: 25);
}
