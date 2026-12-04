import 'dart:convert';
import 'dart:io';
import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:eazzio_telecaller/services/api_service.dart';
import 'package:eazzio_telecaller/services/call_sync/call_sync_module.dart';

class WorkTimeTracker {
  WorkTimeTracker._();
  static final WorkTimeTracker instance = WorkTimeTracker._();

  static const MethodChannel _channel = MethodChannel('com.eazzio.eazzio_telecaller/app_control');
  static const String _kPendingIntervalsKey = 'pending_sync_intervals_queue';
  static const String _kAllowedAppsCacheKey = 'cached_allowed_work_apps';
  static const String _kLastUsageScanMsKey = 'last_usage_stats_scan_ms';
  static const String _kLastSyncedAtKey = 'last_batch_synced_at';

  DateTime? _foregroundStartAt;
  bool _isSyncing = false;

  bool isPunchedIn = false;
  DateTime? punchInAt;
  DateTime? punchOutAt;
  String shiftStart = '09:30';
  String shiftEnd = '18:30';
  List<String> allowedWorkApps = [
    'com.google.android.dialer',
    'com.android.dialer',
    'com.samsung.android.dialer',
    'com.whatsapp.w4b',
  ];

  Future<void> initFromServer() async {
    final prefs = await SharedPreferences.getInstance();
    final cachedApps = prefs.getStringList(_kAllowedAppsCacheKey);
    if (cachedApps != null && cachedApps.isNotEmpty) {
      allowedWorkApps = cachedApps;
    }

    final status = await ApiService.fetchWorkSessionStatus();
    if (status != null) {
      isPunchedIn = status['isPunchedIn'] == true;
      final active = status['activeSession'] as Map<String, dynamic>?;
      if (active != null && active['punch_in_at'] != null) {
        punchInAt = DateTime.tryParse(active['punch_in_at'].toString());
      }
      if (active != null && active['punch_out_at'] != null) {
        punchOutAt = DateTime.tryParse(active['punch_out_at'].toString());
      }
      final cfg = status['config'] as Map<String, dynamic>?;
      if (cfg != null) {
        shiftStart = (cfg['shiftStartTime'] ?? shiftStart).toString();
        shiftEnd = (cfg['shiftEndTime'] ?? shiftEnd).toString();
        if (cfg['allowedWorkApps'] is List) {
          allowedWorkApps = (cfg['allowedWorkApps'] as List).map((e) => e.toString()).toList();
          await prefs.setStringList(_kAllowedAppsCacheKey, allowedWorkApps);
        }
      }
    }
    await CallSyncModule.instance.refreshLeadNumbersCache();
  }

  Future<bool> punchIn() async {
    final res = await ApiService.punchIn();
    if (res != null && res['success'] == true) {
      isPunchedIn = true;
      final session = res['session'] as Map<String, dynamic>?;
      punchInAt = session?['punch_in_at'] != null
          ? DateTime.tryParse(session!['punch_in_at'].toString())
          : DateTime.now().toUtc();
      punchOutAt = null;
      onAppResumed();
      return true;
    }
    return false;
  }

  Future<bool> punchOut() async {
    await onAppPaused();
    await syncNow();
    final res = await ApiService.punchOut();
    if (res != null && res['success'] == true) {
      isPunchedIn = false;
      punchOutAt = DateTime.now().toUtc();
      return true;
    }
    return false;
  }

  void onAppResumed() {
    _foregroundStartAt ??= DateTime.now().toUtc();
  }

  Future<void> onAppPaused() async {
    if (_foregroundStartAt == null) return;
    final start = _foregroundStartAt!;
    final end = DateTime.now().toUtc();
    _foregroundStartAt = null;

    if (end.isAfter(start) && end.difference(start).inSeconds >= 1) {
      await _enqueueInterval({
        'source': 'app_foreground',
        'packageName': 'com.eazzio.eazzio_telecaller',
        'startAt': start.toIso8601String(),
        'endAt': end.toIso8601String(),
      });
    }
  }

  Future<void> _enqueueInterval(Map<String, dynamic> interval) async {
    final prefs = await SharedPreferences.getInstance();
    final list = await _getPendingIntervals();
    list.add(interval);
    await prefs.setString(_kPendingIntervalsKey, jsonEncode(list));
  }

  Future<List<Map<String, dynamic>>> _getPendingIntervals() async {
    final prefs = await SharedPreferences.getInstance();
    final raw = prefs.getString(_kPendingIntervalsKey);
    if (raw == null || raw.isEmpty) return [];
    try {
      final decoded = jsonDecode(raw) as List<dynamic>;
      return decoded.map((e) => Map<String, dynamic>.from(e as Map)).toList();
    } catch (_) {
      return [];
    }
  }

  Future<Map<String, dynamic>> checkPermissionsStatus() async {
    if (!Platform.isAndroid) {
      return {
        'usageAccess': false,
        'callLog': false,
        'batteryOptimization': true,
        'isIosLimited': true,
      };
    }

    bool usageAccess = false;
    bool callLog = false;
    bool batteryOpt = false;
    try {
      usageAccess = (await _channel.invokeMethod('checkUsageStatsPermission')) == true;
    } catch (_) {}
    try {
      callLog = (await _channel.invokeMethod('checkCallLogPermission')) == true;
    } catch (_) {}
    try {
      batteryOpt = (await _channel.invokeMethod('isIgnoringBatteryOptimizations')) == true;
    } catch (_) {}

    return {
      'usageAccess': usageAccess,
      'callLog': callLog,
      'batteryOptimization': batteryOpt,
      'isIosLimited': false,
    };
  }

