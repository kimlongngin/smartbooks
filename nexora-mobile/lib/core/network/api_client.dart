import 'dart:convert';
import 'dart:typed_data';
import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../config/app_config.dart';
import '../storage/secure_storage.dart';

class ApiException implements Exception {
  final String message;
  final int? statusCode;

  /// True when the server could not be reached at all (offline, wrong URL, timeout).
  final bool isNetwork;

  /// The server's full error body, for screens that show details (such as which form fields need fixing).
  final Map<String, dynamic>? body;
  const ApiException(
    this.message, {
    this.statusCode,
    this.isNetwork = false,
    this.body,
  });

  bool get isUnauthorized => statusCode == 401;
  bool get isForbidden => statusCode == 403;

  @override
  String toString() => message;
}

class ApiClient {
  final SecureStorageService _storage;
  late final Dio dio;
  String _baseUrl = AppConfig.defaultApiBaseUrl;

  /// Called when the server says the session is no longer valid (401), so the app can sign out cleanly.
  void Function()? onUnauthorized;

  ApiClient(this._storage) {
    dio = Dio(
      BaseOptions(
        baseUrl: _baseUrl,
        connectTimeout: AppConfig.connectTimeout,
        receiveTimeout: AppConfig.receiveTimeout,
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
        },
      ),
    );

