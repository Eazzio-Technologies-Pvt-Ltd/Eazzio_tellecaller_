import 'dart:io';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:eazzio_telecaller/services/work_time_tracker.dart';

class TrackingOnboardingScreen extends StatefulWidget {
  const TrackingOnboardingScreen({super.key});

  @override
  State<TrackingOnboardingScreen> createState() => _TrackingOnboardingScreenState();
}

class _TrackingOnboardingScreenState extends State<TrackingOnboardingScreen> with WidgetsBindingObserver {
  static const MethodChannel _channel = MethodChannel('com.eazzio.eazzio_telecaller/app_control');

  bool _consentAccepted = false;
  bool _usageGranted = false;
  bool _callLogGranted = false;
  bool _batteryIgnored = false;
  String _manufacturer = '';

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _loadStatus();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      _loadStatus();
    }
  }

  Future<void> _loadStatus() async {
    final prefs = await SharedPreferences.getInstance();
    final consent = prefs.getBool('tracking_consent_accepted') ?? false;
    final perms = await WorkTimeTracker.instance.checkPermissionsStatus();
    String mfg = '';
    if (Platform.isAndroid) {
      try {
        final info = await _channel.invokeMethod('getDeviceInfo');
        if (info is Map) {
          mfg = (info['manufacturer'] ?? '').toString().toLowerCase();
        }
      } catch (_) {}
    }
    if (mounted) {
      setState(() {
        _consentAccepted = consent;
        _usageGranted = perms['usageAccess'] == true;
        _callLogGranted = perms['callLog'] == true;
        _batteryIgnored = perms['batteryOptimization'] == true;
        _manufacturer = mfg;
      });
    }
  }

  Future<void> _acceptConsent() async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool('tracking_consent_accepted', true);
    await prefs.setString('tracking_consent_at', DateTime.now().toUtc().toIso8601String());
    setState(() => _consentAccepted = true);
  }

  String _getOemBatteryTip() {
    if (_manufacturer.contains('xiaomi') || _manufacturer.contains('redmi') || _manufacturer.contains('poco')) {
      return 'Xiaomi / MIUI: Go to Settings > Apps > Manage Apps > Eazzio Telecaller > Battery Saver > No restrictions, and enable Autostart.';
    }
    if (_manufacturer.contains('oppo') || _manufacturer.contains('realme')) {
      return 'Oppo / Realme: Go to Settings > App Management > Eazzio Telecaller > Battery Usage > Allow background activity & Allow auto-launch.';
    }
    if (_manufacturer.contains('vivo') || _manufacturer.contains('iqoo')) {
      return 'Vivo / iQOO: Go to Settings > Battery > Background power consumption management > Eazzio Telecaller > High background power usage.';
    }
    if (_manufacturer.contains('samsung')) {
      return 'Samsung: Go to Settings > Apps > Eazzio Telecaller > Battery > Unrestricted (and remove from Sleeping / Deep sleeping apps).';
    }
    return 'On Xiaomi, Oppo, Vivo, Realme, and Samsung devices, set Battery usage for Eazzio Telecaller to Unrestricted / No restrictions so background call sync is not killed.';
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    return Scaffold(
      appBar: AppBar(
        title: const Text('Work Tracking & Permissions'),
      ),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          _buildCard(
            isDark: isDark,
            title: '1. Transparency & Consent',
            statusText: _consentAccepted ? 'Accepted' : 'Required',
            statusOk: _consentAccepted,
            body: const Text(
              'When you Punch In (or during your configured shift hours), Eazzio Telecaller tracks:\n'
              '• Foreground time inside this app\n'
              '• Usage of company allow-listed work apps only (e.g., Dialer, WhatsApp Business)\n'
              '• Calls matching company lead/customer numbers\n\n'
              'Personal calls and non-work apps are NEVER read or uploaded.',
            ),
            action: _consentAccepted
                ? null
                : ElevatedButton(
                    onPressed: _acceptConsent,
                    child: const Text('I Understand & Consent'),
                  ),
          ),
          const SizedBox(height: 12),
          if (Platform.isAndroid) ...[
            _buildCard(
              isDark: isDark,
              title: '2. Usage Access (Work Apps)',
              statusText: _usageGranted ? 'Granted' : 'Not Granted',
              statusOk: _usageGranted,
              body: const Text(
                'Usage Access lets Eazzio measure active time in your company allow-listed work apps (like Dialer or WhatsApp Business) so your Total Working Time is accurate.',
              ),
              action: Row(
                children: [
                  ElevatedButton(
                    onPressed: _consentAccepted
                        ? () async {
                            await WorkTimeTracker.instance.openUsageStatsSettings();
                          }
                        : null,
                    child: const Text('Open Usage Settings'),
                  ),
                  const SizedBox(width: 8),
                  TextButton(
                    onPressed: _loadStatus,
                    child: const Text('Refresh Status'),
                  ),
                ],
              ),
            ),
            const SizedBox(height: 12),
            _buildCard(
              isDark: isDark,
              title: '3. Call Log Permission',
              statusText: _callLogGranted ? 'Granted' : 'Not Granted',
              statusOk: _callLogGranted,
              body: const Text(
                'Allows matching calls to company leads/customers for Calling Time and Efficiency metrics. Personal numbers are filtered out on your phone.',
              ),
              action: ElevatedButton(
                onPressed: _consentAccepted
                    ? () async {
                        await _channel.invokeMethod('requestCallLogPermission');
                        await Future.delayed(const Duration(milliseconds: 800));
                        await _loadStatus();
                      }
                    : null,
                child: const Text('Grant Call Log Access'),
              ),
            ),
            const SizedBox(height: 12),
            _buildCard(
              isDark: isDark,
              title: '4. Battery Optimization (OEM Guide)',
              statusText: _batteryIgnored ? 'Unrestricted' : 'Restricted',
              statusOk: _batteryIgnored,
              body: Text(_getOemBatteryTip()),
              action: ElevatedButton(
                onPressed: () async {
                  await _channel.invokeMethod('requestIgnoreBatteryOptimizations');
                },
                child: const Text('Allow Unrestricted Battery'),
              ),
            ),
          ] else ...[
            _buildCard(
              isDark: isDark,
              title: 'iOS Platform Notice',
              statusText: 'App-Only Mode',
              statusOk: true,
              body: const Text(
                'iOS does not allow third-party apps to access the device call log or other apps\' usage. '
                'Only your active time inside Eazzio Telecaller is tracked. Call sync is not available on iOS.',
              ),
            ),
          ],
          const SizedBox(height: 20),
          ElevatedButton(
            onPressed: () => Navigator.pop(context, _consentAccepted),
            child: const Text('Done'),
          ),
        ],
      ),
    );
  }

  Widget _buildCard({
    required bool isDark,
    required String title,
    required String statusText,
    required bool statusOk,
    required Widget body,
    Widget? action,
  }) {
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: isDark ? const Color(0xFF151822) : Colors.white,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: statusOk ? Colors.green.withOpacity(0.4) : Colors.orange.withOpacity(0.4)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Expanded(child: Text(title, style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 16))),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                decoration: BoxDecoration(
                  color: (statusOk ? Colors.green : Colors.orange).withOpacity(0.15),
                  borderRadius: BorderRadius.circular(8),
                ),
                child: Text(
                  statusText,
                  style: TextStyle(color: statusOk ? Colors.green : Colors.orange, fontWeight: FontWeight.w600, fontSize: 12),
                ),
              ),
            ],
          ),
          const SizedBox(height: 8),
          body,
          if (action != null) ...[
            const SizedBox(height: 12),
            action,
          ],
        ],
      ),
    );
  }
}