  Future<void> openUsageStatsSettings() async {
    if (!Platform.isAndroid) return;
    try {
      await _channel.invokeMethod('openUsageStatsSettings');
    } catch (_) {}
  }

  /// Collects allow-listed work app intervals (Android only).
  Future<void> _collectWorkAppIntervals() async {
    if (!Platform.isAndroid) return;
    final prefs = await SharedPreferences.getInstance();
    final hasConsent = prefs.getBool('tracking_consent_accepted') ?? false;
    if (!hasConsent || allowedWorkApps.isEmpty) return;

    final perms = await checkPermissionsStatus();
    if (perms['usageAccess'] != true) return;

    final nowMs = DateTime.now().millisecondsSinceEpoch;
    final defaultStart = nowMs - 3600000;
    final lastScanMs = prefs.getInt(_kLastUsageScanMsKey) ?? defaultStart;
    final startMs = lastScanMs < defaultStart ? defaultStart : lastScanMs;
    if (nowMs <= startMs) return;

    try {
      final res = await _channel.invokeMethod('getAllowedWorkAppUsage', {
        'allowedPackages': allowedWorkApps,
        'startMs': startMs,
        'endMs': nowMs,
      });
      if (res is List) {
        final existing = await _getPendingIntervals();
        for (final item in res) {
          if (item is! Map) continue;
          final sMs = (item['startMs'] as num?)?.toInt() ?? 0;
          final eMs = (item['endMs'] as num?)?.toInt() ?? 0;
          final pkg = (item['packageName'] ?? '').toString();
          if (eMs > sMs && allowedWorkApps.contains(pkg)) {
            existing.add({
              'source': 'work_app',
              'packageName': pkg,
              'startAt': DateTime.fromMillisecondsSinceEpoch(sMs, isUtc: true).toIso8601String(),
              'endAt': DateTime.fromMillisecondsSinceEpoch(eMs, isUtc: true).toIso8601String(),
            });
          }
        }
        await prefs.setString(_kPendingIntervalsKey, jsonEncode(existing));
      }
      await prefs.setInt(_kLastUsageScanMsKey, nowMs);
    } catch (e) {
      print('[WorkTimeTracker] Error collecting work app usage: $e');
    }
  }

  /// Flushes pending foreground intervals, allow-listed work app intervals,
  /// and matched work calls to POST /api/sync/batch.
  Future<String?> syncNow() async {
    if (_isSyncing || !ApiService.isAuthenticated) return null;
    _isSyncing = true;
    try {
      final prefs = await SharedPreferences.getInstance();
      final hasConsent = prefs.getBool('tracking_consent_accepted') ?? false;

      // Close and re-open live foreground slice so ongoing app time is uploaded
      if (_foregroundStartAt != null) {
        await onAppPaused();
        onAppResumed();
      }

      if (hasConsent) {
        await _collectWorkAppIntervals();
        await CallSyncModule.instance.collectAndQueueMatchedCalls(
          enforceHours: false,
        );
      }

      final intervals = await _getPendingIntervals();
      final fgIntervals = intervals.where((e) => e['source'] == 'app_foreground').toList();
      final workIntervals = intervals.where((e) => e['source'] == 'work_app').toList();
      final calls = await CallSyncModule.instance.getPendingQueue();
      final perms = await checkPermissionsStatus();

      Map<String, dynamic> devInfo = {'platform': Platform.isIOS ? 'ios' : 'android'};
      if (Platform.isAndroid) {
        try {
          final info = await _channel.invokeMethod('getDeviceInfo');
          if (info is Map) devInfo = Map<String, dynamic>.from(info);
        } catch (_) {}
      }

      final deviceUid = await ApiService.getOrCreateDeviceUid();
      final res = await ApiService.syncBatch({
        'deviceUid': deviceUid,
        'platform': devInfo['platform'] ?? 'android',
        'appVersion': devInfo['appVersion'] ?? '1.0.0',
        'selectedSimSlot': prefs.getInt('selected_sim_slot'),
        'permissions': perms,
        'appForegroundIntervals': fgIntervals,
        'workAppIntervals': workIntervals,
        'calls': calls,
      });

      if (res != null && res['success'] == true) {
        // Clear uploaded queues only after server confirms 200
        await prefs.remove(_kPendingIntervalsKey);
        await CallSyncModule.instance.clearSyncedCalls(calls.length);
        final lastSynced = res['lastSyncedAt']?.toString() ?? DateTime.now().toUtc().toIso8601String();
        await prefs.setString(_kLastSyncedAtKey, lastSynced);

        final cfg = res['config'] as Map<String, dynamic>?;
        if (cfg != null && cfg['allowedWorkApps'] is List) {
          allowedWorkApps = (cfg['allowedWorkApps'] as List).map((e) => e.toString()).toList();
          await prefs.setStringList(_kAllowedAppsCacheKey, allowedWorkApps);
        }
        return lastSynced;
      }
      return prefs.getString(_kLastSyncedAtKey);
    } finally {
      _isSyncing = false;
    }
  }
}