    dio.interceptors.add(
      InterceptorsWrapper(
        onRequest: (options, handler) async {
          final customUrl = await _storage.getApiBaseUrl();
          if (customUrl != null && customUrl.trim().isNotEmpty) {
            options.baseUrl = customUrl.trim().replaceAll(RegExp(r'/+$'), '');
            _baseUrl = options.baseUrl;
          }
          final token = await _storage.getAccessToken();
          if (token != null && token.isNotEmpty) {
            options.headers['Authorization'] = 'Bearer $token';
          }
          final companyId = await _storage.getCompanyId();
          // A caller may pin the company (e.g. syncing a sale saved offline in another workspace).
          if (companyId != null &&
              companyId.isNotEmpty &&
              !options.headers.containsKey('X-Company-Id')) {
            options.headers['X-Company-Id'] = companyId;
          }
          handler.next(options);
        },
        onError: (e, handler) {
          final path = e.requestOptions.path;
          if (e.response?.statusCode == 401 &&
              !path.startsWith('/mobile/auth/')) {
            onUnauthorized?.call();
          }
          handler.next(e);
        },
      ),
    );
    // Know the saved server before the first request, so pictures resolve from the start.
    _storage
        .getApiBaseUrl()
        .then((u) {
          if (u != null && u.trim().isNotEmpty)
            _baseUrl = u.trim().replaceAll(RegExp(r'/+$'), '');
        })
        .catchError((_) {});
  }

  /// The API address in use, e.g. http://192.168.1.4:4000/api/v1.
  String get baseUrl => _baseUrl;

  /// A full address for a picture the server stores as a path (e.g. /api/v1/public/commerce/media/…).
  /// Full http(s) addresses are kept as they are; anything else gives null.
  String? mediaUrl(String? path) => resolveMediaUrl(_baseUrl, path);

  Future<void> setBaseUrl(String url) async {
    final clean = AppConfig.normalizeApiBaseUrl(url);
    _baseUrl = clean;
    dio.options.baseUrl = clean;
    await _storage.saveApiBaseUrl(clean);
  }

  Future<bool> testConnection(String url) async {
    final clean = AppConfig.normalizeApiBaseUrl(url);
    try {
      final res = await Dio(
        BaseOptions(
          connectTimeout: const Duration(seconds: 5),
          receiveTimeout: const Duration(seconds: 5),
        ),
      ).get('$clean/health');
      return res.statusCode != null && res.statusCode! < 500;
    } catch (_) {
      return false;
    }
  }

  Future<Map<String, dynamic>> getJson(
    String path, {
    Map<String, dynamic>? queryParameters,
  }) => _run(() => dio.get(path, queryParameters: _clean(queryParameters)));

  Future<Map<String, dynamic>> postJson(
    String path, {
    Map<String, dynamic>? data,
    Map<String, dynamic>? queryParameters,
    Map<String, String>? headers,
  }) => _run(
    () => dio.post(
      path,
      data: data ?? {},
      queryParameters: _clean(queryParameters),
      options: headers == null ? null : Options(headers: headers),
    ),
  );

  Future<Map<String, dynamic>> patchJson(
    String path, {
    Map<String, dynamic>? data,
  }) => _run(() => dio.patch(path, data: data ?? {}));

  Future<Map<String, dynamic>> putJson(
    String path, {
    Map<String, dynamic>? data,
  }) => _run(() => dio.put(path, data: data ?? {}));

  Future<Map<String, dynamic>> deleteJson(String path) =>
      _run(() => dio.delete(path));

  /// Sends a file (e.g. a receipt photo) as multipart field "file" (or [field]), with optional text fields.
  Future<Map<String, dynamic>> uploadFile(
    String path,
    List<int> bytes, {
    required String filename,
    String contentType = 'image/jpeg',
    Map<String, String>? fields,
    String field = 'file',
  }) => _run(
    () => dio.post(
      path,
      data: FormData.fromMap({
        ...?fields,
        field: MultipartFile.fromBytes(
          bytes,
          filename: filename,
          contentType: DioMediaType.parse(contentType),
        ),
      }),
      options: Options(
        sendTimeout: const Duration(seconds: 60),
        receiveTimeout: const Duration(seconds: 150),
      ),
    ),
  );

  /// A file (e.g. a PDF invoice) as bytes.
  Future<Uint8List> getBytes(
    String path, {
    Map<String, dynamic>? queryParameters,
  }) => _bytes(
    () => dio.get<List<int>>(
      path,
      queryParameters: _clean(queryParameters),
      options: Options(
        responseType: ResponseType.bytes,
        headers: {'Accept': 'application/pdf, */*'},
      ),
    ),
  );

  /// A file the server makes from what is sent (e.g. label sheets for chosen products) as bytes.
  Future<Uint8List> postBytes(String path, {Map<String, dynamic>? data}) =>
      _bytes(
        () => dio.post<List<int>>(
          path,
          data: data ?? {},
          options: Options(
            responseType: ResponseType.bytes,
            headers: {'Accept': 'application/pdf, */*'},
          ),
        ),
      );

  Future<Uint8List> _bytes(Future<Response<List<int>>> Function() call) async {
    try {
      final res = await call();
      final data = res.data;
      if (data == null || data.isEmpty)
        throw const ApiException('The file is empty.');
      return data is Uint8List ? data : Uint8List.fromList(data);
    } on DioException catch (e) {
      // Error bodies come back as bytes here: read them as JSON for the message.
      final body = e.response?.data;
      if (body is List<int>) {
        try {
          final decoded = jsonDecode(utf8.decode(body));
          throw _toException(
            DioException(
              requestOptions: e.requestOptions,
              response: Response(
                requestOptions: e.requestOptions,
                statusCode: e.response?.statusCode,
                data: decoded,
              ),
              type: e.type,
            ),
          );
        } on FormatException {
          // not JSON
        }
      }
      throw _toException(e);
    }
  }

  /// Drops empty query values so filters left blank are not sent as "".
  Map<String, dynamic>? _clean(Map<String, dynamic>? q) {
    if (q == null) return null;
    return Map.fromEntries(
      q.entries.where((e) => e.value != null && e.value.toString().isNotEmpty),
    );
  }

  Future<Map<String, dynamic>> _run(
    Future<Response<dynamic>> Function() call,
  ) async {
    try {
      final res = await call();
      return _normalizeMap(res.data);
    } on DioException catch (e) {
      throw _toException(e);
    }
  }

  Map<String, dynamic> _normalizeMap(dynamic data) {
    if (data is Map<String, dynamic>) return data;
    if (data is Map) return Map<String, dynamic>.from(data);
    return {'data': data};
  }

  ApiException _toException(DioException e) {
    final status = e.response?.statusCode;
    final body = e.response?.data;
    if (body is Map && body['error'] != null) {
      final err = body['error'];
      var msg = (err is Map ? (err['message'] ?? err.toString()) : err)
          .toString();
      final issues = body['issues'];
      if (issues is List && issues.isNotEmpty && issues.first is Map) {
        final first = issues.first as Map;
        msg = '$msg: ${first['path'] ?? ''} ${first['message'] ?? ''}'.trim();
      }
      return ApiException(
        msg,
        statusCode: status,
        body: Map<String, dynamic>.from(body),
      );
    }
    if (body is Map && body['message'] != null) {
      return ApiException(
        body['message'].toString(),
        statusCode: status,
        body: Map<String, dynamic>.from(body),
      );
    }
    if (e.type == DioExceptionType.connectionTimeout ||
        e.type == DioExceptionType.connectionError ||
        e.type == DioExceptionType.receiveTimeout ||
        e.type == DioExceptionType.sendTimeout) {
      return const ApiException(
        'Unable to reach AutoBooks server. Check your network or API URL.',
        isNetwork: true,
      );
    }
    if (status == 401)
      return const ApiException(
        'Your session has ended. Please sign in again.',
        statusCode: 401,
      );
    if (status == 403)
      return const ApiException(
        'You do not have access to this.',
        statusCode: 403,
      );
    return ApiException(e.message ?? 'Request failed', statusCode: status);
  }
}

/// Joins a stored picture path with the server's address. Kept apart from [ApiClient] so it can be tested.
String? resolveMediaUrl(String baseUrl, String? path) {
  final p = path?.trim() ?? '';
  if (p.isEmpty) return null;
  if (p.startsWith('http://') || p.startsWith('https://')) return p;
  if (p.startsWith('data:')) return null;
  final base = Uri.tryParse(baseUrl);
  if (base == null || base.host.isEmpty) return null;
  final origin = base.hasPort
      ? '${base.scheme}://${base.host}:${base.port}'
      : '${base.scheme}://${base.host}';
  return p.startsWith('/') ? '$origin$p' : '$origin/$p';
}

final apiClientProvider = Provider<ApiClient>((ref) {
  return ApiClient(ref.watch(secureStorageProvider));
});
