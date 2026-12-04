import 'dart:convert';
import 'dart:io';
import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:eazzio_telecaller/services/api_service.dart';
import 'package:eazzio_telecaller/services/call_sync/phone_normalizer.dart';

/// Isolated READ_CALL_LOG sync module.
/// Kept separate from UI and business logic so it can be swapped for
/// cloud telephony or managed distribution if Google Play restricts READ_CALL_LOG.
class CallSyncModule {
  CallSyncModule._();
  static final CallSyncModule instance = CallSyncModule._();

  static const MethodChannel _channel = MethodChannel('com.eazzio.eazzio_telecaller/app_control');
  static const String _kLeadNumbersCacheKey = 'cached_company_lead_numbers';
  static const String _kPendingCallsKey = 'pending_sync_calls_queue';
  static const String _kLastCallScanMsKey = 'last_call_sync_scan_ms';

  bool get isSupportedPlatform => Platform.isAndroid;

  /// Refresh the local cache of company lead/customer normalized numbers.
  Future<Set<String>> refreshLeadNumbersCache() async {
    final prefs = await SharedPreferences.getInstance();
    final existing = (prefs.getStringList(_kLeadNumbersCacheKey) ?? []).toSet();
    final allotted = (prefs.getStringList('allotted_phone_numbers') ?? [])
        .map(normalizePhoneNumber)
        .where((e) => e.isNotEmpty);
    existing.addAll(allotted);

    final remote = await ApiService.fetchLeadNumbers();
    if (remote.isNotEmpty) {
      final merged = {...existing, ...remote.map(normalizePhoneNumber).where((e) => e.isNotEmpty)};
      await prefs.setStringList(_kLeadNumbersCacheKey, merged.toList());
      return merged;
    }
    return existing;
  }

  Future<Set<String>> getCachedLeadNumbers() async {
    final prefs = await SharedPreferences.getInstance();
    final list = prefs.getStringList(_kLeadNumbersCacheKey) ?? [];
    final allotted = (prefs.getStringList('allotted_phone_numbers') ?? [])
        .map(normalizePhoneNumber)
        .where((e) => e.isNotEmpty);
    return {...list, ...allotted};
  }

  /// Check if a call timestamp falls within tracked hours (Punch In..Out or shift hours).
  bool isWithinTrackedHours(
    DateTime callTime, {
    DateTime? punchInAt,
    DateTime? punchOutAt,
    String shiftStart = '09:30',
    String shiftEnd = '18:30',
  }) {
    if (punchInAt != null) {
      if (callTime.isBefore(punchInAt)) return false;
      if (punchOutAt != null && callTime.isAfter(punchOutAt)) return false;
      return true;
    }
    // Fallback to configured shift hours in local time
    final startParts = shiftStart.split(':');
    final endParts = shiftEnd.split(':');
    if (startParts.length == 2 && endParts.length == 2) {
      final local = callTime.toLocal();
      final mins = local.hour * 60 + local.minute;
      final sMins = (int.tryParse(startParts[0]) ?? 9) * 60 + (int.tryParse(startParts[1]) ?? 30);
      final eMins = (int.tryParse(endParts[0]) ?? 18) * 60 + (int.tryParse(endParts[1]) ?? 30);
      return mins >= sMins && mins <= eMins;
    }
    return true;
  }

