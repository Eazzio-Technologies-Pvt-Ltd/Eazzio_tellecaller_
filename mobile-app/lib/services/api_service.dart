import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';
import 'package:http/http.dart' as http;
import 'package:http_parser/http_parser.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter/material.dart';
import 'package:flutter_dotenv/flutter_dotenv.dart';
import 'package:eazzio_telecaller/screens/login_screen.dart';
import 'package:eazzio_telecaller/services/auth_service.dart';
import 'package:eazzio_telecaller/services/telemetry_service.dart';


class ApiService {
  static final GlobalKey<NavigatorState> navigatorKey = GlobalKey<NavigatorState>();
  static const FlutterSecureStorage _secureStorage = FlutterSecureStorage(
    aOptions: AndroidOptions(encryptedSharedPreferences: true),
  );
  static const String _kDeviceUidKey = 'eazzio_device_uid';

  static String _baseUrl = dotenv.env['BASE_URL'] ?? "https://eazzio-tellecaller.onrender.com";
  static String? get _token => AuthService.accessToken;
  static set _token(String? value) => AuthService.updateAccessToken(value);
  static String? get _refreshToken => AuthService.refreshToken;
  static set _refreshToken(String? value) => AuthService.updateRefreshToken(value);
  static String? _deviceUid;
  static String? _lastStatus;
  static Completer<bool>? _refreshCompleter;
  static bool _deactivationLogoutInProgress = false;

  static String get baseUrl => _baseUrl;

  static String _generateDeviceUid() {
    final rng = Random.secure();
    final bytes = List<int>.generate(16, (_) => rng.nextInt(256));
    return bytes.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
  }

  static String generateClientRequestId() {
    final random = Random.secure();
    final bytes = List<int>.generate(16, (_) => random.nextInt(256));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    final hex = bytes.map((byte) => byte.toRadixString(16).padLeft(2, '0')).join();
    return '${hex.substring(0, 8)}-${hex.substring(8, 12)}-${hex.substring(12, 16)}-${hex.substring(16, 20)}-${hex.substring(20)}';
  }

  static Future<String> getOrCreateDeviceUid() async {
    if (_deviceUid != null && _deviceUid!.isNotEmpty) return _deviceUid!;
    _deviceUid = await _secureStorage.read(key: _kDeviceUidKey);
    if (_deviceUid == null || _deviceUid!.isEmpty) {
      _deviceUid = _generateDeviceUid();
      await _secureStorage.write(key: _kDeviceUidKey, value: _deviceUid);
    }
    return _deviceUid!;
  }

  // Initialize service settings from secure storage before UI renders
  static Future<void> init() async {
    _baseUrl = dotenv.env['BASE_URL'] ?? _baseUrl;
    await AuthService.init();
    _deviceUid = await _secureStorage.read(key: _kDeviceUidKey);
    print('[ApiService] Using server: $_baseUrl');
  }

  static String? get token => _token;
  static bool get isAuthenticated => AuthService.isAuthenticated;

