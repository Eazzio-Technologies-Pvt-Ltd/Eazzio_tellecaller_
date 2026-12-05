import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:shared_preferences/shared_preferences.dart';

class AuthService {
  AuthService._();

  static const FlutterSecureStorage _storage = FlutterSecureStorage(
    aOptions: AndroidOptions(encryptedSharedPreferences: true),
  );
  static const String _accessTokenKey = 'eazzio_access_token';
  static const String _refreshTokenKey = 'eazzio_refresh_token';
  static const String _sessionKey = 'eazzio_auth_session';

  static String? _accessToken;
  static String? _refreshToken;

  static String? get accessToken => _accessToken;
  static String? get refreshToken => _refreshToken;
  static bool get isAuthenticated =>
      (_accessToken?.isNotEmpty ?? false) || (_refreshToken?.isNotEmpty ?? false);

  static Future<void> init() async {
    final storedSession = await _storage.read(key: _sessionKey);
    if (storedSession != null && storedSession.isNotEmpty) {
      try {
        final session = jsonDecode(storedSession) as Map<String, dynamic>;
        _accessToken = session['accessToken'] as String?;
        _refreshToken = session['refreshToken'] as String?;
      } on FormatException catch (error) {
        debugPrint('[AuthService] Stored auth session is invalid: $error');
      } on TypeError catch (error) {
        debugPrint('[AuthService] Stored auth session has an invalid shape: $error');
      }
    }

    _accessToken ??= await _storage.read(key: _accessTokenKey);
    _refreshToken ??= await _storage.read(key: _refreshTokenKey);

    final prefs = await SharedPreferences.getInstance();
    if (_accessToken == null) {
      final legacyToken = prefs.getString('auth_token');
      if (legacyToken != null && legacyToken.isNotEmpty) {
        _accessToken = legacyToken;
        await _storage.write(key: _accessTokenKey, value: legacyToken);
        await prefs.remove('auth_token');
      }
    }

    if (_accessToken != null && _refreshToken != null) {
      await persistTokens(_accessToken!, _refreshToken!);
    }
  }

  static Future<void> persistTokens(String accessToken, String refreshToken) async {
    _accessToken = accessToken;
    _refreshToken = refreshToken;
    await _storage.write(
      key: _sessionKey,
      value: jsonEncode({
        'accessToken': accessToken,
        'refreshToken': refreshToken,
      }),
    );
    await _storage.write(key: _refreshTokenKey, value: refreshToken);
    await _storage.write(key: _accessTokenKey, value: accessToken);
  }

  static void updateAccessToken(String? value) {
    _accessToken = value;
  }

  static void updateRefreshToken(String? value) {
    _refreshToken = value;
  }

  static Future<void> logout({
    required String reason,
    String? endpoint,
    int? statusCode,
  }) async {
    final localTimestamp = DateTime.now().toIso8601String();
    final utcTimestamp = DateTime.now().toUtc().toIso8601String();
    debugPrint(
      '[AuthService] logout reason=$reason endpoint=${endpoint ?? 'user_action'} '
      'statusCode=${statusCode ?? 'none'} local=$localTimestamp utc=$utcTimestamp',
    );

    _accessToken = null;
    _refreshToken = null;
    await _storage.delete(key: _sessionKey);
    await _storage.delete(key: _accessTokenKey);
    await _storage.delete(key: _refreshTokenKey);

    final prefs = await SharedPreferences.getInstance();
    await prefs.remove('auth_token');
    await prefs.remove('user_name');
    await prefs.remove('user_email');
    await prefs.remove('user_role');
    await prefs.remove('user_id');
    await prefs.remove('company_reg_num');
    await prefs.setBool('explicit_logout', true);
    await prefs.remove('backgrounded_at_ms');
  }
}