  /// Scan Android call log, filter strictly to company lead numbers,
  /// and enqueue to persistent offline storage. Personal numbers NEVER leave the device.
  Future<int> collectAndQueueMatchedCalls({
    DateTime? punchInAt,
    DateTime? punchOutAt,
    String shiftStart = '09:30',
    String shiftEnd = '18:30',
    bool enforceHours = false,
  }) async {
    if (!isSupportedPlatform) return 0;

    final prefs = await SharedPreferences.getInstance();
    final hasConsent = prefs.getBool('tracking_consent_accepted') ?? false;
    if (!hasConsent) return 0;

    final leadNumbers = await getCachedLeadNumbers();
    if (leadNumbers.isEmpty) return 0;

    final int? selectedSimSlot = prefs.getInt('selected_sim_slot');
    final int? selectedSimSubId = prefs.getInt('selected_sim_sub_id');

    final int lastScanMs = prefs.getInt(_kLastCallScanMsKey) ??
        DateTime.now().subtract(const Duration(hours: 24)).millisecondsSinceEpoch;

    List<dynamic> rawCalls = [];
    try {
      final res = await _channel.invokeMethod('getRecentCallLogs', {'sinceTimestamp': lastScanMs});
      if (res is List) rawCalls = res;
    } catch (e) {
      print('[CallSyncModule] Failed reading device call log: $e');
      return 0;
    }

    if (rawCalls.isEmpty) return 0;

    final queue = await getPendingQueue();
    final existingKeys = queue
        .map((c) => '${normalizePhoneNumber(c['phoneNumber'])}_${c['startAt']}')
        .toSet();

    int added = 0;
    int maxSeenMs = lastScanMs;

    for (final item in rawCalls) {
      if (item is! Map) continue;
      final rawNumber = (item['number'] ?? '').toString();
      final norm = normalizePhoneNumber(rawNumber);
      if (norm.isEmpty || !leadNumbers.contains(norm)) {
        // Privacy rule: personal / non-company numbers are discarded immediately on-device
        continue;
      }

      final tsMs = (item['timestamp'] as num?)?.toInt() ?? 0;
      if (tsMs <= 0) continue;
      if (tsMs > maxSeenMs) maxSeenMs = tsMs;

      final callTime = DateTime.fromMillisecondsSinceEpoch(tsMs, isUtc: true);
      if (enforceHours &&
          !isWithinTrackedHours(
            callTime,
            punchInAt: punchInAt,
            punchOutAt: punchOutAt,
            shiftStart: shiftStart,
            shiftEnd: shiftEnd,
          )) {
        continue;
      }

      // Dual SIM filter if native call log provides sim/subscription id
      final itemSimSlot = (item['simSlot'] as num?)?.toInt();
      final itemSubId = item['phoneAccountId']?.toString();
      if (selectedSimSlot != null && itemSimSlot != null && itemSimSlot != selectedSimSlot) {
        continue;
      }
      if (selectedSimSubId != null && itemSubId != null && itemSubId.isNotEmpty) {
        if (!itemSubId.contains(selectedSimSubId.toString())) {
          // Some OEMs encode subId or ICCID; only skip if numeric subId clearly differs
          final parsedSub = int.tryParse(itemSubId);
          if (parsedSub != null && parsedSub != selectedSimSubId) continue;
        }
      }

      final duration = (item['duration'] as num?)?.toInt() ?? 0;
      final rawType = (item['type'] ?? '').toString().toUpperCase();
      String direction = 'outgoing';
      if (rawType.contains('INCOMING')) direction = 'incoming';
      if (rawType.contains('MISSED')) direction = 'missed';

      final startAtIso = callTime.toIso8601String();
      final dedupKey = '${norm}_$startAtIso';
      if (existingKeys.contains(dedupKey)) continue;

      existingKeys.add(dedupKey);
      queue.add({
        'phoneNumber': rawNumber,
        'direction': direction,
        'startAt': startAtIso,
        'durationSeconds': duration,
        'simSlot': itemSimSlot ?? selectedSimSlot,
      });
      added++;
    }

    await prefs.setString(_kPendingCallsKey, jsonEncode(queue));
    if (maxSeenMs > lastScanMs) {
      await prefs.setInt(_kLastCallScanMsKey, maxSeenMs);
    }
    return added;
  }

  Future<List<Map<String, dynamic>>> getPendingQueue() async {
    final prefs = await SharedPreferences.getInstance();
    final raw = prefs.getString(_kPendingCallsKey);
    if (raw == null || raw.isEmpty) return [];
    try {
      final decoded = jsonDecode(raw) as List<dynamic>;
      return decoded.map((e) => Map<String, dynamic>.from(e as Map)).toList();
    } catch (_) {
      return [];
    }
  }

  Future<void> clearSyncedCalls(int count) async {
    final prefs = await SharedPreferences.getInstance();
    final queue = await getPendingQueue();
    if (count >= queue.length) {
      await prefs.remove(_kPendingCallsKey);
    } else if (count > 0) {
      await prefs.setString(_kPendingCallsKey, jsonEncode(queue.sublist(count)));
    }
  }
}