  static Future<String> getCompanyRegNum() async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getString('company_reg_num') ?? '';
  }

  static Future<void> _persistAuthTokens(String accessToken, String refreshToken) async {
    await AuthService.persistTokens(accessToken, refreshToken);
  }

  static Future<void> _logoutForDeactivatedAccount({
    required String endpoint,
    required int statusCode,
  }) async {
    if (_deactivationLogoutInProgress) return;
    _deactivationLogoutInProgress = true;
    final navigator = navigatorKey.currentState;
    final messenger = navigator == null
        ? null
        : ScaffoldMessenger.maybeOf(navigator.context);
    try {
      await AuthService.logout(
        reason: 'admin_deactivated_account',
        endpoint: endpoint,
        statusCode: statusCode,
      );
      await TelemetryService().resetSession();
      navigatorKey.currentState?.pushAndRemoveUntil(
        MaterialPageRoute(builder: (context) => const LoginScreen()),
        (route) => false,
      );
      messenger?.showSnackBar(
        const SnackBar(content: Text('Your account was deactivated by admin.')),
      );
    } catch (error, stackTrace) {
      _deactivationLogoutInProgress = false;
      debugPrint('[ApiService] Failed to clear a deactivated account session: $error\n$stackTrace');
      rethrow;
    }
  }

  static DateTime? _lastRefreshAt;

  static bool _accessTokenNeedsRefresh() {
    final parts = _token?.split('.');
    if (parts == null || parts.length != 3) return true;

    try {
      final payload = jsonDecode(
        utf8.decode(base64Url.decode(base64Url.normalize(parts[1]))),
      ) as Map<String, dynamic>;
      final expirySeconds = (payload['exp'] as num?)?.toInt();
      if (expirySeconds == null) return true;
      final expiresAt = DateTime.fromMillisecondsSinceEpoch(expirySeconds * 1000);
      return !expiresAt.isAfter(DateTime.now().add(const Duration(minutes: 1)));
    } on FormatException catch (error) {
      debugPrint('[ApiService] Could not read access-token expiry: $error');
      return true;
    } on TypeError catch (error) {
      debugPrint('[ApiService] Access-token expiry has an invalid shape: $error');
      return true;
    }
  }

  static Future<bool> refreshAccessTokenIfNeeded() async {
    if (_token == null || _accessTokenNeedsRefresh()) {
      return refreshAccessToken();
    }
    return true;
  }

  /// Single-flight refresh lock: queues concurrent 401s so only one refresh runs.
  /// Returns true if a new access token was obtained, false if offline/error or rejected.
  /// A rejected or expired refresh token is not proof that the account was disabled.
  static Future<bool> refreshAccessToken() async {
    if (_refreshCompleter != null) {
      return _refreshCompleter!.future;
    }

    final completer = Completer<bool>();
    _refreshCompleter = completer;

    try {
      final rt = _refreshToken;
      if (rt == null || rt.isEmpty) {
        debugPrint('[ApiService] Refresh skipped: no refresh token is available.');
        completer.complete(false);
        return false;
      }

      for (int attempt = 0; attempt < 3; attempt++) {
        try {
          final response = await http.post(
            Uri.parse('$_baseUrl/api/auth/refresh'),
            headers: {'Content-Type': 'application/json'},
            body: jsonEncode({'refreshToken': rt, 'clientType': 'mobile'}),
          ).timeout(const Duration(seconds: 60));

          if (response.statusCode == 200) {
            final Map<String, dynamic> data = jsonDecode(response.body);
            final newToken = data['token'] as String?;
            final newRefresh = data['refreshToken'] as String?;
            if (newToken != null &&
                newToken.isNotEmpty &&
                newRefresh != null &&
                newRefresh.isNotEmpty) {
              await _persistAuthTokens(newToken, newRefresh);
              _token = newToken;
              _refreshToken = newRefresh;
              _lastRefreshAt = DateTime.now();
              completer.complete(true);
              return true;
            }
          }

          if (response.statusCode == 409) {
            // Token was just rotated in a concurrent request; wait briefly and retry
            await Future.delayed(const Duration(milliseconds: 400));
            final latestRt = AuthService.refreshToken;
            if (latestRt != null && latestRt != rt && _token != null) {
              _refreshToken = latestRt;
              completer.complete(true);
              return true;
            }
            continue;
          }

          if (response.statusCode >= 500) {
            if (attempt < 2) {
              await Future.delayed(Duration(milliseconds: 800 * (attempt + 1)));
              continue;
            }
            completer.complete(false);
            return false;
          }

          if (response.statusCode == 401) {
            if (_responseCode(response.body) == 'ACCOUNT_DISABLED') {
              await _logoutForDeactivatedAccount(
                endpoint: '/api/auth/refresh',
                statusCode: response.statusCode,
              );
            } else {
              debugPrint(
                '[ApiService] Refresh rejected; keeping the local session '
                '(status=${response.statusCode}, code=${_responseCode(response.body) ?? 'unknown'}).',
              );
            }
            completer.complete(false);
            return false;
          }

          // 403 (e.g. subscription_expired) or other non-401: do NOT log the user out
          completer.complete(false);
          return false;
        } catch (e) {
          if (attempt < 2) {
            await Future.delayed(Duration(milliseconds: 800 * (attempt + 1)));
            continue;
          }
          debugPrint('[ApiService] Token refresh skipped (network/offline): $e');
          completer.complete(false);
          return false;
        }
      }

      completer.complete(false);
      return false;
    } finally {
      _refreshCompleter = null;
    }
  }

  static String? _responseCode(String body) {
    try {
      final decoded = jsonDecode(body);
      return decoded is Map<String, dynamic> ? decoded['code'] as String? : null;
    } on FormatException {
      return null;
    } on TypeError {
      return null;
    }
  }

  static Future<void> _logoutIfAccountDisabled(
    http.Response response,
    Uri uri,
  ) async {
    if (response.statusCode == 401 &&
        _responseCode(response.body) == 'ACCOUNT_DISABLED') {
      await _logoutForDeactivatedAccount(
        endpoint: uri.path,
        statusCode: response.statusCode,
      );
    }
  }

  static Future<http.StreamedResponse> _logoutIfStreamedAccountDisabled(
    http.StreamedResponse response,
    Uri uri,
  ) async {
    if (response.statusCode != 401) return response;

    final body = await response.stream.bytesToString();
    if (_responseCode(body) == 'ACCOUNT_DISABLED') {
      await _logoutForDeactivatedAccount(
        endpoint: uri.path,
        statusCode: response.statusCode,
      );
    }

    return http.StreamedResponse(
      Stream<List<int>>.value(utf8.encode(body)),
      response.statusCode,
      request: response.request,
      headers: response.headers,
      isRedirect: response.isRedirect,
      persistentConnection: response.persistentConnection,
      reasonPhrase: response.reasonPhrase,
      contentLength: utf8.encode(body).length,
    );
  }

  static Future<http.Response> _sendWithAuth(
    Future<http.Response> Function(String token) requestFn,
    Uri uri,
  ) async {
    if (_token == null && _refreshToken != null) {
      await refreshAccessToken();
    }
    final usedToken = _token ?? '';
    var response = await requestFn(usedToken);
    await _logoutIfAccountDisabled(response, uri);
    if (response.statusCode == 401 &&
        _responseCode(response.body) == 'ACCOUNT_DISABLED') {
      return response;
    }
    if (response.statusCode == 401) {
      // If another concurrent call just refreshed the token, retry with the new token first
      if (_token != null &&
          _token != usedToken &&
          _lastRefreshAt != null &&
          DateTime.now().difference(_lastRefreshAt!).inSeconds < 15) {
        response = await requestFn(_token!);
        await _logoutIfAccountDisabled(response, uri);
        if (response.statusCode == 401 &&
            _responseCode(response.body) == 'ACCOUNT_DISABLED') {
          return response;
        }
        if (response.statusCode != 401) return response;
      }
      final refreshed = await refreshAccessToken();
      if (refreshed && _token != null) {
        response = await requestFn(_token!);
        await _logoutIfAccountDisabled(response, uri);
      }
    }
    return response;
  }

  static Future<http.Response> _getWithAuthOnce(
    Uri uri, {
    Duration timeout = const Duration(seconds: 60),
  }) {
    return _sendWithAuth((tok) => http.get(
          uri,
          headers: {'Authorization': 'Bearer $tok'},
        ).timeout(timeout), uri);
  }

  static Future<http.Response> _getWithAuth(
    Uri uri, {
    Duration timeout = const Duration(seconds: 60),
  }) async {
    for (var attempt = 0; attempt < 3; attempt++) {
      try {
        final response = await _getWithAuthOnce(uri, timeout: timeout);
        if (response.statusCode < 500 || attempt == 2) return response;
      } on TimeoutException {
        if (attempt == 2) rethrow;
      } on SocketException {
        if (attempt == 2) rethrow;
      } on http.ClientException {
        if (attempt == 2) rethrow;
      }
      await Future.delayed(Duration(milliseconds: 800 * (attempt + 1)));
    }
    throw StateError('GET retry loop completed unexpectedly.');
  }

  static Future<http.Response> _postWithAuth(
    Uri uri, {
    Object? body,
    Duration timeout = const Duration(seconds: 60),
  }) {
    return _sendWithAuth((tok) => http.post(
          uri,
          headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer $tok',
          },
          body: body,
        ).timeout(timeout), uri);
  }

  static Future<http.Response> _putWithAuth(
    Uri uri, {
    Object? body,
    Duration timeout = const Duration(seconds: 60),
  }) {
    return _sendWithAuth((tok) => http.put(
          uri,
          headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer $tok',
          },
          body: body,
        ).timeout(timeout), uri);
  }

  static Future<http.Response> _deleteWithAuth(
    Uri uri, {
    Duration timeout = const Duration(seconds: 60),
  }) {
    return _sendWithAuth((tok) => http.delete(
          uri,
          headers: {'Authorization': 'Bearer $tok'},
        ).timeout(timeout), uri);
  }

  static Future<http.StreamedResponse> _sendMultipartWithAuth(
    Future<http.MultipartRequest> Function(String token) buildRequest, {
    Duration timeout = const Duration(seconds: 60),
  }) async {
    if (_token == null && _refreshToken != null) {
      await refreshAccessToken();
    }
    final usedToken = _token ?? '';
    var req = await buildRequest(usedToken);
    var res = await req.send().timeout(timeout);
    res = await _logoutIfStreamedAccountDisabled(res, req.url);
    if (_deactivationLogoutInProgress) return res;
    if (res.statusCode == 401) {
      if (_token != null &&
          _token != usedToken &&
          _lastRefreshAt != null &&
          DateTime.now().difference(_lastRefreshAt!).inSeconds < 15) {
        req = await buildRequest(_token!);
        res = await req.send().timeout(timeout);
        res = await _logoutIfStreamedAccountDisabled(res, req.url);
        if (_deactivationLogoutInProgress) return res;
        if (res.statusCode != 401) return res;
      }
      final refreshed = await refreshAccessToken();
      if (refreshed && _token != null) {
        req = await buildRequest(_token!);
        res = await req.send().timeout(timeout);
        res = await _logoutIfStreamedAccountDisabled(res, req.url);
      }
    }
    return res;
  }

  static Future<http.StreamedResponse> _sendMultipartWithTransientRetry(
    Future<http.MultipartRequest> Function(String token) buildRequest, {
    Duration timeout = const Duration(seconds: 120),
  }) async {
    for (var attempt = 0; attempt < 3; attempt++) {
      try {
        final response = await _sendMultipartWithAuth(
          buildRequest,
          timeout: timeout,
        );
        if (response.statusCode < 500 || attempt == 2) return response;
        await response.stream.drain<void>();
      } on TimeoutException {
        if (attempt == 2) rethrow;
      } on SocketException {
        if (attempt == 2) rethrow;
      } on http.ClientException {
        if (attempt == 2) rethrow;
      }
      await Future.delayed(Duration(milliseconds: 800 * (attempt + 1)));
    }
    throw StateError('Multipart retry loop completed unexpectedly.');
  }

  // User Auth - Login
  static Future<Map<String, dynamic>> login({
    required String email,
    String? password,
    String? companyRegNum,
    Set<String>? expectedRoles,
  }) async {
    try {
      final deviceUid = await getOrCreateDeviceUid();
      final bodyMap = <String, dynamic>{
        'email': email,
        'password': password ?? '',
        'deviceUid': deviceUid,
        'platform': Platform.isAndroid ? 'android' : (Platform.isIOS ? 'ios' : 'other'),
        'clientType': 'mobile',
      };
      if (companyRegNum != null && companyRegNum.isNotEmpty) {
        bodyMap['companyRegNum'] = companyRegNum;
      }
      final response = await http.post(
        Uri.parse('$_baseUrl/api/auth/login'),
        headers: {'Content-Type': 'application/json'},
        body: jsonEncode(bodyMap),
      ).timeout(const Duration(seconds: 60));

      final Map<String, dynamic> data = jsonDecode(response.body);

      if (response.statusCode == 200) {
        _deactivationLogoutInProgress = false;
        final user = data['user'] as Map<String, dynamic>;
        final role = user['role'] as String?;
        if (expectedRoles != null && (role == null || !expectedRoles.contains(role))) {
          final issuedToken = data['token'] as String?;
          final issuedRefreshToken = data['refreshToken'] as String?;
          try {
            await http.post(
              Uri.parse('$_baseUrl/api/auth/logout'),
              headers: {
                'Content-Type': 'application/json',
                if (issuedToken != null) 'Authorization': 'Bearer $issuedToken',
              },
              body: jsonEncode({
                if (issuedRefreshToken != null) 'refreshToken': issuedRefreshToken,
              }),
            ).timeout(const Duration(seconds: 5));
          } on TimeoutException catch (error) {
            debugPrint('[ApiService] Could not revoke role-mismatched login: $error');
          } on SocketException catch (error) {
            debugPrint('[ApiService] Could not revoke role-mismatched login: $error');
          } on http.ClientException catch (error) {
            debugPrint('[ApiService] Could not revoke role-mismatched login: $error');
          } catch (error, stackTrace) {
            debugPrint(
              '[ApiService] Could not revoke role-mismatched login: $error\n$stackTrace',
            );
          }
          return {
            'success': false,
            'error': role == 'telecaller'
                ? 'Access Denied: Only administrators can access this section.'
                : 'Access Denied: Only telecallers can access this mobile app.',
          };
        }

        _token = data['token'] as String?;
        _refreshToken = data['refreshToken'] as String?;
        _lastStatus = 'online';

        if (_token != null && _refreshToken != null) {
          await _persistAuthTokens(_token!, _refreshToken!);
        }

        final prefs = await SharedPreferences.getInstance();
        await prefs.setString('user_name', user['name'] as String? ?? '');
        await prefs.setString('user_email', user['email'] as String? ?? '');
        await prefs.setString('user_role', role ?? '');
        await prefs.setString('company_reg_num', user['companyRegNum'] as String? ?? '');
        await prefs.setBool('explicit_logout', false);
        await prefs.remove('backgrounded_at_ms');
        return {'success': true, 'user': user};
      } else {
        return {'success': false, 'error': data['error'] ?? 'Login failed'};
      }
    } catch (e) {
      return {'success': false, 'error': 'Cannot connect to server: $e'};
    }
  }

  // Logout Session
  static Future<void> logout() async {
    final prefs = await SharedPreferences.getInstance();
    final role = prefs.getString('user_role') ?? 'telecaller';
    final rt = _refreshToken;
    int? statusCode;

    try {
      final response = await http.post(
        Uri.parse('$_baseUrl/api/auth/logout'),
        headers: {
          'Content-Type': 'application/json',
          if (_token != null) 'Authorization': 'Bearer $_token',
        },
        body: jsonEncode({if (rt != null) 'refreshToken': rt}),
      ).timeout(const Duration(seconds: 5));
      statusCode = response.statusCode;
    } on TimeoutException catch (error) {
      debugPrint('[ApiService] Server logout timed out; clearing local session: $error');
    } on SocketException catch (error) {
      debugPrint('[ApiService] Server logout unavailable; clearing local session: $error');
    } on http.ClientException catch (error) {
      debugPrint('[ApiService] Server logout unavailable; clearing local session: $error');
    } catch (error, stackTrace) {
      debugPrint('[ApiService] Server logout failed; clearing local session: $error\n$stackTrace');
    }

    if (role == 'telecaller') {
      await TelemetryService().resetSession();
    } else {
      if (_token != null) {
        await updateStatus('offline');
      }
    }
    await AuthService.logout(
      reason: 'user_pressed_logout',
      endpoint: '/api/auth/logout',
      statusCode: statusCode,
    );
  }

  // Update caller status on server
  static Future<bool> updateStatus(String status) async {
    if (!isAuthenticated) return false;
    if (_lastStatus == status) {
      return true;
    }
    try {
      _lastStatus = status;
      final response = await _postWithAuth(
        Uri.parse('$_baseUrl/api/auth/status'),
        body: jsonEncode({'status': status}),
      );

      if (response.statusCode == 200) {
        return true;
      } else {
        _lastStatus = null;
        return false;
      }
    } catch (e) {
      _lastStatus = null;
      print('Status update error: $e');
      return false;
    }
  }

  // Change Password
  static Future<Map<String, dynamic>> changePassword({
    required String currentPassword,
    required String newPassword,
  }) async {
    if (!isAuthenticated) return {'success': false, 'error': 'Not authenticated'};
    try {
      final response = await _putWithAuth(
        Uri.parse('$_baseUrl/api/auth/change-password'),
        body: jsonEncode({
          'currentPassword': currentPassword,
          'newPassword': newPassword,
        }),
      );

      final Map<String, dynamic> data = jsonDecode(response.body);

      if (response.statusCode == 200) {
        return {'success': true, 'message': data['message'] ?? 'Password updated successfully'};
      } else {
        return {'success': false, 'error': data['error'] ?? 'Failed to change password'};
      }
    } catch (e) {
      return {'success': false, 'error': 'Server error: $e'};
    }
  }

  // Get allotted contacts for telecaller
  static Future<List<dynamic>> fetchAllottedContacts() async {
    if (!isAuthenticated) return [];
    try {
      final response = await _getWithAuth(
        Uri.parse('$_baseUrl/api/contacts/allotted'),
      );
      if (response.statusCode == 200) {
        return jsonDecode(response.body);
      }
    } catch (e) {
      print('Error fetching contacts: $e');
    }
    return [];
  }

  // Submit Call Log & Upload Audio file
  static Future<bool> submitCallLog({
    required int contactId,
    required String callStatus,
    required int duration,
    required String feedback,
    required String? followUpDate,
    required String? recordingPath,
    String? calledAt,
    String? callingSource, // 'own_lead' | 'company_lead' | 'calling_pad'
    String? clientRequestId,
  }) async {
    if (!isAuthenticated) return false;
    final reqId = clientRequestId ?? generateClientRequestId();
    try {
      var response = await _sendMultipartWithTransientRetry((tok) async {
        var request = http.MultipartRequest(
          'POST',
          Uri.parse('$_baseUrl/api/call-logs'),
        );
        request.headers['Authorization'] = 'Bearer $tok';
        request.fields['contactId'] = contactId.toString();
        request.fields['callStatus'] = callStatus;
        request.fields['duration'] = duration.toString();
        request.fields['feedback'] = feedback;
        request.fields['clientRequestId'] = reqId;
        if (followUpDate != null) {
          request.fields['followUpDate'] = followUpDate;
        }
        if (calledAt != null) {
          request.fields['calledAt'] = calledAt;
        }
        if (callingSource != null) {
          request.fields['callingSource'] = callingSource;
        }
        if (recordingPath != null && recordingPath.isNotEmpty) {
          File file = File(recordingPath);
          if (await file.exists()) {
            request.files.add(
              await http.MultipartFile.fromPath(
                'recording',
                file.path,
                contentType: MediaType('audio', 'm4a'),
              ),
            );
          }
        }
        return request;
      });
      if (response.statusCode == 200 || response.statusCode == 201) {
        await response.stream.drain<void>();
        return true;
      }
      await response.stream.drain<void>();
      return false;
    } catch (e) {
      print('Error uploading call log: $e');
      return false;
    }
  }

  // Sync session telemetry stats — returns server-corrected values or null on failure
  static Future<Map<String, dynamic>?> syncTelemetry({
    required int workingTime,
    required int idleTime,
    required int breakTime,
    required int callingTime,
  }) async {
    if (!isAuthenticated) return null;
    try {
      final response = await _postWithAuth(
        Uri.parse('$_baseUrl/api/call-logs/telemetry/sync'),
        body: jsonEncode({
          'workingTime': workingTime,
          'idleTime': idleTime,
          'breakTime': breakTime,
          'callingTime': callingTime,
        }),
      );
      
      if (response.statusCode == 200) {
        final data = jsonDecode(response.body);
        // Return serverValues map so caller can reconcile local counters
        return data['serverValues'] as Map<String, dynamic>?;
      }
      return null;
    } catch (e) {
      print('Telemetry sync error: $e');
      return null;
    }
  }

  // Fetch today's telemetry session stats
  static Future<Map<String, dynamic>?> fetchTodayTelemetry() async {
    if (!isAuthenticated) return null;
    try {
      final response = await _getWithAuth(
        Uri.parse('$_baseUrl/api/call-logs/telemetry/today'),
      );
      if (response.statusCode == 200) {
        return jsonDecode(response.body);
      }
    } catch (e) {
      print('Error fetching today telemetry: $e');
    }
    return null;
  }

  // Sync call activities to backend
  static Future<bool> syncCallActivities(List<Map<String, dynamic>> activities) async {
    if (!isAuthenticated) return false;
    try {
      final response = await _postWithAuth(
        Uri.parse('$_baseUrl/api/call-logs/activities'),
        body: jsonEncode({'activities': activities}),
      );

      if (response.statusCode == 200) {
        return true;
      }
      return false;
    } catch (e) {
      print('Error syncing call activities: $e');
      return false;
    }
  }

  // ── Company Admin Dashboard Client APIs ──

  static Future<Map<String, dynamic>> fetchAnalytics({int? telecallerId, String? date}) async {
    if (!isAuthenticated) return {};
    try {
      var urlStr = '$_baseUrl/api/call-logs/analytics';
      final List<String> params = [];
      if (telecallerId != null) params.add('telecallerId=$telecallerId');
      if (date != null) params.add('date=$date');
      if (params.isNotEmpty) {
        urlStr += '?${params.join('&')}';
      }
      final response = await _getWithAuth(Uri.parse(urlStr));
      if (response.statusCode == 200) {
        return jsonDecode(response.body);
      }
    } catch (e) {
      print('Error fetching analytics: $e');
    }
    return {};
  }

  static Future<List<dynamic>> fetchCallLogs({int? telecallerId, String? date}) async {
    if (!isAuthenticated) return [];
    try {
      var urlStr = '$_baseUrl/api/call-logs';
      final List<String> params = [];
      if (telecallerId != null) params.add('telecallerId=$telecallerId');
      if (date != null) params.add('date=$date');
      if (params.isNotEmpty) {
        urlStr += '?${params.join('&')}';
      }
      final response = await _getWithAuth(Uri.parse(urlStr));
      if (response.statusCode == 200) {
        return jsonDecode(response.body);
      }
    } catch (e) {
      print('Error fetching call logs: $e');
    }
    return [];
  }

  static Future<List<dynamic>> fetchCampaigns() async {
    if (!isAuthenticated) return [];
    try {
      final response = await _getWithAuth(
        Uri.parse('$_baseUrl/api/campaigns'),
      );
      if (response.statusCode == 200) {
        return jsonDecode(response.body);
      }
    } catch (e) {
      print('Error fetching campaigns: $e');
    }
    return [];
  }

  static Future<Map<String, dynamic>> createCampaign(String name, String description) async {
    if (!isAuthenticated) return {'success': false, 'error': 'Unauthenticated'};
    try {
      final response = await _postWithAuth(
        Uri.parse('$_baseUrl/api/campaigns'),
        body: jsonEncode({
          'name': name,
          'description': description,
        }),
      );
      if (response.statusCode == 201) {
        return {'success': true, 'campaign': jsonDecode(response.body)};
      } else {
        final errorData = jsonDecode(response.body);
        return {'success': false, 'error': errorData['error'] ?? 'Failed to create campaign'};
      }
    } catch (e) {
      return {'success': false, 'error': 'Connection error: $e'};
    }
  }

  static Future<bool> updateCampaignStatus(int campaignId, String status) async {
    if (!isAuthenticated) return false;
    try {
      final response = await _putWithAuth(
        Uri.parse('$_baseUrl/api/campaigns/$campaignId/status'),
        body: jsonEncode({'status': status}),
      );
      return response.statusCode == 200;
    } catch (e) {
      print('Error updating campaign status: $e');
      return false;
    }
  }

  static Future<bool> deleteCampaign(int campaignId) async {
    if (!isAuthenticated) return false;
    try {
      final response = await _deleteWithAuth(
        Uri.parse('$_baseUrl/api/campaigns/$campaignId'),
      );
      return response.statusCode == 200;
    } catch (e) {
      print('Error deleting campaign: $e');
      return false;
    }
  }

  static Future<Map<String, dynamic>> registerTelecaller(String name, String email, [String password = '']) async {
    if (!isAuthenticated) return {'success': false, 'error': 'Unauthenticated'};
    try {
      final response = await _postWithAuth(
        Uri.parse('$_baseUrl/api/auth/register'),
        body: jsonEncode({
          'name': name,
          'email': email,
          'password': password,
          'role': 'telecaller',
        }),
      );
      if (response.statusCode == 201) {
        return {'success': true};
      } else {
        final errorData = jsonDecode(response.body);
        return {'success': false, 'error': errorData['error'] ?? 'Failed to register telecaller'};
      }
    } catch (e) {
      return {'success': false, 'error': 'Connection error: $e'};
    }
  }

  static Future<Map<String, dynamic>> editTelecaller(int id, String name, String email) async {
    if (!isAuthenticated) return {'success': false, 'error': 'Unauthenticated'};
    try {
      final response = await _putWithAuth(
        Uri.parse('$_baseUrl/api/auth/telecallers/$id'),
        body: jsonEncode({
          'name': name,
          'email': email,
        }),
      );
      if (response.statusCode == 200) {
        return {'success': true};
      } else {
        final errorData = jsonDecode(response.body);
        return {'success': false, 'error': errorData['error'] ?? 'Failed to update telecaller'};
      }
    } catch (e) {
      return {'success': false, 'error': 'Connection error: $e'};
    }
  }

  static Future<bool> deleteTelecaller(int telecallerId) async {
    if (!isAuthenticated) return false;
    try {
      final response = await _deleteWithAuth(
        Uri.parse('$_baseUrl/api/auth/$telecallerId'),
      );
      return response.statusCode == 200;
    } catch (e) {
      print('Error deleting telecaller: $e');
      return false;
    }
  }

  static Future<Map<String, dynamic>> fetchCompanyBilling() async {
    if (!isAuthenticated) return {};
    try {
      final response = await _getWithAuth(
        Uri.parse('$_baseUrl/api/auth/company-billing'),
      );
      if (response.statusCode == 200) {
        return jsonDecode(response.body);
      }
    } catch (e) {
      print('Error fetching company billing: $e');
    }
    return {};
  }

  // Send Forgot Password OTP
  static Future<Map<String, dynamic>> forgotPassword(String email) async {
    try {
      final response = await http.post(
        Uri.parse('$_baseUrl/api/auth/forgot-password'),
        headers: {'Content-Type': 'application/json'},
        body: jsonEncode({'email': email}),
      ).timeout(const Duration(seconds: 60));

      final Map<String, dynamic> data = jsonDecode(response.body);
      if (response.statusCode == 200) {
        return {'success': true, 'message': data['message'] ?? 'Verification code sent.'};
      } else {
        return {'success': false, 'error': data['error'] ?? 'Failed to send verification code.'};
      }
    } catch (e) {
      return {'success': false, 'error': 'Cannot connect to server: $e'};
    }
  }

  // Reset Password using OTP
  static Future<Map<String, dynamic>> resetPassword({
    required String email,
    required String otp,
    required String newPassword,
  }) async {
    try {
      final response = await http.post(
        Uri.parse('$_baseUrl/api/auth/reset-password'),
        headers: {'Content-Type': 'application/json'},
        body: jsonEncode({
          'email': email,
          'otp': otp,
          'newPassword': newPassword,
        }),
      ).timeout(const Duration(seconds: 60));

      final Map<String, dynamic> data = jsonDecode(response.body);
      if (response.statusCode == 200) {
        return {'success': true, 'message': data['message'] ?? 'Password reset successful.'};
      } else {
        return {'success': false, 'error': data['error'] ?? 'Failed to reset password.'};
      }
    } catch (e) {
      return {'success': false, 'error': 'Cannot connect to server: $e'};
    }
  }

  // Fetch overdue follow-up leads for admin
  static Future<List<dynamic>> fetchOverdueFollowUps() async {
    if (!isAuthenticated) return [];
    try {
      final response = await _getWithAuth(
        Uri.parse('$_baseUrl/api/contacts/overdue-follow-ups'),
      );
      if (response.statusCode == 200) {
        return jsonDecode(response.body);
      }
    } catch (e) {
      print('Error fetching overdue follow-ups: $e');
    }
    return [];
  }

  // Reassign single contact
  static Future<bool> reassignContact(int contactId, int? telecallerId) async {
    if (!isAuthenticated) return false;
    try {
      final response = await _putWithAuth(
        Uri.parse('$_baseUrl/api/contacts/$contactId/assign'),
        body: jsonEncode({
          'telecallerId': telecallerId,
        }),
      );
      if (response.statusCode == 200) {
        return true;
      }
      return false;
    } catch (e) {
      print('Error reassigning contact: $e');
      return false;
    }
  }

  // Bulk transfer contacts
  static Future<bool> bulkTransferContacts(List<int> contactIds, int? telecallerId) async {
    if (!isAuthenticated) return false;
    try {
      final response = await _postWithAuth(
        Uri.parse('$_baseUrl/api/contacts/bulk-transfer'),
        body: jsonEncode({
          'contactIds': contactIds,
          'telecallerId': telecallerId,
        }),
      );
      if (response.statusCode == 200) {
        return true;
      }
      return false;
    } catch (e) {
      print('Error bulk transferring contacts: $e');
      return false;
    }
  }

  // Add a single lead to a campaign
  static Future<Map<String, dynamic>> addLead({
    required int campaignId,
    required String name,
    required String phoneNumber,
  }) async {
    if (!isAuthenticated) return {'success': false, 'error': 'Unauthenticated'};
    try {
      final response = await _postWithAuth(
        Uri.parse('$_baseUrl/api/contacts/add-lead'),
        body: jsonEncode({
          'campaignId': campaignId,
          'name': name,
          'phoneNumber': phoneNumber,
        }),
      );
      
      final Map<String, dynamic> data = jsonDecode(response.body);
      if (response.statusCode == 201) {
        return {'success': true, 'message': data['message'] ?? 'Lead added successfully.'};
      } else {
        return {'success': false, 'error': data['message'] ?? data['error'] ?? 'Failed to add lead.'};
      }
    } catch (e) {
      return {'success': false, 'error': 'Connection error: $e'};
    }
  }

  // Fetch all contacts filtered by campaign or status
  static Future<List<dynamic>> fetchContacts({int? campaignId, String? status, String? search}) async {
    if (!isAuthenticated) return [];
    try {
      var urlStr = '$_baseUrl/api/contacts';
      final List<String> params = [];
      if (campaignId != null) params.add('campaignId=$campaignId');
      if (status != null) params.add('status=$status');
      if (search != null) params.add('search=$search');
      if (params.isNotEmpty) {
        urlStr += '?${params.join('&')}';
      }
      final response = await _getWithAuth(Uri.parse(urlStr));
      if (response.statusCode == 200) {
        return jsonDecode(response.body);
      }
    } catch (e) {
      print('Error fetching contacts: $e');
    }
    return [];
  }

  // Fetch call logs for a specific contact
  static Future<List<dynamic>> fetchCallLogsForContact(int contactId) async {
    if (!isAuthenticated) return [];
    try {
      final response = await _getWithAuth(
        Uri.parse('$_baseUrl/api/call-logs?contactId=$contactId'),
      );
      if (response.statusCode == 200) {
        return jsonDecode(response.body);
      }
    } catch (e) {
      print('Error fetching call logs for contact: $e');
    }
    return [];
  }

  // Update profile details (Name and profile photo)
  static Future<Map<String, dynamic>> updateProfile({
    required String name,
    String? imagePath,
  }) async {
    if (!isAuthenticated) return {'success': false, 'error': 'Not authenticated'};
    try {
      final streamedResponse = await _sendMultipartWithAuth((tok) async {
        final request = http.MultipartRequest(
          'PUT',
          Uri.parse('$_baseUrl/api/auth/profile'),
        );
        request.headers['Authorization'] = 'Bearer $tok';
        request.fields['name'] = name;
        if (imagePath != null && imagePath.isNotEmpty) {
          final file = File(imagePath);
          if (await file.exists()) {
            request.files.add(
              await http.MultipartFile.fromPath(
                'profile_photo',
                file.path,
                contentType: MediaType('image', 'jpeg'),
              ),
            );
          }
        }
        return request;
      });
      final response = await http.Response.fromStream(streamedResponse);
      final Map<String, dynamic> data = jsonDecode(response.body);

      if (response.statusCode == 200) {
        return {'success': true, 'message': data['message'] ?? 'Profile updated', 'user': data['user']};
      } else {
        return {'success': false, 'error': data['error'] ?? 'Profile update failed'};
      }
    } catch (e) {
      return {'success': false, 'error': 'Cannot connect to server: $e'};
    }
  }

  // Fetch current user details
  static Future<Map<String, dynamic>?> fetchMe() async {
    if (!isAuthenticated) return null;
    try {
      final response = await _getWithAuth(
        Uri.parse('$_baseUrl/api/auth/me'),
      );
      if (response.statusCode == 200) {
        return jsonDecode(response.body);
      }
    } catch (e) {
      print('Error fetching current user info: $e');
    }
    return null;
  }

  // Fetch company colleagues (other telecallers)
  static Future<List<dynamic>> fetchColleagues() async {
    if (!isAuthenticated) return [];
    try {
      final response = await _getWithAuth(
        Uri.parse('$_baseUrl/api/auth/colleagues'),
      );
      if (response.statusCode == 200) {
        return jsonDecode(response.body);
      }
    } catch (e) {
      print('Error fetching colleagues: $e');
    }
    return [];
  }

  // Request lead transfer to another telecaller
  static Future<Map<String, dynamic>> requestLeadTransfer({
    required int contactId,
    required int toUserId,
    String? reason,
  }) async {
    if (!isAuthenticated) return {'success': false, 'error': 'Not authenticated'};
    try {
      final response = await _postWithAuth(
        Uri.parse('$_baseUrl/api/contacts/transfer-request'),
        body: jsonEncode({
          'contactId': contactId,
          'toUserId': toUserId,
          'reason': reason ?? '',
        }),
      );

      final Map<String, dynamic> data = jsonDecode(response.body);
      if (response.statusCode == 201) {
        return {'success': true, 'message': data['message'] ?? 'Transfer request submitted', 'transfer': data['transfer']};
      } else {
        return {'success': false, 'error': data['error'] ?? 'Transfer request failed'};
      }
    } catch (e) {
      return {'success': false, 'error': 'Cannot connect to server: $e'};
    }
  }

  // Fetch transfer requests
  static Future<List<dynamic>> fetchTransferRequests() async {
    if (!isAuthenticated) return [];
    try {
      final response = await _getWithAuth(
        Uri.parse('$_baseUrl/api/contacts/transfer-requests'),
      );
      if (response.statusCode == 200) {
        return jsonDecode(response.body);
      }
    } catch (e) {
      print('Error fetching transfer requests: $e');
    }
    return [];
  }

  // Respond to transfer request
  static Future<Map<String, dynamic>> respondToTransferRequest({
    required int transferId,
    required String status,
  }) async {
    if (!isAuthenticated) return {'success': false, 'error': 'Not authenticated'};
    try {
      final response = await _putWithAuth(
        Uri.parse('$_baseUrl/api/contacts/transfer-requests/$transferId/respond'),
        body: jsonEncode({
          'status': status,
        }),
      );

      final Map<String, dynamic> data = jsonDecode(response.body);
      if (response.statusCode == 200) {
        return {'success': true, 'message': data['message'] ?? 'Responded successfully'};
      } else {
        return {'success': false, 'error': data['error'] ?? 'Failed to respond'};
      }
    } catch (e) {
      return {'success': false, 'error': 'Cannot connect to server: $e'};
    }
  }

  // Increment WhatsApp count
  static Future<Map<String, dynamic>> incrementWhatsappCount() async {
    if (!isAuthenticated) return {'success': false, 'error': 'Not authenticated'};
    try {
      final response = await _postWithAuth(
        Uri.parse('$_baseUrl/api/auth/increment-whatsapp'),
      );
      if (response.statusCode == 200) {
        return {'success': true, 'message': 'WhatsApp count incremented'};
      }
    } catch (e) {
      print('Error incrementing WhatsApp count: $e');
    }
    return {'success': false, 'error': 'Failed to increment WhatsApp count'};
  }

  // ── Direct Call APIs ──

  /// Submit a direct call log with optional lead creation & call recording.
  /// Backend creates/finds a lead by phone number and attaches feedback.
  static Future<Map<String, dynamic>> submitDirectCallLog({
    required String phoneNumber,
    required String callStatus,
    required String callOutcome,
    int duration = 0,
    String? customerName,
    String? feedback,
    String? followUpDate,
    String? recordingPath,
    String? clientRequestId,
  }) async {
    if (!isAuthenticated) return {'success': false, 'error': 'Not authenticated'};
    final reqId = clientRequestId ?? generateClientRequestId();
    try {
      final streamed = await _sendMultipartWithTransientRetry((tok) async {
        final request = http.MultipartRequest(
          'POST',
          Uri.parse('$_baseUrl/api/direct-calls'),
        );
        request.headers['Authorization'] = 'Bearer $tok';
        request.fields['phoneNumber'] = phoneNumber;
        request.fields['callStatus'] = callStatus;
        request.fields['callOutcome'] = callOutcome;
        request.fields['duration'] = duration.toString();
        request.fields['clientRequestId'] = reqId;
        if (customerName != null && customerName.isNotEmpty) {
          request.fields['customerName'] = customerName;
        }
        if (feedback != null && feedback.isNotEmpty) {
          request.fields['feedback'] = feedback;
        }
        if (followUpDate != null) {
          request.fields['followUpDate'] = followUpDate;
        }
        if (recordingPath != null && recordingPath.isNotEmpty) {
          final file = File(recordingPath);
          if (await file.exists()) {
            request.files.add(
              await http.MultipartFile.fromPath(
                'recording',
                file.path,
                contentType: MediaType('audio', 'm4a'),
              ),
            );
          }
        }
        return request;
      }, timeout: const Duration(seconds: 120));
      final responseBody = await streamed.stream.bytesToString().timeout(const Duration(seconds: 20));
      Map<String, dynamic> data = {};
      try {
        final decoded = jsonDecode(responseBody);
        if (decoded is Map<String, dynamic>) data = decoded;
      } catch (_) {}
      if (streamed.statusCode == 200 || streamed.statusCode == 201) {
        return {'success': true, 'data': data};
      } else {
        return {'success': false, 'error': data['error'] ?? 'Failed to save call log (${streamed.statusCode})'};
      }
    } catch (e) {
      return {'success': false, 'error': 'Unable to save call log right now. Please try again.'};
    }
  }

  /// Fetch direct call history for the current telecaller.
  /// Optional filters: date (YYYY-MM-DD), startDate, endDate, callStatus, callOutcome
  static Future<Map<String, dynamic>> fetchDirectCallHistory({
    String? date,
    String? startDate,
    String? endDate,
    String? callStatus,
    String? callOutcome,
  }) async {
    if (!isAuthenticated) return {'success': false, 'calls': [], 'stats': {}};
    try {
      final params = <String>[];
      if (date != null) params.add('date=$date');
      if (startDate != null) params.add('startDate=$startDate');
      if (endDate != null) params.add('endDate=$endDate');
      if (callStatus != null) params.add('callStatus=$callStatus');
      if (callOutcome != null) params.add('callOutcome=$callOutcome');
      final urlStr = '$_baseUrl/api/direct-calls${params.isNotEmpty ? '?${params.join('&')}' : ''}';

      final response = await _getWithAuth(Uri.parse(urlStr));

      if (response.statusCode == 200) {
        return {'success': true, ...jsonDecode(response.body)};
      }
    } catch (e) {
      print('Error fetching direct call history: $e');
    }
    return {'success': false, 'calls': [], 'stats': {}};
  }

  /// Fetch today's direct call stats for dashboard widget.
  static Future<Map<String, dynamic>> fetchDirectCallStats() async {
    if (!isAuthenticated) return {};
    try {
      final response = await _getWithAuth(
        Uri.parse('$_baseUrl/api/direct-calls/stats/today'),
      );
      if (response.statusCode == 200) {
        return jsonDecode(response.body);
      }
    } catch (e) {
      print('Error fetching direct call stats: $e');
    }
    return {};
  }

  // ── Work Session, Batch Sync & Performance Dashboard APIs ──

  static Future<List<String>> fetchLeadNumbers() async {
    if (!isAuthenticated) return [];
    try {
      final response = await _getWithAuth(Uri.parse('$_baseUrl/api/sync/lead-numbers'));
      if (response.statusCode == 200) {
        final data = jsonDecode(response.body);
        final list = data['numbers'] as List<dynamic>? ?? [];
        return list.map((e) => e.toString()).toList();
      }
    } catch (e) {
      print('Error fetching lead numbers: $e');
    }
    return [];
  }

  static Future<Map<String, dynamic>?> fetchWorkSessionStatus() async {
    if (!isAuthenticated) return null;
    try {
      final response = await _getWithAuth(Uri.parse('$_baseUrl/api/sync/work-session/status'));
      if (response.statusCode == 200) {
        return jsonDecode(response.body) as Map<String, dynamic>;
      }
    } catch (e) {
      print('Error fetching work session status: $e');
    }
    return null;
  }

  static Future<Map<String, dynamic>?> punchIn() async {
    if (!isAuthenticated) return null;
    try {
      final response = await _postWithAuth(Uri.parse('$_baseUrl/api/sync/punch-in'));
      if (response.statusCode == 200 || response.statusCode == 201) {
        return jsonDecode(response.body) as Map<String, dynamic>;
      }
    } catch (e) {
      print('Error punching in: $e');
    }
    return null;
  }

  static Future<Map<String, dynamic>?> punchOut() async {
    if (!isAuthenticated) return null;
    try {
      final response = await _postWithAuth(Uri.parse('$_baseUrl/api/sync/punch-out'));
      if (response.statusCode == 200) {
        return jsonDecode(response.body) as Map<String, dynamic>;
      }
    } catch (e) {
      print('Error punching out: $e');
    }
    return null;
  }

  static Future<Map<String, dynamic>?> syncBatch(Map<String, dynamic> payload) async {
    if (!isAuthenticated) return null;
    try {
      final response = await _postWithAuth(
        Uri.parse('$_baseUrl/api/sync/batch'),
        body: jsonEncode(payload),
      );
      if (response.statusCode == 200) {
        return jsonDecode(response.body) as Map<String, dynamic>;
      }
    } catch (e) {
      print('Error syncing batch: $e');
    }
    return null;
  }

  static Future<Map<String, dynamic>?> fetchTelecallerPerformance({
    String range = 'today',
    String? from,
    String? to,
  }) async {
    if (!isAuthenticated) return null;
    try {
      final params = <String>['range=$range'];
      if (from != null) params.add('from=$from');
      if (to != null) params.add('to=$to');
      final response = await _getWithAuth(
        Uri.parse('$_baseUrl/api/performance/telecaller?${params.join('&')}'),
      );
      if (response.statusCode == 200) {
        return jsonDecode(response.body) as Map<String, dynamic>;
      }
    } catch (e) {
      print('Error fetching telecaller performance: $e');
    }
    return null;
  }

  static Future<Map<String, dynamic>> recordSale({
    int? contactId,
    double amount = 0,
    String notes = '',
  }) async {
    if (!isAuthenticated) return {'success': false, 'error': 'Not authenticated'};
    try {
      final response = await _postWithAuth(
        Uri.parse('$_baseUrl/api/performance/sales'),
        body: jsonEncode({
          'contactId': contactId,
          'amount': amount,
          'notes': notes,
        }),
      );
      final data = jsonDecode(response.body);
      if (response.statusCode == 201) {
        return {'success': true, 'sale': data['sale']};
      }
      return {'success': false, 'error': data['error'] ?? 'Failed to record sale'};
    } catch (e) {
      return {'success': false, 'error': 'Connection error: $e'};
    }
  }

  static Future<Map<String, dynamic>?> fetchMySalaryAndTargets({String? month}) async {
    if (!isAuthenticated) return null;
    try {
      final url = month != null && month.isNotEmpty
          ? '$_baseUrl/api/salary/my?month=$month'
          : '$_baseUrl/api/salary/my';
      final response = await _getWithAuth(Uri.parse(url));
      if (response.statusCode == 200) {
        return jsonDecode(response.body) as Map<String, dynamic>;
      }
    } catch (e) {
      print('Error fetching salary and targets: $e');
    }
    return null;
  }
}
