import 'dart:async';
import 'dart:io';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:intl/intl.dart';
import 'package:permission_handler/permission_handler.dart';
import 'package:call_log/call_log.dart';
import 'package:phone_state/phone_state.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:image_picker/image_picker.dart';
import 'package:eazzio_telecaller/services/api_service.dart';
import 'package:eazzio_telecaller/services/telemetry_service.dart';
import 'package:eazzio_telecaller/services/call_service.dart';
import 'package:eazzio_telecaller/screens/calling_screen.dart';
import 'package:eazzio_telecaller/screens/direct_call_screen.dart';
import 'package:eazzio_telecaller/screens/login_screen.dart';
import 'package:eazzio_telecaller/screens/performance_dashboard_screen.dart';
import 'package:eazzio_telecaller/screens/salary_targets_screen.dart';
import 'package:eazzio_telecaller/services/work_time_tracker.dart';
import 'package:eazzio_telecaller/main.dart';
import 'package:eazzio_telecaller/services/layout_service.dart';

class DashboardScreen extends StatefulWidget {
  const DashboardScreen({super.key});

  @override
  State<DashboardScreen> createState() => _DashboardScreenState();
}

class _DashboardScreenState extends State<DashboardScreen> with WidgetsBindingObserver {
  final TelemetryService _telemetry = TelemetryService();
  final CallService _callService = CallService();
  int _leadHoldingPeriod = 7;
  Timer? _uiRefreshTimer;
  Timer? _syncTimer;
  bool _isSyncing = false;
  bool _endConfirmArmed = false;
  Timer? _endResetTimer;
  List<Map<String, dynamic>> _availableSims = [];
  bool _loadingSims = false;
  bool _permissionDenied = false;
  bool _isDefaultDialer = true;
  bool _isIgnoringBattery = true;
  DateTime? _callStartTimestamp;
  PhoneStateStatus? _lastPhoneState;
  StreamSubscription? _phoneStateSub;

  int _currentTabIndex = 1;
  bool _showProfile = false;
  Map<String, dynamic>? _profileUser;
  bool _loadingProfile = false;
  List<dynamic> _colleagues = [];
  List<dynamic> _allottedContacts = [];
  List<dynamic> _transferRequests = [];
  bool _loadingContacts = false;
  bool _loadingTransfers = false;
  String _profileImagePath = '';
  String _searchQuery = '';
  final TextEditingController _profileNameController = TextEditingController();
  final TextEditingController _transferReasonController = TextEditingController();
  int? _selectedColleagueId;

  Future<void> _fetchAndSelectSim() async {
    final status = await Permission.phone.request();
    if (!status.isGranted) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Phone State permission is required to select SIM slots.')),
      );
      return;
    }

    setState(() {
      _loadingSims = true;
    });

    try {
      const channel = MethodChannel('com.eazzio.eazzio_telecaller/app_control');
      final List<dynamic>? sims = await channel.invokeMethod('getAvailableSims');
      
      if (sims != null) {
        setState(() {
          _availableSims = sims.map((e) => Map<String, dynamic>.from(e)).toList();
        });
      }
      
      _showSimPickerDialog();
    } catch (e) {
      print('Error fetching sims: $e');
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Error loading SIM info: $e')),
      );
    } finally {
      setState(() {
        _loadingSims = false;
      });
    }
  }

  void _showSimPickerDialog() {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final cardColor = isDark ? const Color(0xFF12131A) : Colors.white;
    final textColor = isDark ? Colors.white : const Color(0xFF111827);
    final subtextColor = isDark ? const Color(0xFF9CA3AF) : const Color(0xFF4B5563);

    showDialog(
      context: context,
      builder: (context) => AlertDialog(
        backgroundColor: cardColor,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
        title: Text('Select Calling SIM Slot', style: TextStyle(color: textColor, fontWeight: FontWeight.bold, fontSize: 18)),
        content: _availableSims.isEmpty
            ? Text('No active SIM cards detected. The app will use the system default dialer.', style: TextStyle(color: subtextColor, fontSize: 14))
            : Container(
                width: double.maxFinite,
                child: ListView.builder(
                  shrinkWrap: true,
                  itemCount: _availableSims.length + 1,
                  itemBuilder: (context, index) {
                    if (index == 0) {
                      return ListTile(
                        title: Text('Default Dialer (System Prompts)', style: TextStyle(color: textColor, fontWeight: FontWeight.w600)),
                        subtitle: Text('Let Android manage SIM selection', style: TextStyle(color: subtextColor, fontSize: 12)),
                        leading: Radio<int?>(
                          value: null,
                          groupValue: _callService.selectedSlotIndex,
                          activeColor: const Color(0xFF6366F1),
                          onChanged: (val) {
                            _selectSim(null, null, 'Default Dialer');
                            Navigator.pop(context);
                          },
                        ),
                        onTap: () {
                          _selectSim(null, null, 'Default Dialer');
                          Navigator.pop(context);
                        },
                      );
                    }
                    
                    final sim = _availableSims[index - 1];
                    final int slot = sim['slotIndex'] ?? 0;
                    final int subId = sim['subscriptionId'] ?? -1;
                    final String carrier = sim['carrierName'] ?? 'Unknown';
                    final String name = sim['displayName'] ?? 'SIM ${slot + 1}';
                    
                    return ListTile(
                      title: Text('$name ($carrier)', style: TextStyle(color: textColor, fontWeight: FontWeight.w600)),
                      subtitle: Text('SIM Card Slot ${slot + 1}', style: TextStyle(color: subtextColor, fontSize: 12)),
                      leading: Radio<int?>(
                        value: slot,
                        groupValue: _callService.selectedSlotIndex,
                        activeColor: const Color(0xFF6366F1),
                        onChanged: (val) {
                          _selectSim(slot, subId, '$name ($carrier)');
                          Navigator.pop(context);
                        },
                      ),
                      onTap: () {
                        _selectSim(slot, subId, '$name ($carrier)');
                        Navigator.pop(context);
                      },
                    );
                  },
                ),
              ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context),
            child: Text('Close', style: TextStyle(color: subtextColor)),
          ),
        ],
      ),
    );
  }

  void _selectSim(int? slotIndex, int? subscriptionId, String label) async {
    await _callService.saveSimSelection(slotIndex, subscriptionId, label);
    setState(() {});
  }

  Widget _buildSimSelectionCard() {
    final layout = ResponsiveLayout(context);
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final cardColor = isDark ? const Color(0xFF12131A) : Colors.white;
    final textColor = isDark ? Colors.white : const Color(0xFF111827);
    final subtextColor = isDark ? const Color(0xFF94A3B8) : const Color(0xFF64748B);

    final String label = _callService.selectedSimLabel ?? 'Default Dialer (System Prompts)';
    Widget simLabelWidget;
    if (label.contains(' (')) {
      final parts = label.split(' (');
      simLabelWidget = RichText(
        text: TextSpan(
          children: [
            TextSpan(
              text: parts[0],
              style: TextStyle(
                fontSize: layout.scale(13.0, 15.0),
                fontWeight: FontWeight.bold,
                color: textColor,
              ),
            ),
            TextSpan(
              text: ' (${parts[1]}',
              style: TextStyle(
                fontSize: layout.scale(11.0, 13.0),
                fontWeight: FontWeight.normal,
                color: isDark ? const Color(0xFF64748B) : const Color(0xFF94A3B8),
              ),
            ),
          ],
        ),
      );
    } else {
      simLabelWidget = Text(
        label,
        style: TextStyle(
          fontSize: layout.scale(13.0, 15.0),
          fontWeight: FontWeight.bold,
          color: textColor,
        ),
      );
    }

    return Container(
      padding: EdgeInsets.all(layout.scale(12.0, 16.0)),
      decoration: BoxDecoration(
        color: cardColor,
        borderRadius: BorderRadius.circular(layout.cardRadius),
        border: Border.all(
          color: const Color(0xFF3B82F6).withOpacity(0.50),
          width: 1.5,
        ),
        boxShadow: [
          BoxShadow(
            color: Colors.black.withOpacity(0.02),
            blurRadius: 8,
            offset: const Offset(0, 4),
          ),
        ],
      ),
      child: Row(
        children: [
          // Device/SIM badge
          Container(
            width: layout.scale(38.0, 46.0),
            height: layout.scale(38.0, 46.0),
            decoration: BoxDecoration(
              color: isDark ? const Color(0xFF1E293B) : const Color(0xFFEEF2FF),
              borderRadius: BorderRadius.circular(layout.scale(10.0, 12.0)),
            ),
            child: Icon(
              Icons.phone_iphone_rounded,
              color: const Color(0xFF4F46E5),
              size: layout.scale(18.0, 22.0),
            ),
          ),
          SizedBox(width: layout.scale(8.0, 12.0)),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  'Calling SIM Option',
                  style: TextStyle(
                    fontSize: layout.scale(10.0, 11.0),
                    fontWeight: FontWeight.bold,
                    color: subtextColor,
                    letterSpacing: 0.5,
                  ),
                ),
                const SizedBox(height: 4),
                simLabelWidget,
              ],
            ),
          ),
          SizedBox(width: layout.scale(4.0, 8.0)),
          _loadingSims
              ? SizedBox(
                  width: layout.scale(16.0, 20.0),
                  height: layout.scale(16.0, 20.0),
                  child: const CircularProgressIndicator(strokeWidth: 2, color: Color(0xFF6366F1)),
                )
              : GestureDetector(
                  onTap: _fetchAndSelectSim,
                  child: Container(
                    padding: EdgeInsets.symmetric(
                      horizontal: layout.scale(10.0, 12.0),
                      vertical: layout.scale(6.0, 8.0),
                    ),
                    decoration: BoxDecoration(
                      color: isDark ? const Color(0xFF1E1B4B) : const Color(0xFFEEF2FF),
                      borderRadius: BorderRadius.circular(20),
                      border: Border.all(
                        color: isDark ? const Color(0xFF312E81) : const Color(0xFFC7D2FE),
                        width: 1,
                      ),
                    ),
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Text(
                          'Select SIM',
                          style: TextStyle(
                            color: isDark ? const Color(0xFF818CF8) : const Color(0xFF4F46E5),
                            fontWeight: FontWeight.bold,
                            fontSize: layout.scale(11.0, 12.0),
                          ),
                        ),
                        const SizedBox(width: 4),
                        Icon(
                          Icons.keyboard_arrow_down_rounded,
                          color: isDark ? const Color(0xFF818CF8) : const Color(0xFF4F46E5),
                          size: layout.scale(14.0, 16.0),
                        ),
                      ],
                    ),
                  ),
                ),
        ],
      ),
    );
  }

  Future<void> _checkCallPermissions() async {
    final phoneGranted = await Permission.phone.isGranted;
    final contactsGranted = await Permission.contacts.isGranted;

    const channel = MethodChannel('com.eazzio.eazzio_telecaller/app_control');
    bool hasCallLogPerm = false;
    try {
      hasCallLogPerm = await channel.invokeMethod('checkCallLogPermission') ?? false;
    } catch (e) {
      print('Error checking native call log permission: $e');
    }

    if (mounted) {
      setState(() {
        _permissionDenied = !phoneGranted || !contactsGranted || !hasCallLogPerm;
      });
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused) {
      WorkTimeTracker.instance.onAppPaused();
    } else if (state == AppLifecycleState.resumed) {
      WorkTimeTracker.instance.onAppResumed();
      _restoreSessionAfterResume();
    }
  }

  Future<void> _restoreSessionAfterResume() async {
    await ApiService.refreshAccessTokenIfNeeded();
    if (!mounted || !ApiService.isAuthenticated) return;

    await _checkCallPermissions();
    await _syncCallLogs();
    await WorkTimeTracker.instance.syncNow();
  }

  Future<void> _requestPermissionsWithRationale() async {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final cardColor = isDark ? const Color(0xFF12131A) : Colors.white;
    final textColor = isDark ? Colors.white : const Color(0xFF111827);
    final subtextColor = isDark ? const Color(0xFF9CA3AF) : const Color(0xFF4B5563);

    bool userAccepted = await showDialog<bool>(
      context: context,
      barrierDismissible: false,
      builder: (context) => AlertDialog(
        backgroundColor: cardColor,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
        title: Row(
          children: [
            const Icon(Icons.security, color: Color(0xFF6366F1), size: 28),
            const SizedBox(width: 10),
            Text('Permissions Required', style: TextStyle(color: textColor, fontWeight: FontWeight.bold, fontSize: 18)),
          ],
        ),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              'Eazzio Telecaller requires the following permissions to function as a CRM and automate call outcome tracking:',
              style: TextStyle(color: textColor, fontSize: 14, height: 1.4),
            ),
            const SizedBox(height: 12),
            _buildPermissionItem(Icons.call_end_rounded, 'Call Logs', 'To automatically log call outcomes and talk durations to your leads table (Connected, Non-Connected, Received, Missed).'),
            _buildPermissionItem(Icons.phone_rounded, 'Phone State & Dialer', 'To monitor dial/ring transitions and initiate direct calls via SIM slots.'),
            _buildPermissionItem(Icons.contacts_rounded, 'Contacts', 'To verify that outgoing/incoming calls correspond to assigned CRM leads.'),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: Text('Cancel', style: TextStyle(color: subtextColor)),
          ),
          ElevatedButton(
            style: ElevatedButton.styleFrom(
              backgroundColor: const Color(0xFF6366F1),
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
            ),
            onPressed: () => Navigator.pop(context, true),
            child: const Text('Grant Permissions', style: TextStyle(color: Colors.white, fontWeight: FontWeight.bold)),
          ),
        ],
      ),
    ) ?? false;

    if (userAccepted) {
      Map<Permission, PermissionStatus> statuses = await [
        Permission.phone,
        Permission.contacts,
      ].request();

      const channel = MethodChannel('com.eazzio.eazzio_telecaller/app_control');
      bool hasCallLogPerm = false;
      try {
        hasCallLogPerm = await channel.invokeMethod('checkCallLogPermission') ?? false;
      } catch (e) {
        print('Error checking native call log permission: $e');
      }

      if (!hasCallLogPerm) {
        try {
          await channel.invokeMethod('requestCallLogPermission');
          // Wait briefly for dialog interactions and recheck status
          await Future.delayed(const Duration(milliseconds: 500));
        } catch (e) {
          print('Error requesting native call log permission: $e');
        }
      }

      await _checkCallPermissions();
      if (!_permissionDenied) {
        _syncCallLogs();
      }
    }
  }

  Widget _buildPermissionItem(IconData icon, String title, String desc) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final textColor = isDark ? Colors.white : const Color(0xFF111827);
    final subtextColor = isDark ? const Color(0xFF9CA3AF) : const Color(0xFF4B5563);

    return Padding(
      padding: const EdgeInsets.only(bottom: 12.0),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(icon, color: const Color(0xFF6366F1), size: 20),
          const SizedBox(width: 8),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(title, style: TextStyle(color: textColor, fontWeight: FontWeight.bold, fontSize: 13)),
                const SizedBox(height: 2),
                Text(desc, style: TextStyle(color: subtextColor, fontSize: 12, height: 1.3)),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Future<void> _checkSystemPreferences() async {
    const channel = MethodChannel('com.eazzio.eazzio_telecaller/app_control');
    try {
      final bool isDefault = await channel.invokeMethod('checkDefaultDialerRole') ?? false;
      final bool isIgnoring = await channel.invokeMethod('isIgnoringBatteryOptimizations') ?? false;
      if (mounted) {
        setState(() {
          _isDefaultDialer = isDefault;
          _isIgnoringBattery = isIgnoring;
        });
      }
    } catch (e) {
      print('Error checking system preferences: $e');
    }
  }

  Future<void> _requestDefaultDialer() async {
    const channel = MethodChannel('com.eazzio.eazzio_telecaller/app_control');
    try {
      await channel.invokeMethod('requestDefaultDialerRole');
      await Future.delayed(const Duration(seconds: 1));
      await _checkSystemPreferences();
    } catch (e) {
      print('Error requesting default dialer: $e');
    }
  }

  Future<void> _requestIgnoreBattery() async {
    const channel = MethodChannel('com.eazzio.eazzio_telecaller/app_control');
    try {
      await channel.invokeMethod('requestIgnoreBatteryOptimizations');
      await Future.delayed(const Duration(seconds: 1));
      await _checkSystemPreferences();
    } catch (e) {
      print('Error requesting battery optimization ignore: $e');
    }
  }

  void _showDialerRoleExplanationDialog() {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final cardColor = isDark ? const Color(0xFF12131A) : Colors.white;
    final textColor = isDark ? Colors.white : const Color(0xFF111827);
    final subtextColor = isDark ? const Color(0xFF9CA3AF) : const Color(0xFF4B5563);

    showDialog(
      context: context,
      barrierDismissible: true,
      builder: (context) => AlertDialog(
        backgroundColor: cardColor,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
        title: Row(
          children: [
            const Icon(Icons.phone_callback_rounded, color: Color(0xFF6366F1), size: 28),
            const SizedBox(width: 10),
            Text('Set as Default Dialer', style: TextStyle(color: textColor, fontWeight: FontWeight.bold, fontSize: 18)),
          ],
        ),
        content: Text(
          'On Android 10+, Eazzio requires being set as the default dialer to accurately capture phone call logs and durations for your allotted leads.\n\nWithout this, call logs may be incomplete or missing numbers.',
          style: TextStyle(color: subtextColor, fontSize: 14, height: 1.4),
        ),
        actions: [
          TextButton(
            onPressed: () async {
              Navigator.pop(context);
              final prefs = await SharedPreferences.getInstance();
              await prefs.setBool('declined_dialer_role', true);
              if (!_isIgnoringBattery) {
                _showBatteryOptimizationDialog();
              }
            },
            child: Text('Not Now', style: TextStyle(color: subtextColor)),
          ),
          ElevatedButton(
            style: ElevatedButton.styleFrom(
              backgroundColor: const Color(0xFF6366F1),
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
            ),
            onPressed: () {
              Navigator.pop(context);
              _requestDefaultDialer();
            },
            child: const Text('Set Dialer', style: TextStyle(color: Colors.white, fontWeight: FontWeight.bold)),
          ),
        ],
      ),
    );
  }

  void _showBatteryOptimizationDialog() {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final cardColor = isDark ? const Color(0xFF12131A) : Colors.white;
    final textColor = isDark ? Colors.white : const Color(0xFF111827);
    final subtextColor = isDark ? const Color(0xFF9CA3AF) : const Color(0xFF4B5563);

    showDialog(
      context: context,
      barrierDismissible: true,
      builder: (context) => AlertDialog(
        backgroundColor: cardColor,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
        title: Row(
          children: [
            const Icon(Icons.battery_saver_rounded, color: Color(0xFF6366F1), size: 28),
            const SizedBox(width: 10),
            Text('Disable Battery Limit', style: TextStyle(color: textColor, fontWeight: FontWeight.bold, fontSize: 18)),
          ],
        ),
        content: Text(
          'To ensure real-time call tracking even when the app is running in the background, please exempt Eazzio from battery optimization limits.',
          style: TextStyle(color: subtextColor, fontSize: 14, height: 1.4),
        ),
        actions: [
          TextButton(
            onPressed: () async {
              Navigator.pop(context);
              final prefs = await SharedPreferences.getInstance();
              await prefs.setBool('declined_battery_optimization', true);
            },
            child: Text('Skip', style: TextStyle(color: subtextColor)),
          ),
          ElevatedButton(
            style: ElevatedButton.styleFrom(
              backgroundColor: const Color(0xFF6366F1),
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
            ),
            onPressed: () {
              Navigator.pop(context);
              _requestIgnoreBattery();
            },
            child: const Text('Exempt', style: TextStyle(color: Colors.white, fontWeight: FontWeight.bold)),
          ),
        ],
      ),
    );
  }

  Widget _buildDialerWarningBanner() {
    final layout = ResponsiveLayout(context);
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final cardColor = isDark ? const Color(0xFF2C241A) : const Color(0xFFFFFBEB);
    final textColor = isDark ? const Color(0xFFFBBF24) : const Color(0xFFB45309);
    final subtextColor = isDark ? const Color(0xFFFCD34D) : const Color(0xFFD97706);

    return InkWell(
      onTap: _requestDefaultDialer,
      child: Container(
        padding: EdgeInsets.all(layout.scale(12.0, 16.0)),
        decoration: BoxDecoration(
          color: cardColor,
          borderRadius: BorderRadius.circular(layout.cardRadius),
          border: Border.all(
            color: isDark ? const Color(0xFF78350F) : const Color(0xFFFCD34D),
            width: 1.5,
          ),
        ),
        child: Row(
          children: [
            Icon(Icons.phone_callback_rounded, color: textColor, size: 24),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'Best-Effort Call Tracking Active',
                    style: TextStyle(
                      color: textColor,
                      fontWeight: FontWeight.bold,
                      fontSize: layout.scale(13.0, 14.0),
                    ),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    'Set Eazzio as your Default Dialer to log calls with 100% accuracy on Android 10+.',
                    style: TextStyle(
                      color: subtextColor,
                      fontSize: layout.scale(11.0, 12.0),
                    ),
                  ),
                ],
              ),
            ),
            Icon(Icons.chevron_right_rounded, color: textColor),
          ],
        ),
      ),
    );
  }

  Future<void> _saveAllottedPhoneNumbers(List<dynamic> contacts) async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final List<String> numbers = contacts
          .map((c) => c['phone_number'].toString().replaceAll(RegExp(r'\D'), ''))
          .where((num) => num.isNotEmpty)
          .toList();
      await prefs.setString('allotted_phone_numbers', numbers.join(','));
      print('Saved ${numbers.length} allotted phone numbers to SharedPreferences.');
    } catch (e) {
      print('Error saving allotted numbers to SharedPreferences: $e');
    }
  }

  Widget _buildPermissionWarningBanner() {
    final layout = ResponsiveLayout(context);
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final cardColor = isDark ? const Color(0xFF2C1A1A) : const Color(0xFFFEE2E2);
    final textColor = isDark ? const Color(0xFFFCA5A5) : const Color(0xFF991B1B);
    final subtextColor = isDark ? const Color(0xFFF87171) : const Color(0xFFB91C1C);

    return InkWell(
      onTap: _requestPermissionsWithRationale,
      child: Container(
        padding: EdgeInsets.all(layout.scale(12.0, 16.0)),
        decoration: BoxDecoration(
          color: cardColor,
          borderRadius: BorderRadius.circular(layout.cardRadius),
          border: Border.all(
            color: isDark ? const Color(0xFF7F1D1D) : const Color(0xFFFCA5A5),
            width: 1.5,
          ),
        ),
        child: Row(
          children: [
            Icon(Icons.warning_amber_rounded, color: textColor, size: 24),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'Call Tracking Disabled',
                    style: TextStyle(
                      color: textColor,
                      fontWeight: FontWeight.bold,
                      fontSize: layout.scale(13.0, 14.0),
                    ),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    'Tap to grant Call Log permissions and enable automated tracking.',
                    style: TextStyle(
                      color: subtextColor,
                      fontSize: layout.scale(11.0, 12.0),
                    ),
                  ),
                ],
              ),
            ),
            Icon(Icons.chevron_right_rounded, color: textColor),
          ],
        ),
      ),
    );
  }

  Future<void> _syncCallLogs() async {
    if (_isSyncing || !ApiService.isAuthenticated) return;
    
    // Check if the session is active (working time) and not on break
    if (!_telemetry.isActive || _telemetry.currentState == TelemetryState.onBreak) return;

    final phoneGranted = await Permission.phone.isGranted;
    final contactsGranted = await Permission.contacts.isGranted;
    
    const channel = MethodChannel('com.eazzio.eazzio_telecaller/app_control');
    bool hasCallLogPerm = false;
    try {
      hasCallLogPerm = await channel.invokeMethod('checkCallLogPermission') ?? false;
    } catch (e) {
      print('Error checking native call log permission: $e');
    }

    if (!phoneGranted || !contactsGranted || !hasCallLogPerm) {
      if (mounted) {
        setState(() {
          _permissionDenied = true;
        });
      }
      return;
    } else {
      if (mounted) {
        setState(() {
          _permissionDenied = false;
        });
      }
    }

    _isSyncing = true;
    try {
      final contacts = await ApiService.fetchAllottedContacts();
      await _saveAllottedPhoneNumbers(contacts);
      if (contacts.isEmpty) {
        _isSyncing = false;
        return;
      }

      final List<dynamic>? logs = await channel.invokeMethod('getRecentCallLogs', {'limit': 150});

      final prefs = await SharedPreferences.getInstance();
      final int lastSynced = prefs.getInt('last_synced_call_timestamp') ??
          DateTime.now().subtract(const Duration(days: 1)).millisecondsSinceEpoch;

      // Build batch in-memory â€” no SQLite
      final List<Map<String, dynamic>> activitiesToSync = [];
      int highestTimestamp = lastSynced;

      if (logs != null && logs.isNotEmpty) {
        for (final log in logs) {
          if (log is! Map) continue;
          final int dateMs = log['date'] ?? 0;
          if (dateMs <= lastSynced) continue;

          if (dateMs > highestTimestamp) highestTimestamp = dateMs;

          final String rawNumber = log['number'] ?? '';
          final String logNum = rawNumber.replaceAll(RegExp(r'\D'), '');
          if (logNum.isEmpty) continue;

          final contact = contacts.firstWhere((c) {
            final String cNum = c['phone_number'].toString().replaceAll(RegExp(r'\D'), '');
            return cNum.endsWith(logNum) || logNum.endsWith(cNum);
          }, orElse: () => null);

          final int type = log['type'] ?? 0;
          final bool isIncoming = type == 1 || type == 3 || type == 5;
          if (contact != null || isIncoming) {
            int duration = log['duration'] ?? 0;
            final DateTime calledAt = DateTime.fromMillisecondsSinceEpoch(dateMs);

            String callStatus = 'missed';
            if (type == 2) {
              callStatus = duration > 0 ? 'connected' : 'non_connected';
            } else if (type == 1) {
              callStatus = duration > 0 ? 'received' : 'missed';
            } else if (type == 3 || type == 5) {
              callStatus = 'missed';
            } else {
              continue;
            }

            if (duration == 0) {
              final lastEnd = prefs.getInt('last_call_end_time') ?? 0;
              final lastRing = prefs.getInt('last_call_ringing_duration') ?? 0;
              if ((dateMs - lastEnd).abs() < 30000) {
                duration = lastRing;
              } else {
                duration = 15;
              }
            }

            activitiesToSync.add({
              'phoneNumber': rawNumber,
              'callType': callStatus,
              'durationSeconds': duration,
              'timestamp': calledAt.toUtc().toIso8601String(),
            });
          }
        }
      }

      // Only POST if there's something new; advance timestamp only on success
      if (activitiesToSync.isNotEmpty) {
        final success = await ApiService.syncCallActivities(activitiesToSync);
        if (success) {
          // Take max to avoid racing with native service writing the same key
          final int stored = prefs.getInt('last_synced_call_timestamp') ?? 0;
          await prefs.setInt('last_synced_call_timestamp', highestTimestamp > stored ? highestTimestamp : stored);
        }
      }

      await _telemetry.initializeSessionFromServer();
      if (mounted) setState(() {});

    } catch (e) {
      print('[Sync] Error syncing call logs: $e');
    } finally {
      _isSyncing = false;
    }
  }


  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    // Refresh stats UI every second to update active timer states
    _uiRefreshTimer = Timer.periodic(const Duration(seconds: 1), (timer) {
      if (mounted) {
        setState(() {});
        _checkShiftCompletion();
      }
    });
    // Start telemetry session automatically on entry if not already active
    if (!_telemetry.isActive) {
      _telemetry.startSession();
    } else {
      _telemetry.initializeSessionFromServer();
    }

    _callService.startListening();
    _phoneStateSub = _callService.callStateStream.listen((status) {
      if (status == PhoneStateStatus.CALL_STARTED) {
        _callStartTimestamp = DateTime.now();
      } else if (status == PhoneStateStatus.CALL_ENDED || status == PhoneStateStatus.NOTHING) {
        if (_callStartTimestamp != null) {
          final ringDuration = DateTime.now().difference(_callStartTimestamp!).inSeconds;
          SharedPreferences.getInstance().then((prefs) {
            prefs.setInt('last_call_ringing_duration', ringDuration);
            prefs.setInt('last_call_end_time', DateTime.now().millisecondsSinceEpoch);
          });
          _callStartTimestamp = null;
        }
        Future.delayed(const Duration(seconds: 2), () {
          if (mounted) {
            _syncCallLogs();
            WorkTimeTracker.instance.syncNow();
          }
        });
      }
    });

    _checkCallPermissions().then((_) {
      if (_permissionDenied) {
        _requestPermissionsWithRationale();
      } else {
        _syncCallLogs();
      }

      // Check system configurations
      _checkSystemPreferences().then((_) async {
        final prefs = await SharedPreferences.getInstance();
        final declinedDialer = prefs.getBool('declined_dialer_role') ?? false;
        final declinedBattery = prefs.getBool('declined_battery_optimization') ?? false;

        if (!_isDefaultDialer && !declinedDialer && mounted) {
          _showDialerRoleExplanationDialog();
        } else if (!_isIgnoringBattery && !declinedBattery && mounted) {
          _showBatteryOptimizationDialog();
        }
      });
    });

    WorkTimeTracker.instance.initFromServer().then((_) {
      WorkTimeTracker.instance.onAppResumed();
      WorkTimeTracker.instance.syncNow();
    });

    _syncTimer = Timer.periodic(const Duration(seconds: 15), (timer) {
      if (mounted) {
        _syncCallLogs();
      }
    });
    // Load profile and lead manager data
    _loadProfileData();
    _loadLeadManagerData();
    _loadHoldingPeriod();
  }

  void _checkShiftCompletion() {
    final workLimitSeconds = _telemetry.workTimeLimitHours * 3600;
    if (_telemetry.workingTime >= workLimitSeconds && !_telemetry.shiftCompleteShown) {
      _telemetry.shiftCompleteShown = true;
      _showShiftCompleteDialog();
    }
  }

  Future<void> _loadHoldingPeriod() async {
    final prefs = await SharedPreferences.getInstance();
    setState(() {
      _leadHoldingPeriod = prefs.getInt('lead_holding_period') ?? 7;
    });
  }

  void _showLeadHoldingPeriodDialog() {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final cardColor = isDark ? const Color(0xFF12131A) : Colors.white;
    final textColor = isDark ? Colors.white : const Color(0xFF111827);
    final subtextColor = isDark ? const Color(0xFF94A3B8) : const Color(0xFF64748B);
    final controller = TextEditingController(text: _leadHoldingPeriod.toString());

    showDialog(
      context: context,
      builder: (context) => AlertDialog(
        backgroundColor: cardColor,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
        title: Text('Lead Holding Period', style: TextStyle(color: textColor, fontWeight: FontWeight.bold, fontSize: 18)),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text('Set the number of days a lead can be held before automatic reallocation.', style: TextStyle(color: subtextColor, fontSize: 13, height: 1.4)),
            const SizedBox(height: 16),
            TextFormField(
              controller: controller,
              style: TextStyle(color: textColor),
              keyboardType: TextInputType.number,
              decoration: InputDecoration(
                labelText: 'Period (Days)',
                labelStyle: TextStyle(color: subtextColor, fontSize: 12),
                enabledBorder: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(8),
                  borderSide: BorderSide(color: isDark ? const Color(0xFF222435) : const Color(0xFFE5E7EB)),
                ),
                focusedBorder: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(8),
                  borderSide: const BorderSide(color: Color(0xFF6366F1)),
                ),
              ),
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context),
            child: Text('Cancel', style: TextStyle(color: subtextColor)),
          ),
          ElevatedButton(
            style: ElevatedButton.styleFrom(
              backgroundColor: const Color(0xFF6366F1),
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
            ),
            onPressed: () async {
              final val = int.tryParse(controller.text) ?? 7;
              final prefs = await SharedPreferences.getInstance();
              await prefs.setInt('lead_holding_period', val);
              setState(() {
                _leadHoldingPeriod = val;
              });
              if (mounted) Navigator.pop(context);
            },
            child: const Text('Save', style: TextStyle(color: Colors.white, fontWeight: FontWeight.bold)),
          ),
        ],
      ),
    );
  }

  void _showShiftCompleteDialog() {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final cardColor = isDark ? const Color(0xFF12131A) : Colors.white;
    final textColor = isDark ? Colors.white : const Color(0xFF111827);
    final subtextColor = isDark ? const Color(0xFF9CA3AF) : const Color(0xFF4B5563);

    showDialog(
      context: context,
      barrierDismissible: false,
      builder: (context) => AlertDialog(
        backgroundColor: cardColor,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
        title: Row(
          children: [
            const Icon(Icons.check_circle, color: Color(0xFF10B981), size: 28),
            const SizedBox(width: 10),
            Text(
              'Shift Completed!',
              style: TextStyle(color: textColor, fontWeight: FontWeight.bold),
            ),
          ],
        ),
        content: Text(
          'Your 8-hour login hours are complete for today. Excellent work! Please log out to end your day.',
          style: TextStyle(color: subtextColor, fontSize: 14, height: 1.4),
        ),
        actions: [
          ElevatedButton(
            style: ElevatedButton.styleFrom(
              backgroundColor: const Color(0xFF6366F1),
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
            ),
            onPressed: () async {
              Navigator.pop(context);
              await ApiService.logout();
              if (mounted) {
                Navigator.pushReplacement(
                  context,
                  MaterialPageRoute(builder: (context) => const LoginScreen()),
                );
              }
            },
            child: const Text(
              'End Shift & Logout',
              style: TextStyle(color: Colors.white, fontWeight: FontWeight.bold),
            ),
          ),
        ],
      ),
    );
  }

  @override
  void dispose() {
    _uiRefreshTimer?.cancel();
    _syncTimer?.cancel();
    _phoneStateSub?.cancel();
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  String _formatDuration(int totalSeconds) {
    final int h = totalSeconds ~/ 3600;
    final int m = (totalSeconds % 3600) ~/ 60;
    
    return '${h}h ${m}m';
  }





  void _handleSessionToggle() {
    if (!_telemetry.isActive) {
      _telemetry.startSession();
      Navigator.push(
        context,
        MaterialPageRoute(builder: (context) => const CallingScreen()),
      );
    } else {
      Navigator.push(
        context,
        MaterialPageRoute(builder: (context) => const CallingScreen()),
      );
    }
  }

  Future<void> _handleLogout() async {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final textColor = isDark ? Colors.white : const Color(0xFF111827);
    final subtextColor = isDark ? const Color(0xFF9CA3AF) : const Color(0xFF4B5563);

    showDialog(
      context: context,
      builder: (context) => AlertDialog(
        backgroundColor: isDark ? const Color(0xFF12131A) : Colors.white,
        title: Text('End Work Day?', style: TextStyle(color: textColor)),
        content: Text(
          'This will stop tracking your timers and sign you out of your account.',
          style: TextStyle(color: subtextColor),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context),
            child: Text('Cancel', style: TextStyle(color: subtextColor)),
          ),
          TextButton(
            onPressed: () async {
              Navigator.pop(context);
              await ApiService.logout();
              if (mounted) {
                Navigator.pushReplacement(
                  context,
                  MaterialPageRoute(builder: (context) => const LoginScreen()),
                );
              }
            },
            child: const Text('End & Logout', style: TextStyle(color: Color(0xFFEF4444))),
          ),
        ],
      ),
    );
  }
  void _showCallReportDialog() async {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final cardColor = isDark ? const Color(0xFF12131A) : Colors.white;
    final bgColor = isDark ? const Color(0xFF0A0B10) : const Color(0xFFF5F6FC);
    final textColor = isDark ? Colors.white : const Color(0xFF111827);
    final subtextColor = isDark ? const Color(0xFF9CA3AF) : const Color(0xFF4B5563);
    final mutedColor = isDark ? const Color(0xFF6B7280) : const Color(0xFF9CA3AF);

    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: bgColor,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
      ),
      builder: (context) {
        return DraggableScrollableSheet(
          expand: false,
          initialChildSize: 0.85,
          minChildSize: 0.5,
          maxChildSize: 0.95,
          builder: (_, sc) {
            return Column(
              children: [
                Container(
                  padding: const EdgeInsets.fromLTRB(20, 16, 20, 12),
                  child: Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Text(
                        'Call Report',
                        style: TextStyle(
                          color: textColor,
                          fontSize: 18,
                          fontWeight: FontWeight.bold,
                        ),
                      ),
                      IconButton(
                        onPressed: () => Navigator.pop(context),
                        icon: Icon(Icons.close_rounded, color: mutedColor),
                      ),
                    ],
                  ),
                ),
                Divider(height: 1, color: isDark ? const Color(0xFF222435) : const Color(0xFFE5E7EB)),
                Expanded(
                  child: FutureBuilder<List<dynamic>>(
                    future: ApiService.fetchCallLogs(),
                    builder: (context, snapshot) {
                      if (snapshot.connectionState == ConnectionState.waiting) {
                        return const Center(child: CircularProgressIndicator(color: Color(0xFF6366F1)));
                      }
                      final logs = snapshot.data ?? [];
                      if (logs.isEmpty) {
                        return Center(
                          child: Text('No call logs found.', style: TextStyle(color: subtextColor)),
                        );
                      }
                      return ListView.separated(
                        controller: sc,
                        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
                        itemCount: logs.length,
                        separatorBuilder: (_, __) => const SizedBox(height: 8),
                        itemBuilder: (context, i) {
                          final log = logs[i];
                          final callStatus = log['call_status'] ?? 'unknown';
                          final Color statusColor = callStatus == 'connected'
                              ? const Color(0xFF10B981)
                              : callStatus == 'received'
                                  ? const Color(0xFF38BDF8)
                                  : callStatus == 'missed'
                                      ? const Color(0xFFF87171)
                                      : const Color(0xFFFB923C);

                          final rawDate = log['called_at'] ?? log['created_at'] ?? '';
                          String dateLabel = '';
                          try {
                            dateLabel = DateTime.parse(rawDate).toLocal().toString().split(' ')[0];
                          } catch (_) {}

                          final int dur = log['duration'] ?? 0;
                          final int m = dur ~/ 60, s = dur % 60;
                          final durStr = m > 0 ? '${m}m ${s}s' : '${s}s';

                          final contactName = log['contact_name'] ?? 'Unknown Lead';
                          final contactPhone = log['contact_phone'] ?? log['phone_number'] ?? '-';
                          final campaignName = log['campaign_name'] ?? 'Direct Call';

                          final List<String> feedbackItems = [];
                          if (log['response_1'] != null && log['response_1'].toString().trim().isNotEmpty) {
                            feedbackItems.add('Response 1: ${log['response_1']}');
                          }
                          if (log['response_2'] != null && log['response_2'].toString().trim().isNotEmpty) {
                            feedbackItems.add('Response 2: ${log['response_2']}');
                          }
                          if (log['response_3'] != null && log['response_3'].toString().trim().isNotEmpty) {
                            feedbackItems.add('Response 3: ${log['response_3']}');
                          }
                          if (log['feedback'] != null && log['feedback'].toString().trim().isNotEmpty) {
                            if (!feedbackItems.any((item) => item.contains(log['feedback']))) {
                              feedbackItems.add('Feedback: ${log['feedback']}');
                            }
                          }

                          return Container(
                            padding: const EdgeInsets.all(12),
                            decoration: BoxDecoration(
                              color: cardColor,
                              borderRadius: BorderRadius.circular(12),
                              border: Border.all(color: statusColor.withOpacity(0.3)),
                            ),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Row(
                                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                                  children: [
                                    Expanded(
                                      child: Text(
                                        contactName,
                                        style: TextStyle(color: textColor, fontWeight: FontWeight.bold, fontSize: 14),
                                        overflow: TextOverflow.ellipsis,
                                      ),
                                    ),
                                    const SizedBox(width: 8),
                                    Container(
                                      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                                      decoration: BoxDecoration(
                                        color: statusColor.withOpacity(0.1),
                                        borderRadius: BorderRadius.circular(10),
                                      ),
                                      child: Text(
                                        callStatus.toUpperCase(),
                                        style: TextStyle(color: statusColor, fontSize: 10, fontWeight: FontWeight.bold),
                                      ),
                                    ),
                                  ],
                                ),
                                const SizedBox(height: 4),
                                Row(
                                  children: [
                                    Icon(Icons.phone, size: 12, color: subtextColor),
                                    const SizedBox(width: 4),
                                    Text(
                                      contactPhone,
                                      style: TextStyle(color: subtextColor, fontSize: 12, fontWeight: FontWeight.w500),
                                    ),
                                    const SizedBox(width: 12),
                                    Icon(Icons.campaign, size: 12, color: subtextColor),
                                    const SizedBox(width: 4),
                                    Expanded(
                                      child: Text(
                                        campaignName,
                                        style: TextStyle(color: subtextColor, fontSize: 12),
                                        overflow: TextOverflow.ellipsis,
                                      ),
                                    ),
                                  ],
                                ),
                                const SizedBox(height: 6),
                                Row(
                                  children: [
                                    Icon(Icons.calendar_today_rounded, size: 11, color: mutedColor),
                                    const SizedBox(width: 4),
                                    Text(dateLabel, style: TextStyle(color: mutedColor, fontSize: 11)),
                                    const SizedBox(width: 12),
                                    Icon(Icons.timer_rounded, size: 11, color: mutedColor),
                                    const SizedBox(width: 4),
                                    Text(durStr, style: TextStyle(color: mutedColor, fontSize: 11)),
                                    if (log['try_number'] != null) ...[
                                      const SizedBox(width: 12),
                                      Icon(Icons.repeat_rounded, size: 11, color: mutedColor),
                                      const SizedBox(width: 4),
                                      Text('Try ${log['try_number']}', style: TextStyle(color: mutedColor, fontSize: 11)),
                                    ],
                                  ],
                                ),
                                if (feedbackItems.isNotEmpty) ...[
                                  const SizedBox(height: 8),
                                  Container(
                                    padding: const EdgeInsets.all(8),
                                    width: double.infinity,
                                    decoration: BoxDecoration(
                                      color: isDark ? const Color(0xFF1E202C) : const Color(0xFFF9FAFB),
                                      borderRadius: BorderRadius.circular(8),
                                    ),
                                    child: Column(
                                      crossAxisAlignment: CrossAxisAlignment.start,
                                      children: feedbackItems.map((item) => Padding(
                                        padding: const EdgeInsets.only(bottom: 2.0),
                                        child: Text(
                                          item,
                                          style: TextStyle(color: textColor.withOpacity(0.9), fontSize: 11),
                                        ),
                                      )).toList(),
                                    ),
                                  ),
                                ],
                              ],
                            ),
                          );
                        },
                      );
                    },
                  ),
                ),
              ],
            );
          },
        );
      },
    );
  }

  void _showAddLeadDialog() async {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final cardColor = isDark ? const Color(0xFF12131A) : Colors.white;
    final textColor = isDark ? Colors.white : const Color(0xFF111827);
    final subtextColor = isDark ? const Color(0xFF9CA3AF) : const Color(0xFF4B5563);
    final borderColor = isDark ? const Color(0xFF2D2F45) : const Color(0xFFE5E7EB);

    // Load existing campaigns
    showDialog(
      context: context,
      barrierDismissible: false,
      builder: (_) => const Center(child: CircularProgressIndicator(color: Color(0xFF6366F1))),
    );

    List<dynamic> campaigns = [];
    try {
      campaigns = await ApiService.fetchCampaigns();
    } catch (e) {
      print('Error fetching campaigns: $e');
    }
    if (mounted) Navigator.pop(context);

    // â”€â”€â”€ STEP 1: Create or Select Campaign â”€â”€â”€
    int? selectedCampaignId;
    final campNameController = TextEditingController();
    final campDescController = TextEditingController();
    bool createNew = campaigns.isEmpty;

    if (mounted) {
      await showDialog(
        context: context,
        barrierDismissible: false,
        builder: (ctx) => StatefulBuilder(
          builder: (ctx, setS) => AlertDialog(
            backgroundColor: cardColor,
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18)),
            title: Row(
              children: [
                const Icon(Icons.campaign_rounded, color: Color(0xFF6366F1), size: 22),
                const SizedBox(width: 8),
                Text(createNew ? 'My Campaign' : 'Company Admin', style: TextStyle(color: textColor, fontWeight: FontWeight.bold, fontSize: 17)),
              ],
            ),
            content: SingleChildScrollView(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  // Toggle
                  Row(
                    children: [
                      Expanded(
                        child: GestureDetector(
                          onTap: () => setS(() => createNew = false),
                          child: Container(
                            padding: const EdgeInsets.symmetric(vertical: 10),
                            decoration: BoxDecoration(
                              color: !createNew ? const Color(0xFF6366F1) : Colors.transparent,
                              borderRadius: const BorderRadius.horizontal(left: Radius.circular(10)),
                              border: Border.all(color: const Color(0xFF6366F1)),
                            ),
                            alignment: Alignment.center,
                            child: Text('Use Existing', style: TextStyle(color: !createNew ? Colors.white : const Color(0xFF6366F1), fontWeight: FontWeight.w600, fontSize: 13)),
                          ),
                        ),
                      ),
                      Expanded(
                        child: GestureDetector(
                          onTap: () => setS(() => createNew = true),
                          child: Container(
                            padding: const EdgeInsets.symmetric(vertical: 10),
                            decoration: BoxDecoration(
                              color: createNew ? const Color(0xFF6366F1) : Colors.transparent,
                              borderRadius: const BorderRadius.horizontal(right: Radius.circular(10)),
                              border: Border.all(color: const Color(0xFF6366F1)),
                            ),
                            alignment: Alignment.center,
                            child: Text('Create New', style: TextStyle(color: createNew ? Colors.white : const Color(0xFF6366F1), fontWeight: FontWeight.w600, fontSize: 13)),
                          ),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 16),
                  if (!createNew && campaigns.isNotEmpty) ...[
                    Text('Select Campaign', style: TextStyle(color: subtextColor, fontSize: 12, fontWeight: FontWeight.w600)),
                    const SizedBox(height: 8),
                    ...campaigns.map<Widget>((c) {
                      final bool sel = selectedCampaignId == c['id'];
                      return GestureDetector(
                        onTap: () => setS(() => selectedCampaignId = c['id']),
                        child: Container(
                          margin: const EdgeInsets.only(bottom: 8),
                          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
                          decoration: BoxDecoration(
                            color: sel ? const Color(0xFF6366F1).withOpacity(0.12) : cardColor,
                            borderRadius: BorderRadius.circular(10),
                            border: Border.all(color: sel ? const Color(0xFF6366F1) : borderColor),
                          ),
                          child: Row(
                            children: [
                              Icon(Icons.radio_button_checked_rounded, size: 16, color: sel ? const Color(0xFF6366F1) : subtextColor),
                              const SizedBox(width: 10),
                              Expanded(child: Text(c['name'] ?? 'Campaign', style: TextStyle(color: textColor, fontWeight: sel ? FontWeight.bold : FontWeight.normal))),
                            ],
                          ),
                        ),
                      );
                    }).toList(),
                  ] else ...[
                    TextField(
                      controller: campNameController,
                      style: TextStyle(color: textColor),
                      decoration: InputDecoration(
                        labelText: 'Campaign Name *',
                        labelStyle: TextStyle(color: subtextColor, fontSize: 13),
                        enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(10), borderSide: BorderSide(color: borderColor)),
                        focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(10), borderSide: const BorderSide(color: Color(0xFF6366F1))),
                      ),
                    ),
                    const SizedBox(height: 10),
                    TextField(
                      controller: campDescController,
                      style: TextStyle(color: textColor),
                      decoration: InputDecoration(
                        labelText: 'Description (optional)',
                        labelStyle: TextStyle(color: subtextColor, fontSize: 13),
                        enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(10), borderSide: BorderSide(color: borderColor)),
                        focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(10), borderSide: const BorderSide(color: Color(0xFF6366F1))),
                      ),
                    ),
                  ],
                ],
              ),
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(ctx),
                child: Text('Cancel', style: TextStyle(color: subtextColor)),
              ),
              ElevatedButton(
                style: ElevatedButton.styleFrom(
                  backgroundColor: const Color(0xFF6366F1),
                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
                ),
                onPressed: () async {
                  if (createNew) {
                    final name = campNameController.text.trim();
                    if (name.isEmpty) {
                      ScaffoldMessenger.of(ctx).showSnackBar(const SnackBar(content: Text('Campaign name is required')));
                      return;
                    }
                    showDialog(context: ctx, barrierDismissible: false, builder: (_) => const Center(child: CircularProgressIndicator(color: Color(0xFF6366F1))));
                    final result = await ApiService.createCampaign(name, campDescController.text.trim());
                    if (mounted) Navigator.pop(ctx); // pop spinner
                    if (result['success'] == true) {
                      selectedCampaignId = result['campaign']['id'];
                      Navigator.pop(ctx);
                    } else {
                      ScaffoldMessenger.of(ctx).showSnackBar(SnackBar(content: Text(result['error'] ?? 'Failed to create campaign')));
                    }
                  } else {
                    if (selectedCampaignId == null) {
                      ScaffoldMessenger.of(ctx).showSnackBar(const SnackBar(content: Text('Please select a campaign')));
                      return;
                    }
                    Navigator.pop(ctx);
                  }
                },
                child: Text(createNew ? 'Create & Continue' : 'Continue', style: const TextStyle(color: Colors.white, fontWeight: FontWeight.bold)),
              ),
            ],
          ),
        ),
      );
    }

    if (selectedCampaignId == null || !mounted) return;

    // â”€â”€â”€ STEP 2: Add Lead â”€â”€â”€
    final nameController = TextEditingController();
    final phoneController = TextEditingController();
    final formKey = GlobalKey<FormState>();

    showDialog(
      context: context,
      barrierDismissible: false,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setDialogState) => AlertDialog(
          backgroundColor: cardColor,
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18)),
          title: Row(
            children: [
              const Icon(Icons.person_add_alt_1_rounded, color: Color(0xFF10B981), size: 22),
              const SizedBox(width: 8),
              Text('Add Lead', style: TextStyle(color: textColor, fontWeight: FontWeight.bold, fontSize: 17)),
            ],
          ),
          content: Form(
            key: formKey,
            child: SingleChildScrollView(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  TextFormField(
                    controller: nameController,
                    style: TextStyle(color: textColor),
                    decoration: InputDecoration(
                      labelText: 'Lead Name',
                      labelStyle: TextStyle(color: subtextColor, fontSize: 13),
                      enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(10), borderSide: BorderSide(color: borderColor)),
                      focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(10), borderSide: const BorderSide(color: Color(0xFF10B981))),
                    ),
                    validator: (v) => (v == null || v.trim().isEmpty) ? 'Name is required' : null,
                  ),
                  const SizedBox(height: 12),
                  TextFormField(
                    controller: phoneController,
                    style: TextStyle(color: textColor),
                    keyboardType: TextInputType.phone,
                    decoration: InputDecoration(
                      labelText: 'Phone Number',
                      labelStyle: TextStyle(color: subtextColor, fontSize: 13),
                      enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(10), borderSide: BorderSide(color: borderColor)),
                      focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(10), borderSide: const BorderSide(color: Color(0xFF10B981))),
                    ),
                    validator: (v) {
                      if (v == null || v.trim().isEmpty) return 'Phone is required';
                      if (v.replaceAll(RegExp(r'\D'), '').length < 8) return 'Enter valid phone number';
                      return null;
                    },
                  ),
                ],
              ),
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(ctx),
              child: Text('Cancel', style: TextStyle(color: subtextColor)),
            ),
            ElevatedButton(
              style: ElevatedButton.styleFrom(
                backgroundColor: const Color(0xFF10B981),
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
              ),
              onPressed: () async {
                if (!formKey.currentState!.validate()) return;
                showDialog(context: ctx, barrierDismissible: false, builder: (_) => const Center(child: CircularProgressIndicator(color: Color(0xFF10B981))));
                final res = await ApiService.addLead(
                  campaignId: selectedCampaignId!,
                  name: nameController.text.trim(),
                  phoneNumber: phoneController.text.trim(),
                );
                if (mounted) Navigator.pop(ctx); // pop spinner
                if (res['success'] == true) {
                  if (mounted) {
                    Navigator.pop(ctx);
                    _loadLeadManagerData();
                    ScaffoldMessenger.of(context).showSnackBar(
                      const SnackBar(content: Text('âœ… Lead added to your campaign!'), backgroundColor: Color(0xFF10B981)),
                    );
                  }
                } else {
                  if (mounted) {
                    showDialog(
                      context: ctx,
                      builder: (_) => AlertDialog(
                        backgroundColor: cardColor,
                        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
                        title: Row(
                          children: [
                            const Icon(Icons.warning_amber_rounded, color: Colors.orange, size: 24),
                            const SizedBox(width: 8),
                            Text('Conflict Detected', style: TextStyle(color: textColor, fontWeight: FontWeight.bold, fontSize: 16)),
                          ],
                        ),
                        content: Text(res['error'] ?? 'Lead could not be added.', style: TextStyle(color: textColor, fontSize: 14)),
                        actions: [
                          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('OK', style: TextStyle(color: Color(0xFF6366F1), fontWeight: FontWeight.bold))),
                        ],
                      ),
                    );
                  }
                }
              },
              child: const Text('Add Lead', style: TextStyle(color: Colors.white, fontWeight: FontWeight.bold)),
            ),
          ],
        ),
      ),
    );
  }


  Future<void> _loadProfileData() async {
    setState(() {
      _loadingProfile = true;
    });
    try {
      final user = await ApiService.fetchMe();
      if (user != null) {
        setState(() {
          _profileUser = user;
          _profileNameController.text = user['name'] ?? '';
        });
      }
    } catch (e) {
      print('Error loading profile: $e');
    } finally {
      setState(() {
        _loadingProfile = false;
      });
    }
  }

  Future<void> _pickProfileImage() async {
    try {
      final picker = ImagePicker();
      final pickedFile = await picker.pickImage(
        source: ImageSource.gallery,
        maxWidth: 500,
        maxHeight: 500,
        imageQuality: 80,
      );
      if (pickedFile != null) {
        setState(() {
          _profileImagePath = pickedFile.path;
        });
      }
    } catch (e) {
      print('Error picking image: $e');
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Failed to pick image: $e')),
      );
    }
  }

  Future<void> _updateProfile() async {
    if (_profileNameController.text.trim().isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Name cannot be empty')),
      );
      return;
    }

    setState(() {
      _loadingProfile = true;
    });

    try {
      final result = await ApiService.updateProfile(
        name: _profileNameController.text.trim(),
        imagePath: _profileImagePath.isNotEmpty ? _profileImagePath : null,
      );

      if (result['success']) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(result['message'] ?? 'Profile updated successfully')),
        );
        setState(() {
          _profileImagePath = ''; // Clear temporary path
        });
        await _loadProfileData(); // Reload updated profile
      } else {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(result['error'] ?? 'Failed to update profile')),
        );
      }
    } catch (e) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Error: $e')),
      );
    } finally {
      setState(() {
        _loadingProfile = false;
      });
    }
  }

  Future<void> _loadLeadManagerData() async {
    if (!mounted) return;
    setState(() {
      _loadingContacts = true;
      _loadingTransfers = true;
    });

    try {
      final contacts = await ApiService.fetchAllottedContacts();
      await _saveAllottedPhoneNumbers(contacts);
      final transfers = await ApiService.fetchTransferRequests();
      final colleagues = await ApiService.fetchColleagues();

      if (mounted) {
        setState(() {
          _allottedContacts = contacts;
          _transferRequests = transfers;
          _colleagues = colleagues;
        });
      }
    } catch (e) {
      print('Error loading Lead Manager data: $e');
    } finally {
      if (mounted) {
        setState(() {
          _loadingContacts = false;
          _loadingTransfers = false;
        });
      }
    }
  }

  Future<void> _submitTransferRequest(int contactId) async {
    if (_selectedColleagueId == null) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Please select a colleague')),
      );
      return;
    }

    try {
      final result = await ApiService.requestLeadTransfer(
        contactId: contactId,
        toUserId: _selectedColleagueId!,
        reason: _transferReasonController.text.trim(),
      );

      if (result['success']) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(result['message'])),
        );
        _transferReasonController.clear();
        _selectedColleagueId = null;
        Navigator.pop(context);
        await _loadLeadManagerData(); // Reload lists
      } else {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(result['error'])),
        );
      }
    } catch (e) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Error: $e')),
      );
    }
  }

  Future<void> _respondToTransfer(int transferId, String status) async {
    setState(() {
      _loadingTransfers = true;
    });

    try {
      final result = await ApiService.respondToTransferRequest(
        transferId: transferId,
        status: status,
      );

      if (result['success']) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(result['message'])),
        );
        await _loadLeadManagerData();
      } else {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(result['error'])),
        );
      }
    } catch (e) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Error: $e')),
      );
    } finally {
      setState(() {
        _loadingTransfers = false;
      });
    }
  }

  void _showTransferDialog(dynamic contact) {
    _transferReasonController.clear();
    _selectedColleagueId = null;
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final textColor = isDark ? Colors.white : const Color(0xFF111827);
    final cardColor = isDark ? const Color(0xFF12131A) : Colors.white;
    final subtextColor = isDark ? const Color(0xFF9CA3AF) : const Color(0xFF4B5563);

    showDialog(
      context: context,
      builder: (context) => StatefulBuilder(
        builder: (context, setDialogState) => AlertDialog(
          backgroundColor: cardColor,
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
          title: Text(
            'Transfer Lead: ${contact['name']}',
            style: TextStyle(color: textColor, fontWeight: FontWeight.bold, fontSize: 18),
          ),
          content: Container(
            width: double.maxFinite,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  'Select Target Colleague',
                  style: TextStyle(color: textColor, fontWeight: FontWeight.w600, fontSize: 13),
                ),
                const SizedBox(height: 8),
                _colleagues.isEmpty
                    ? Text(
                        'No other colleagues available in this company.',
                        style: TextStyle(color: subtextColor, fontSize: 13),
                      )
                    : Container(
                        padding: const EdgeInsets.symmetric(horizontal: 12),
                        decoration: BoxDecoration(
                          color: isDark ? const Color(0xFF1E293B) : const Color(0xFFF9FAFB),
                          borderRadius: BorderRadius.circular(8),
                          border: Border.all(color: isDark ? const Color(0xFF222435) : const Color(0xFFE5E7EB)),
                        ),
                        child: DropdownButtonHideUnderline(
                          child: DropdownButton<int>(
                            value: _selectedColleagueId,
                            dropdownColor: cardColor,
                            hint: Text('Choose a telecaller', style: TextStyle(color: subtextColor, fontSize: 14)),
                            isExpanded: true,
                            items: _colleagues.map<DropdownMenuItem<int>>((colleague) {
                              return DropdownMenuItem<int>(
                                value: colleague['id'],
                                child: Text(
                                  '${colleague['name']} (${colleague['email']})',
                                  style: TextStyle(color: textColor, fontSize: 14),
                                ),
                              );
                            }).toList(),
                            onChanged: (val) {
                              setDialogState(() {
                                _selectedColleagueId = val;
                              });
                            },
                          ),
                        ),
                      ),
                const SizedBox(height: 16),
                Text(
                  'Reason for Transfer',
                  style: TextStyle(color: textColor, fontWeight: FontWeight.w600, fontSize: 13),
                ),
                const SizedBox(height: 8),
                TextFormField(
                  controller: _transferReasonController,
                  maxLines: 2,
                  style: TextStyle(color: textColor),
                  decoration: InputDecoration(
                    hintText: 'Enter reason...',
                    hintStyle: TextStyle(color: subtextColor, fontSize: 13),
                    filled: true,
                    fillColor: isDark ? const Color(0xFF1E293B).withOpacity(0.3) : const Color(0xFFF9FAFB),
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(8),
                      borderSide: BorderSide(color: isDark ? const Color(0xFF222435) : const Color(0xFFE5E7EB)),
                    ),
                  ),
                ),
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(context),
              child: Text('Cancel', style: TextStyle(color: subtextColor)),
            ),
            ElevatedButton(
              onPressed: _selectedColleagueId == null
                  ? null
                  : () => _submitTransferRequest(contact['id']),
              style: ElevatedButton.styleFrom(
                backgroundColor: const Color(0xFF6366F1),
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
              ),
              child: const Text('Submit Request', style: TextStyle(color: Colors.white, fontWeight: FontWeight.bold)),
            ),
          ],
        ),
      ),
    );
  }

  void _showChangePasswordDialog() {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final currentPasswordController = TextEditingController();
    final newPasswordController = TextEditingController();
    final confirmPasswordController = TextEditingController();
    final formKey = GlobalKey<FormState>();
    bool obscureCurrent = true;
    bool obscureNew = true;
    bool obscureConfirm = true;
    bool loading = false;

    showDialog(
      context: context,
      builder: (context) => StatefulBuilder(
        builder: (context, setDialogState) => AlertDialog(
          backgroundColor: isDark ? const Color(0xFF12131A) : Colors.white,
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
          title: Text(
            'Change Password',
            style: TextStyle(
              color: isDark ? Colors.white : Colors.black,
              fontWeight: FontWeight.bold,
            ),
          ),
          content: SingleChildScrollView(
            child: Form(
              key: formKey,
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  TextFormField(
                    controller: currentPasswordController,
                    obscureText: obscureCurrent,
                    style: TextStyle(color: isDark ? Colors.white : Colors.black),
                    decoration: InputDecoration(
                      labelText: 'Current Password',
                      labelStyle: TextStyle(color: isDark ? Colors.grey[400] : Colors.grey[600]),
                      suffixIcon: IconButton(
                        icon: Icon(
                          obscureCurrent ? Icons.visibility_off : Icons.visibility,
                          color: const Color(0xFF6366F1),
                        ),
                        onPressed: () => setDialogState(() => obscureCurrent = !obscureCurrent),
                      ),
                      enabledBorder: UnderlineInputBorder(
                        borderSide: BorderSide(color: isDark ? Colors.grey[800]! : Colors.grey[300]!),
                      ),
                      focusedBorder: const UnderlineInputBorder(
                        borderSide: BorderSide(color: Color(0xFF6366F1)),
                      ),
                    ),
                    validator: (value) {
                      if (value == null || value.trim().isEmpty) {
                        return 'Please enter current password';
                      }
                      return null;
                    },
                  ),
                  const SizedBox(height: 16),
                  TextFormField(
                    controller: newPasswordController,
                    obscureText: obscureNew,
                    style: TextStyle(color: isDark ? Colors.white : Colors.black),
                    decoration: InputDecoration(
                      labelText: 'New Password',
                      labelStyle: TextStyle(color: isDark ? Colors.grey[400] : Colors.grey[600]),
                      suffixIcon: IconButton(
                        icon: Icon(
                          obscureNew ? Icons.visibility_off : Icons.visibility,
                          color: const Color(0xFF6366F1),
                        ),
                        onPressed: () => setDialogState(() => obscureNew = !obscureNew),
                      ),
                      enabledBorder: UnderlineInputBorder(
                        borderSide: BorderSide(color: isDark ? Colors.grey[800]! : Colors.grey[300]!),
                      ),
                      focusedBorder: const UnderlineInputBorder(
                        borderSide: BorderSide(color: Color(0xFF6366F1)),
                      ),
                    ),
                    validator: (value) {
                      if (value == null || value.trim().isEmpty) {
                        return 'Please enter new password';
                      }
                      if (value.trim().length < 6) {
                        return 'Password must be at least 6 characters';
                      }
                      return null;
                    },
                  ),
                  const SizedBox(height: 16),
                  TextFormField(
                    controller: confirmPasswordController,
                    obscureText: obscureConfirm,
                    style: TextStyle(color: isDark ? Colors.white : Colors.black),
                    decoration: InputDecoration(
                      labelText: 'Confirm New Password',
                      labelStyle: TextStyle(color: isDark ? Colors.grey[400] : Colors.grey[600]),
                      suffixIcon: IconButton(
                        icon: Icon(
                          obscureConfirm ? Icons.visibility_off : Icons.visibility,
                          color: const Color(0xFF6366F1),
                        ),
                        onPressed: () => setDialogState(() => obscureConfirm = !obscureConfirm),
                      ),
                      enabledBorder: UnderlineInputBorder(
                        borderSide: BorderSide(color: isDark ? Colors.grey[800]! : Colors.grey[300]!),
                      ),
                      focusedBorder: const UnderlineInputBorder(
                        borderSide: BorderSide(color: Color(0xFF6366F1)),
                      ),
                    ),
                    validator: (value) {
                      if (value == null || value.trim().isEmpty) {
                        return 'Please confirm new password';
                      }
                      if (value.trim() != newPasswordController.text.trim()) {
                        return 'Passwords do not match';
                      }
                      return null;
                    },
                  ),
                ],
              ),
            ),
          ),
          actions: [
            TextButton(
              onPressed: loading ? null : () => Navigator.pop(context),
              child: Text(
                'Cancel',
                style: TextStyle(color: isDark ? Colors.grey[400] : Colors.grey[600]),
              ),
            ),
            ElevatedButton(
              onPressed: loading
                  ? null
                  : () async {
                      if (!formKey.currentState!.validate()) return;
                      setDialogState(() => loading = true);
                      
                      final result = await ApiService.changePassword(
                        currentPassword: currentPasswordController.text.trim(),
                        newPassword: newPasswordController.text.trim(),
                      );

                      setDialogState(() => loading = false);

                      if (context.mounted) {
                        if (result['success'] == true) {
                          Navigator.pop(context);
                          ScaffoldMessenger.of(context).showSnackBar(
                            SnackBar(
                              content: Text(result['message'] ?? 'Password changed successfully'),
                              backgroundColor: Colors.green,
                            ),
                          );
                        } else {
                          ScaffoldMessenger.of(context).showSnackBar(
                            SnackBar(
                              content: Text(result['error'] ?? 'Error changing password'),
                              backgroundColor: Colors.redAccent,
                            ),
                          );
                        }
                      }
                    },
              style: ElevatedButton.styleFrom(
                backgroundColor: const Color(0xFF6366F1),
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(8),
                ),
              ),
              child: loading
                  ? const SizedBox(
                      width: 20,
                      height: 20,
                      child: CircularProgressIndicator(
                        strokeWidth: 2,
                        valueColor: AlwaysStoppedAnimation<Color>(Colors.white),
                      ),
                    )
                  : const Text(
                      'Change',
                      style: TextStyle(color: Colors.white, fontWeight: FontWeight.bold),
                    ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildActiveTab(ResponsiveLayout layout, bool isDark) {
    return IndexedStack(
      index: _currentTabIndex,
      children: [
        const DirectCallScreen(),
        _buildWorkspaceTab(layout, isDark),
        _buildLeadManagerTab(layout, isDark),
        _showProfile
            ? _buildProfileTab(layout, isDark)
            : _buildSettingsTab(layout, isDark),
      ],
    );
  }  Widget _buildLeadManagerTab(ResponsiveLayout layout, bool isDark) {
    final subtextColor = isDark ? const Color(0xFF94A3B8) : const Color(0xFF64748B);

    if (_loadingContacts && _allottedContacts.isEmpty) {
      return const Center(child: CircularProgressIndicator());
    }

    final addedLeads = _allottedContacts
        .where((c) => c['added_by'] != null && c['added_by'] == (_profileUser?['id'] ?? -1))
        .toList();

    final followUpLeads = _allottedContacts
        .where((c) => c['status'] == 'follow_up')
        .toList();

    return DefaultTabController(
      length: 4,
      child: Column(
        children: [
          TabBar(
            isScrollable: true,
            tabAlignment: TabAlignment.start,
            labelColor: const Color(0xFF6366F1),
            unselectedLabelColor: subtextColor,
            indicatorColor: const Color(0xFF6366F1),
            labelStyle: const TextStyle(fontWeight: FontWeight.bold, fontSize: 13),
            tabs: const [
              Tab(text: 'My Leads'),
              Tab(text: 'Follow Ups'),
              Tab(text: 'Transfers'),
              Tab(text: 'All Leads'),
            ],
          ),
          Expanded(
            child: TabBarView(
              children: [
                _buildLeadList(addedLeads, layout, isDark, showTransferBtn: true),
                _buildLeadList(followUpLeads, layout, isDark, showFollowUpInfo: true),
                _buildTransfersView(layout, isDark),
                _buildAllLeadsTab(layout, isDark),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildLeadList(
    List<dynamic> leads,
    ResponsiveLayout layout,
    bool isDark, {
    bool showTransferBtn = false,
    bool showFollowUpInfo = false,
  }) {
    final textColor = isDark ? Colors.white : const Color(0xFF111827);
    final cardColor = isDark ? const Color(0xFF12131A) : Colors.white;
    final subtextColor = isDark ? const Color(0xFF94A3B8) : const Color(0xFF64748B);

    if (leads.isEmpty) {
      return Center(
        child: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Icon(Icons.assignment_late_rounded, size: 48, color: subtextColor.withOpacity(0.5)),
            const SizedBox(height: 12),
            Text(
              'No leads found',
              style: TextStyle(color: subtextColor, fontSize: 14, fontWeight: FontWeight.w500),
            ),
          ],
        ),
      );
    }

    return ListView.builder(
      padding: const EdgeInsets.all(12),
      itemCount: leads.length,
      itemBuilder: (context, index) {
        final lead = leads[index];
        final String name = lead['name'] ?? 'Unknown';
        final String phone = lead['phone_number'] ?? '';
        final String campaign = lead['campaign_name'] ?? 'General';
        final String status = lead['status'] ?? 'pending';

        final String latestFeedback = (() {
          if (lead['response_3'] != null && lead['response_3'].toString().trim().isNotEmpty) {
            return lead['response_3'].toString().trim();
          }
          if (lead['response_2'] != null && lead['response_2'].toString().trim().isNotEmpty) {
            return lead['response_2'].toString().trim();
          }
          if (lead['response_1'] != null && lead['response_1'].toString().trim().isNotEmpty) {
            return lead['response_1'].toString().trim();
          }
          return '';
        })();

        String followUpTime = '';
        if (showFollowUpInfo && lead['follow_up_date'] != null) {
          try {
            final date = DateTime.parse(lead['follow_up_date'].toString()).toLocal();
            final day = date.day.toString().padLeft(2, '0');
            final months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
            final month = months[date.month - 1];
            final hour = date.hour > 12 ? date.hour - 12 : (date.hour == 0 ? 12 : date.hour);
            final min = date.minute.toString().padLeft(2, '0');
            final ampm = date.hour >= 12 ? 'PM' : 'AM';
            followUpTime = '$day $month, $hour:$min $ampm';
          } catch (_) {
            followUpTime = lead['follow_up_date'].toString();
          }
        }

        dynamic incomingRequest;
        try {
          incomingRequest = _transferRequests.firstWhere(
            (t) => t['contact_id'] == lead['id'] && t['status'] == 'pending' && t['to_user_id'] == (_profileUser?['id'] ?? -1),
            orElse: () => null,
          );
        } catch (_) {
          incomingRequest = null;
        }

        return Card(
          color: cardColor,
          elevation: 0,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(10),
            side: BorderSide(color: isDark ? const Color(0xFF222435) : const Color(0xFFE5E7EB)),
          ),
          margin: const EdgeInsets.only(bottom: 10),
          child: Padding(
            padding: const EdgeInsets.all(12),
            child: Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        name,
                        style: TextStyle(color: textColor, fontWeight: FontWeight.bold, fontSize: 14),
                      ),
                      const SizedBox(height: 4),
                      Text(
                        phone,
                        style: TextStyle(color: subtextColor, fontSize: 12),
                      ),
                      const SizedBox(height: 6),
                      Row(
                        children: [
                          Container(
                            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                            decoration: BoxDecoration(
                              color: isDark ? const Color(0xFF1E293B) : const Color(0xFFF3F4F6),
                              borderRadius: BorderRadius.circular(4),
                            ),
                            child: Text(
                              'Campaign: $campaign',
                              style: TextStyle(color: isDark ? Colors.grey[300] : Colors.grey[700], fontSize: 11),
                            ),
                          ),
                          const SizedBox(width: 8),
                          Container(
                            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                            decoration: BoxDecoration(
                              color: lead['added_by'] != null && lead['added_by'] == (_profileUser?['id'] ?? -1)
                                  ? const Color(0x1F10B981)
                                  : const Color(0x1F3B82F6),
                              borderRadius: BorderRadius.circular(4),
                            ),
                            child: Text(
                              lead['added_by'] != null && lead['added_by'] == (_profileUser?['id'] ?? -1)
                                  ? 'ADDED BY OWN'
                                  : 'ALLOTTED',
                              style: TextStyle(
                                color: lead['added_by'] != null && lead['added_by'] == (_profileUser?['id'] ?? -1)
                                    ? const Color(0xFF10B981)
                                    : const Color(0xFF3B82F6),
                                fontSize: 11,
                                fontWeight: FontWeight.bold,
                              ),
                            ),
                          ),
                          const SizedBox(width: 8),
                          Container(
                            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                            decoration: BoxDecoration(
                              color: status == 'follow_up'
                                  ? const Color(0x20A855F7)
                                  : (status == 'calling' ? const Color(0x2010B981) : const Color(0x206366F1)),
                              borderRadius: BorderRadius.circular(4),
                            ),
                            child: Text(
                              status.replaceAll('_', ' ').toUpperCase(),
                              style: TextStyle(
                                color: status == 'follow_up'
                                    ? const Color(0xFFA855F7)
                                    : (status == 'calling' ? const Color(0xFF10B981) : const Color(0xFF6366F1)),
                                fontSize: 11,
                                fontWeight: FontWeight.bold,
                              ),
                            ),
                          ),
                        ],
                      ),
                      if (showFollowUpInfo && followUpTime.isNotEmpty) ...[
                        const SizedBox(height: 8),
                        Container(
                          width: double.infinity,
                          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                          decoration: BoxDecoration(
                            color: isDark ? const Color(0xFF1E1E28) : const Color(0xFFF9F5FF),
                            borderRadius: BorderRadius.circular(6),
                            border: Border.all(
                              color: const Color(0xFFA855F7).withOpacity(isDark ? 0.3 : 0.15),
                            ),
                          ),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Row(
                                children: [
                                  const Icon(Icons.alarm_on_rounded, size: 14, color: Color(0xFFA855F7)),
                                  const SizedBox(width: 6),
                                  Text(
                                    'Follow Up: $followUpTime',
                                    style: const TextStyle(color: Color(0xFFA855F7), fontSize: 12, fontWeight: FontWeight.bold),
                                  ),
                                ],
                              ),
                              if (latestFeedback.isNotEmpty) ...[
                                const SizedBox(height: 6),
                                Row(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Icon(Icons.notes_rounded, size: 14, color: isDark ? const Color(0xFF94A3B8) : const Color(0xFF64748B)),
                                    const SizedBox(width: 6),
                                    Expanded(
                                      child: Text(
                                        'Feedback: $latestFeedback',
                                        style: TextStyle(
                                          color: isDark ? const Color(0xFFE2E8F0) : const Color(0xFF4B5563),
                                          fontSize: 12,
                                          height: 1.3,
                                        ),
                                      ),
                                    ),
                                  ],
                                ),
                              ],
                            ],
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
                if (incomingRequest != null) ...[
                  Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      IconButton(
                        icon: const Icon(Icons.check_circle_outline_rounded, color: Colors.green, size: 28),
                        tooltip: 'Accept Transfer',
                        onPressed: () => _respondToTransfer(incomingRequest['id'], 'approved'),
                      ),
                      IconButton(
                        icon: const Icon(Icons.cancel_outlined, color: Colors.red, size: 28),
                        tooltip: 'Reject Transfer',
                        onPressed: () => _respondToTransfer(incomingRequest['id'], 'rejected'),
                      ),
                    ],
                  ),
                ] else if (showTransferBtn)
                  IconButton(
                    icon: const Icon(Icons.swap_horiz_rounded, color: Color(0xFF6366F1)),
                    tooltip: 'Transfer Lead',
                    onPressed: () => _showTransferDialog(lead),
                  ),
              ],
            ),
          ),
        );
      },
    );
  }

  Widget _buildTransfersView(ResponsiveLayout layout, bool isDark) {
    final textColor = isDark ? Colors.white : const Color(0xFF111827);
    final subtextColor = isDark ? const Color(0xFF94A3B8) : const Color(0xFF64748B);

    if (_loadingTransfers && _transferRequests.isEmpty) {
      return const Center(child: CircularProgressIndicator());
    }

    final incoming = _transferRequests
        .where((t) => t['to_user_name'] == (_profileUser?['name'] ?? ''))
        .toList();

    final outgoing = _transferRequests
        .where((t) => t['from_user_name'] == (_profileUser?['name'] ?? ''))
        .toList();

    return RefreshIndicator(
      onRefresh: _loadLeadManagerData,
      child: SingleChildScrollView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              'INCOMING TRANSFER APPROVALS',
              style: TextStyle(fontSize: 12, fontWeight: FontWeight.bold, color: subtextColor, letterSpacing: 1.0),
            ),
            const SizedBox(height: 8),
            if (incoming.isEmpty)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 20),
                child: Center(
                  child: Text('No incoming transfer requests', style: TextStyle(color: subtextColor, fontSize: 13)),
                ),
              )
            else
              ...incoming.map((req) => _buildTransferRequestCard(req, isIncoming: true, isDark: isDark)),
            
            const SizedBox(height: 20),
            Text(
              'OUTGOING TRANSFER REQUESTS',
              style: TextStyle(fontSize: 12, fontWeight: FontWeight.bold, color: subtextColor, letterSpacing: 1.0),
            ),
            const SizedBox(height: 8),
            if (outgoing.isEmpty)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 20),
                child: Center(
                  child: Text('No outgoing transfer requests', style: TextStyle(color: subtextColor, fontSize: 13)),
                ),
              )
            else
              ...outgoing.map((req) => _buildTransferRequestCard(req, isIncoming: false, isDark: isDark)),
          ],
        ),
      ),
    );
  }

  Widget _buildTransferRequestCard(dynamic req, {required bool isIncoming, required bool isDark}) {
    final textColor = isDark ? Colors.white : const Color(0xFF111827);
    final cardColor = isDark ? const Color(0xFF12131A) : Colors.white;
    final subtextColor = isDark ? const Color(0xFF94A3B8) : const Color(0xFF64748B);

    final int transferId = req['id'];
    final String contactName = req['contact_name'] ?? 'Unknown Lead';
    final String contactPhone = req['contact_phone'] ?? '';
    final String fromUser = req['from_user_name'] ?? 'Someone';
    final String toUser = req['to_user_name'] ?? 'Someone';
    final String status = req['status'] ?? 'pending';
    final String reason = req['reason'] ?? '';

    Color statusColor;
    if (status == 'approved') {
      statusColor = const Color(0xFF10B981);
    } else if (status == 'rejected') {
      statusColor = const Color(0xFFEF4444);
    } else {
      statusColor = const Color(0xFFF59E0B);
    }

    return Card(
      color: cardColor,
      elevation: 0,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(10),
        side: BorderSide(color: isDark ? const Color(0xFF222435) : const Color(0xFFE5E7EB)),
      ),
      margin: const EdgeInsets.only(bottom: 10),
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Text(
                  contactName,
                  style: TextStyle(color: textColor, fontWeight: FontWeight.bold, fontSize: 14),
                ),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                  decoration: BoxDecoration(
                    color: statusColor.withOpacity(0.15),
                    borderRadius: BorderRadius.circular(4),
                  ),
                  child: Text(
                    status.toUpperCase(),
                    style: TextStyle(color: statusColor, fontSize: 10, fontWeight: FontWeight.bold),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 4),
            Text(
              contactPhone,
              style: TextStyle(color: subtextColor, fontSize: 12),
            ),
            const SizedBox(height: 8),
            Text(
              isIncoming ? 'From: $fromUser' : 'To: $toUser',
              style: TextStyle(color: textColor, fontSize: 12, fontWeight: FontWeight.w500),
            ),
            if (reason.isNotEmpty) ...[
              const SizedBox(height: 6),
              Text(
                'Reason: "$reason"',
                style: TextStyle(color: subtextColor, fontSize: 11, fontStyle: FontStyle.italic),
              ),
            ],
            if (isIncoming && status == 'pending') ...[
              const SizedBox(height: 12),
              Row(
                mainAxisAlignment: MainAxisAlignment.end,
                children: [
                  TextButton(
                    onPressed: () => _respondToTransfer(transferId, 'rejected'),
                    style: TextButton.styleFrom(foregroundColor: Colors.red),
                    child: const Text('Reject', style: TextStyle(fontWeight: FontWeight.bold)),
                  ),
                  const SizedBox(width: 8),
                  ElevatedButton(
                    onPressed: () => _respondToTransfer(transferId, 'approved'),
                    style: ElevatedButton.styleFrom(
                      backgroundColor: const Color(0xFF10B981),
                      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(6)),
                    ),
                    child: const Text('Approve', style: TextStyle(color: Colors.white, fontWeight: FontWeight.bold)),
                  ),
                ],
              ),
            ],
          ],
        ),
      ),
    );
  }

  Widget _buildAllLeadsTab(ResponsiveLayout layout, bool isDark) {
    final textColor = isDark ? Colors.white : const Color(0xFF111827);
    final subtextColor = isDark ? const Color(0xFF94A3B8) : const Color(0xFF64748B);

    final filtered = _allottedContacts.where((lead) {
      final name = lead['name']?.toString().toLowerCase() ?? '';
      final phone = lead['phone_number']?.toString() ?? '';
      final term = _searchQuery.toLowerCase();
      return name.contains(term) || phone.contains(term);
    }).toList();

    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.all(12),
          child: TextField(
            style: TextStyle(color: textColor),
            onChanged: (val) {
              setState(() {
                _searchQuery = val;
              });
            },
            decoration: InputDecoration(
              hintText: 'Search leads...',
              hintStyle: TextStyle(color: subtextColor, fontSize: 14),
              prefixIcon: const Icon(Icons.search, size: 20),
              filled: true,
              fillColor: isDark ? const Color(0xFF12131A) : Colors.white,
              contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
              border: OutlineInputBorder(
                borderRadius: BorderRadius.circular(10),
                borderSide: BorderSide(color: isDark ? const Color(0xFF222435) : const Color(0xFFE5E7EB)),
              ),
              focusedBorder: OutlineInputBorder(
                borderRadius: BorderRadius.circular(10),
                borderSide: const BorderSide(color: Color(0xFF6366F1)),
              ),
            ),
          ),
        ),
        Expanded(
          child: _buildLeadList(filtered, layout, isDark, showTransferBtn: true),
        ),
      ],
    );
  }

  Widget _buildProfileTab(ResponsiveLayout layout, bool isDark) {
    final textColor = isDark ? Colors.white : const Color(0xFF111827);
    final cardColor = isDark ? const Color(0xFF12131A) : Colors.white;
    final subtextColor = isDark ? const Color(0xFF94A3B8) : const Color(0xFF64748B);

    if (_loadingProfile && _profileUser == null) {
      return const Center(child: CircularProgressIndicator());
    }

    final user = _profileUser ?? {};
    final String photoUrl = user['profile_photo'] ?? '';
    final String name = user['name'] ?? '';
    final String email = user['email'] ?? '';
    final String role = user['role'] ?? 'telecaller';
    final String companyRegNum = user['companyRegNum'] ?? '';

    ImageProvider avatarImage;
    if (_profileImagePath.isNotEmpty) {
      avatarImage = FileImage(File(_profileImagePath));
    } else if (photoUrl.isNotEmpty) {
      avatarImage = NetworkImage('${ApiService.baseUrl}$photoUrl');
    } else {
      avatarImage = const AssetImage('assets/logo_transparent.png');
    }

    return SingleChildScrollView(
      padding: EdgeInsets.all(layout.scale(16.0, 20.0)),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Center(
            child: Stack(
              children: [
                Container(
                  width: layout.scale(100.0, 120.0),
                  height: layout.scale(100.0, 120.0),
                  decoration: BoxDecoration(
                    shape: BoxShape.circle,
                    color: isDark ? const Color(0xFF1E293B) : const Color(0xFFF3F4F6),
                    border: Border.all(
                      color: const Color(0xFF6366F1),
                      width: 3,
                    ),
                    boxShadow: [
                      BoxShadow(
                        color: const Color(0xFF6366F1).withOpacity(0.2),
                        blurRadius: 10,
                        spreadRadius: 2,
                      ),
                    ],
                  ),
                  child: ClipOval(
                    child: photoUrl.isNotEmpty || _profileImagePath.isNotEmpty
                        ? Image(
                            image: avatarImage,
                            fit: BoxFit.cover,
                            errorBuilder: (context, error, stackTrace) {
                              return Center(
                                child: Text(
                                  name.isNotEmpty ? name[0].toUpperCase() : 'U',
                                  style: TextStyle(
                                    fontSize: layout.scale(32.0, 40.0),
                                    fontWeight: FontWeight.bold,
                                    color: const Color(0xFF6366F1),
                                  ),
                                ),
                              );
                            },
                          )
                        : Center(
                            child: Text(
                              name.isNotEmpty ? name[0].toUpperCase() : 'U',
                              style: TextStyle(
                                  fontSize: layout.scale(32.0, 40.0),
                                  fontWeight: FontWeight.bold,
                                  color: const Color(0xFF6366F1)),
                            ),
                          ),
                  ),
                ),
                Positioned(
                  bottom: 0,
                  right: 0,
                  child: GestureDetector(
                    onTap: _pickProfileImage,
                    child: Container(
                      padding: const EdgeInsets.all(8),
                      decoration: const BoxDecoration(
                        color: Color(0xFF6366F1),
                        shape: BoxShape.circle,
                      ),
                      child: const Icon(
                        Icons.camera_alt_rounded,
                        color: Colors.white,
                        size: 18,
                      ),
                    ),
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 24),
          Container(
            padding: EdgeInsets.all(layout.scale(16.0, 20.0)),
            decoration: BoxDecoration(
              color: cardColor,
              borderRadius: BorderRadius.circular(layout.cardRadius),
              border: Border.all(
                color: isDark ? const Color(0xFF222435) : const Color(0xFFE5E7EB),
                width: 1,
              ),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'Name',
                  style: TextStyle(color: subtextColor, fontWeight: FontWeight.w600, fontSize: 13),
                ),
                const SizedBox(height: 8),
                TextFormField(
                  controller: _profileNameController,
                  style: TextStyle(color: textColor, fontWeight: FontWeight.w500),
                  decoration: InputDecoration(
                    hintText: 'Enter your name',
                    hintStyle: TextStyle(color: subtextColor),
                    filled: true,
                    fillColor: isDark ? const Color(0xFF1E293B).withOpacity(0.3) : const Color(0xFFF9FAFB),
                    contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(8),
                      borderSide: BorderSide(color: isDark ? const Color(0xFF222435) : const Color(0xFFE5E7EB)),
                    ),
                    focusedBorder: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(8),
                      borderSide: const BorderSide(color: Color(0xFF6366F1)),
                    ),
                  ),
                ),
                const SizedBox(height: 16),
                Text(
                  'Mobile Number',
                  style: TextStyle(color: subtextColor, fontWeight: FontWeight.w600, fontSize: 13),
                ),
                const SizedBox(height: 8),
                TextFormField(
                  initialValue: email,
                  readOnly: true,
                  style: TextStyle(color: isDark ? Colors.grey[400] : Colors.grey[600], fontWeight: FontWeight.w500),
                  decoration: InputDecoration(
                    filled: true,
                    fillColor: isDark ? const Color(0xFF11131E) : const Color(0xFFF3F4F6),
                    contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(8),
                      borderSide: BorderSide(color: isDark ? const Color(0xFF222435) : const Color(0xFFE5E7EB)),
                    ),
                  ),
                ),
                const SizedBox(height: 16),
                Row(
                  children: [
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            'Role',
                            style: TextStyle(color: subtextColor, fontWeight: FontWeight.w600, fontSize: 13),
                          ),
                          const SizedBox(height: 8),
                          TextFormField(
                            initialValue: role.toUpperCase(),
                            readOnly: true,
                            style: TextStyle(color: isDark ? Colors.grey[400] : Colors.grey[600], fontWeight: FontWeight.w500),
                            decoration: InputDecoration(
                              filled: true,
                              fillColor: isDark ? const Color(0xFF11131E) : const Color(0xFFF3F4F6),
                              contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
                              border: OutlineInputBorder(
                                borderRadius: BorderRadius.circular(8),
                                borderSide: BorderSide(color: isDark ? const Color(0xFF222435) : const Color(0xFFE5E7EB)),
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(width: 16),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            'Company Code',
                            style: TextStyle(color: subtextColor, fontWeight: FontWeight.w600, fontSize: 13),
                          ),
                          const SizedBox(height: 8),
                          TextFormField(
                            initialValue: companyRegNum,
                            readOnly: true,
                            style: TextStyle(color: isDark ? Colors.grey[400] : Colors.grey[600], fontWeight: FontWeight.w500),
                            decoration: InputDecoration(
                              filled: true,
                              fillColor: isDark ? const Color(0xFF11131E) : const Color(0xFFF3F4F6),
                              contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
                              border: OutlineInputBorder(
                                borderRadius: BorderRadius.circular(8),
                                borderSide: BorderSide(color: isDark ? const Color(0xFF222435) : const Color(0xFFE5E7EB)),
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
          const SizedBox(height: 24),
          ElevatedButton(
            onPressed: _loadingProfile ? null : _updateProfile,
            style: ElevatedButton.styleFrom(
              backgroundColor: const Color(0xFF6366F1),
              padding: const EdgeInsets.symmetric(vertical: 14),
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(layout.cardRadius),
              ),
            ),
            child: _loadingProfile
                ? const SizedBox(
                    height: 20,
                    width: 20,
                    child: CircularProgressIndicator(color: Colors.white, strokeWidth: 2),
                  )
                : const Text(
                    'Update Profile',
                    style: TextStyle(color: Colors.white, fontSize: 16, fontWeight: FontWeight.bold),
                  ),
          ),
        ],
      ),
    );
  }

  Widget _buildDirectCallingCard(ResponsiveLayout layout, bool isDark) {
    final cardColor = isDark ? const Color(0xFF12131A) : Colors.white;
    final textColor = isDark ? Colors.white : const Color(0xFF111827);
    final subtextColor = isDark ? const Color(0xFF94A3B8) : const Color(0xFF64748B);
    return GestureDetector(
      onTap: () => setState(() => _currentTabIndex = 0),
      child: Container(
        padding: EdgeInsets.symmetric(
          horizontal: layout.scale(14.0, 18.0),
          vertical: layout.scale(12.0, 14.0),
        ),
        decoration: BoxDecoration(
          color: cardColor,
          borderRadius: BorderRadius.circular(layout.cardRadius),
          border: Border.all(
            color: const Color(0xFF6366F1).withOpacity(0.5),
            width: 1.5,
          ),
          boxShadow: [
            BoxShadow(
              color: const Color(0xFF6366F1).withOpacity(0.08),
              blurRadius: 12,
              offset: const Offset(0, 4),
            ),
          ],
        ),
        child: Row(
          children: [
            Container(
              width: layout.scale(44.0, 52.0),
              height: layout.scale(44.0, 52.0),
              decoration: BoxDecoration(
                gradient: const LinearGradient(
                  colors: [Color(0xFF6366F1), Color(0xFFA855F7)],
                  begin: Alignment.topLeft,
                  end: Alignment.bottomRight,
                ),
                borderRadius: BorderRadius.circular(layout.scale(10.0, 12.0)),
              ),
              child: Icon(
                Icons.dialpad_rounded,
                color: Colors.white,
                size: layout.scale(22.0, 26.0),
              ),
            ),
            SizedBox(width: layout.scale(12.0, 14.0)),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'Direct Calling',
                    style: TextStyle(
                      fontSize: layout.scale(14.0, 15.0),
                      fontWeight: FontWeight.bold,
                      color: textColor,
                    ),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    'Dial any number directly â€” no lead required',
                    style: TextStyle(
                      fontSize: layout.scale(11.0, 12.0),
                      color: subtextColor,
                    ),
                  ),
                ],
              ),
            ),
            Icon(
              Icons.chevron_right_rounded,
              color: isDark ? const Color(0xFF818CF8) : const Color(0xFF6366F1),
              size: 22,
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildSettingsTab(ResponsiveLayout layout, bool isDark) {
    final textColor = isDark ? Colors.white : const Color(0xFF0F172A);
    final cardColor = isDark ? const Color(0xFF12131A) : Colors.white;
    final borderColor = isDark ? const Color(0xFF222435) : const Color(0xFFE2E8F0);
    final subtextColor = isDark ? const Color(0xFF94A3B8) : const Color(0xFF64748B);
    final sectionStyle = TextStyle(
      fontSize: 11,
      fontWeight: FontWeight.w700,
      color: subtextColor,
      letterSpacing: 1.0,
    );

    final selectedSimName = _availableSims.isNotEmpty
        ? (_availableSims.first['carrierName']?.toString() ?? 'Ask every time')
        : 'Ask every time';
    final user = _profileUser ?? {};
    final name = user['name']?.toString() ?? 'Telecaller';
    final email = user['email']?.toString() ?? '';
    final ImageProvider<Object>? profileAvatar = _profileImagePath.isNotEmpty
        ? FileImage(File(_profileImagePath))
        : ((user['profile_photo']?.toString().isNotEmpty ?? false)
            ? NetworkImage('${ApiService.baseUrl}${user['profile_photo']}')
            : null);

    return SingleChildScrollView(
      padding: EdgeInsets.all(layout.scale(14.0, 18.0)),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text('ACCOUNT', style: sectionStyle),
          const SizedBox(height: 8),
          Container(
            decoration: BoxDecoration(
              color: cardColor,
              borderRadius: BorderRadius.circular(18),
              border: Border.all(color: borderColor),
            ),
            child: ListTile(
              contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
              leading: CircleAvatar(
                radius: 24,
                backgroundColor: isDark ? const Color(0xFF1E293B) : const Color(0xFFEEF2FF),
                backgroundImage: profileAvatar,
                child: profileAvatar == null
                    ? Text(
                        name.isNotEmpty ? name[0].toUpperCase() : 'T',
                        style: const TextStyle(
                          color: Color(0xFF6366F1),
                          fontWeight: FontWeight.w700,
                        ),
                      )
                    : null,
              ),
              title: Text('My Profile', style: TextStyle(color: textColor, fontWeight: FontWeight.w700, fontSize: 14)),
              subtitle: Text(
                '$name${email.isNotEmpty ? '\n$email' : ''}',
                style: TextStyle(color: subtextColor, fontSize: 12, height: 1.4),
              ),
              trailing: Icon(Icons.chevron_right_rounded, color: subtextColor),
              onTap: () {
                setState(() => _showProfile = true);
                _loadProfileData();
              },
            ),
          ),
          const SizedBox(height: 20),
          if (_permissionDenied) ...[
            _buildPermissionWarningBanner(),
            const SizedBox(height: 14),
          ],
          Text('CALLING', style: sectionStyle),
          const SizedBox(height: 8),
          Container(
            decoration: BoxDecoration(
              color: cardColor,
              borderRadius: BorderRadius.circular(18),
              border: Border.all(color: borderColor),
            ),
            child: Column(
              children: [
                ListTile(
                  contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
                  leading: Container(
                    width: 40,
                    height: 40,
                    decoration: BoxDecoration(
                      color: isDark ? const Color(0x1A6366F1) : const Color(0xFFEEF2FF),
                      borderRadius: BorderRadius.circular(12),
                    ),
                    child: const Icon(Icons.sim_card_outlined, color: Color(0xFF6366F1), size: 20),
                  ),
                  title: Text('Calling SIM', style: TextStyle(color: textColor, fontWeight: FontWeight.w600, fontSize: 14)),
                  subtitle: Text(selectedSimName, style: TextStyle(color: subtextColor, fontSize: 12)),
                  trailing: InkWell(
                    onTap: _loadingSims ? null : _fetchAndSelectSim,
                    borderRadius: BorderRadius.circular(20),
                    child: Container(
                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                      decoration: BoxDecoration(
                        borderRadius: BorderRadius.circular(20),
                        border: Border.all(color: borderColor),
                      ),
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Text(
                            _loadingSims ? '...' : 'Change',
                            style: const TextStyle(color: Color(0xFF6366F1), fontWeight: FontWeight.w600, fontSize: 12),
                          ),
                          const SizedBox(width: 2),
                          const Icon(Icons.keyboard_arrow_down_rounded, color: Color(0xFF6366F1), size: 16),
                        ],
                      ),
                    ),
                  ),
                  onTap: _loadingSims ? null : _fetchAndSelectSim,
                ),
                Divider(color: borderColor, height: 1, indent: 16, endIndent: 16),
                ListTile(
                  contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
                  leading: Container(
                    width: 40,
                    height: 40,
                    decoration: BoxDecoration(
                      color: _isDefaultDialer
                          ? (isDark ? const Color(0x1A10B981) : const Color(0xFFDCFCE7))
                          : (isDark ? const Color(0x1AF59E0B) : const Color(0xFFFEF3C7)),
                      borderRadius: BorderRadius.circular(12),
                    ),
                    child: Icon(
                      _isDefaultDialer ? Icons.check_rounded : Icons.phone_forwarded_rounded,
                      color: _isDefaultDialer ? const Color(0xFF059669) : const Color(0xFFD97706),
                      size: 20,
                    ),
                  ),
                  title: Text('Default dialer', style: TextStyle(color: textColor, fontWeight: FontWeight.w600, fontSize: 14)),
                  subtitle: Text(
                    _isDefaultDialer ? 'Eazzio Telecaller is set' : 'Tap to set Eazzio Telecaller',
                    style: TextStyle(
                      color: _isDefaultDialer ? const Color(0xFF059669) : const Color(0xFFD97706),
                      fontSize: 12,
                      fontWeight: FontWeight.w500,
                    ),
                  ),
                  trailing: _isDefaultDialer
                      ? null
                      : Icon(Icons.chevron_right_rounded, color: subtextColor),
                  onTap: _isDefaultDialer ? null : _requestDefaultDialer,
                ),
              ],
            ),
          ),
          const SizedBox(height: 20),
          Text('PREFERENCES', style: sectionStyle),
          const SizedBox(height: 8),
          Container(
            decoration: BoxDecoration(
              color: cardColor,
              borderRadius: BorderRadius.circular(18),
              border: Border.all(color: borderColor),
            ),
            child: Column(
              children: [
                ListTile(
                  contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
                  leading: Container(
                    width: 40,
                    height: 40,
                    decoration: BoxDecoration(
                      color: isDark ? const Color(0x1AA855F7) : const Color(0xFFF3E8FF),
                      borderRadius: BorderRadius.circular(12),
                    ),
                    child: Icon(
                      isDark ? Icons.light_mode_rounded : Icons.dark_mode_outlined,
                      color: isDark ? Colors.amber : const Color(0xFF7C3AED),
                      size: 20,
                    ),
                  ),
                  title: Text('Dark mode', style: TextStyle(color: textColor, fontWeight: FontWeight.w600, fontSize: 14)),
                  trailing: Switch(
                    value: isDark,
                    activeColor: const Color(0xFF6366F1),
                    onChanged: (val) async {
                      final prefs = await SharedPreferences.getInstance();
                      if (val) {
                        themeNotifier.value = ThemeMode.dark;
                        await prefs.setBool('is_light_theme', false);
                      } else {
                        themeNotifier.value = ThemeMode.light;
                        await prefs.setBool('is_light_theme', true);
                      }
                      setState(() {});
                    },
                  ),
                ),
                Divider(color: borderColor, height: 1, indent: 16, endIndent: 16),
                ListTile(
                  contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
                  leading: Container(
                    width: 40,
                    height: 40,
                    decoration: BoxDecoration(
                      color: isDark ? const Color(0x1AF59E0B) : const Color(0xFFFEF3C7),
                      borderRadius: BorderRadius.circular(12),
                    ),
                    child: const Icon(Icons.access_time_rounded, color: Color(0xFFD97706), size: 20),
                  ),
                  title: Text('Lead holding period', style: TextStyle(color: textColor, fontWeight: FontWeight.w600, fontSize: 14)),
                  subtitle: Text('Set by your admin', style: TextStyle(color: subtextColor, fontSize: 12)),
                  trailing: Text(
                    '$_leadHoldingPeriod days',
                    style: TextStyle(color: textColor, fontWeight: FontWeight.w700, fontSize: 13),
                  ),
                  onTap: _showLeadHoldingPeriodDialog,
                ),
              ],
            ),
          ),
          const SizedBox(height: 20),
          Text('REPORTS', style: sectionStyle),
          const SizedBox(height: 8),
          Container(
            decoration: BoxDecoration(
              color: cardColor,
              borderRadius: BorderRadius.circular(18),
              border: Border.all(color: borderColor),
            ),
            child: ListTile(
              contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
              leading: Container(
                width: 40,
                height: 40,
                decoration: BoxDecoration(
                  color: isDark ? const Color(0x1A3B82F6) : const Color(0xFFDBEAFE),
                  borderRadius: BorderRadius.circular(12),
                ),
                child: const Icon(Icons.bar_chart_rounded, color: Color(0xFF2563EB), size: 20),
              ),
              title: Text('Call report', style: TextStyle(color: textColor, fontWeight: FontWeight.w600, fontSize: 14)),
              trailing: Icon(Icons.chevron_right_rounded, color: subtextColor),
              onTap: _showCallReportDialog,
            ),
          ),
          const SizedBox(height: 12),
          Card(
            color: cardColor,
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
            child: ListTile(
              leading: Container(
                width: 40,
                height: 40,
                decoration: BoxDecoration(
                  color: isDark ? const Color(0x1A10B981) : const Color(0xFFD1FAE5),
                  borderRadius: BorderRadius.circular(12),
                ),
                child: const Icon(Icons.account_balance_wallet_rounded, color: Color(0xFF059669), size: 20),
              ),
              title: Text('My Salary and Targets', style: TextStyle(color: textColor, fontWeight: FontWeight.w600, fontSize: 14)),
              trailing: Icon(Icons.chevron_right_rounded, color: subtextColor),
              onTap: () {
                Navigator.push(
                  context,
                  MaterialPageRoute(builder: (_) => const SalaryTargetsScreen()),
                );
              },
            ),
          ),
          const SizedBox(height: 12),
          Card(
            color: cardColor,
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
            child: ListTile(
              leading: Container(
                width: 40,
                height: 40,
                decoration: BoxDecoration(
                  color: isDark ? const Color(0x1A6366F1) : const Color(0xFFE0E7FF),
                  borderRadius: BorderRadius.circular(12),
                ),
                child: const Icon(Icons.insights_rounded, color: Color(0xFF4F46E5), size: 20),
              ),
              title: Text('My Performance & Work Tracking', style: TextStyle(color: textColor, fontWeight: FontWeight.w600, fontSize: 14)),
              trailing: Icon(Icons.chevron_right_rounded, color: subtextColor),
              onTap: () {
                Navigator.push(
                  context,
                  MaterialPageRoute(builder: (_) => const PerformanceDashboardScreen()),
                );
              },
            ),
          ),
          const SizedBox(height: 12),
          OutlinedButton.icon(
            onPressed: _handleLogout,
            icon: const Icon(Icons.logout_rounded, color: Color(0xFFEF4444), size: 18),
            label: const Text(
              'Log out',
              style: TextStyle(color: Color(0xFFEF4444), fontWeight: FontWeight.w700, fontSize: 14),
            ),
            style: OutlinedButton.styleFrom(
              padding: const EdgeInsets.symmetric(vertical: 14),
              side: BorderSide(color: isDark ? const Color(0xFF7F1D1D) : const Color(0xFFFECACA)),
              backgroundColor: cardColor,
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
            ),
          ),
          const SizedBox(height: 16),
          Center(
            child: Text(
              'Eazzio Telecaller v1.0.0',
              style: TextStyle(color: subtextColor, fontSize: 12),
            ),
          ),
          const SizedBox(height: 12),
        ],
      ),
    );
  }

  Widget _buildWorkspaceTab(ResponsiveLayout layout, bool isDark) {
    final textColor = isDark ? Colors.white : const Color(0xFF0F172A);
    final subtextColor = isDark ? const Color(0xFF94A3B8) : const Color(0xFF64748B);
    final cardColor = isDark ? const Color(0xFF12131A) : Colors.white;
    final borderColor = isDark ? const Color(0xFF222435) : const Color(0xFFE2E8F0);

    final bool isOnBreak = _telemetry.currentState == TelemetryState.onBreak;
    final bool isActive = _telemetry.isActive;
    final String statusLabel = isOnBreak ? 'On break' : (isActive ? 'On shift' : 'Off shift');
    final Color statusBg = isOnBreak
        ? const Color(0xFFFEF3C7)
        : (isActive ? const Color(0xFFDCFCE7) : const Color(0xFFF1F5F9));
    final Color statusFg = isOnBreak
        ? const Color(0xFFD97706)
        : (isActive ? const Color(0xFF15803D) : const Color(0xFF64748B));

    final int targetSecs = (_telemetry.workTimeLimitHours > 0 ? _telemetry.workTimeLimitHours : 6) * 3600;
    final double workRatio = (_telemetry.workingTime / targetSecs).clamp(0.0, 1.0);
    final int workPercent = (workRatio * 100).round();

    final int totalTime = _telemetry.talkTime + _telemetry.breakTime + _telemetry.idleTime;
    final int talkFlex = totalTime > 0 ? ((_telemetry.talkTime / totalTime) * 100).round().clamp(1, 100) : 0;
    final int breakFlex = totalTime > 0 ? ((_telemetry.breakTime / totalTime) * 100).round().clamp(1, 100) : 0;
    final int idleFlex = totalTime > 0 ? ((_telemetry.idleTime / totalTime) * 100).round().clamp(1, 100) : 0;

    final int totalCallsToday = _telemetry.connectedCalls + _telemetry.nonConnectedCalls + _telemetry.receivedCalls + _telemetry.missedCalls;
    final int totalDurationToday = _telemetry.connectedDuration + _telemetry.receivedDuration;
    final String todayHeaderDate = DateFormat('EEE, d MMM').format(DateTime.now());

    String formatCompact(int secs) {
      final h = secs ~/ 3600;
      final m = (secs % 3600) ~/ 60;
      if (h > 0) return '${h}h ${m}m';
      return '${m}m';
    }

    Widget buildMiniStat(String title, String val, String sub, Color valColor) {
      return Expanded(
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 14),
          decoration: BoxDecoration(
            color: cardColor,
            borderRadius: BorderRadius.circular(16),
            border: Border.all(color: borderColor),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(title, style: TextStyle(fontSize: 12, color: subtextColor, fontWeight: FontWeight.w500)),
              const SizedBox(height: 6),
              Text(val, style: TextStyle(fontSize: 20, fontWeight: FontWeight.w800, color: valColor)),
              const SizedBox(height: 2),
              Text(sub, style: TextStyle(fontSize: 11, color: subtextColor)),
            ],
          ),
        ),
      );
    }

    Widget buildCallRow({
      required IconData icon,
      required Color iconColor,
      required Color iconBg,
      required String title,
      required String subtitle,
      required int count,
      required Color countColor,
    }) {
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: 10),
        child: Row(
          children: [
            Container(
              width: 42,
              height: 42,
              decoration: BoxDecoration(color: iconBg, borderRadius: BorderRadius.circular(12)),
              child: Icon(icon, color: iconColor, size: 21),
            ),
            const SizedBox(width: 14),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(title, style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700, color: textColor)),
                  const SizedBox(height: 2),
                  Text(subtitle, style: TextStyle(fontSize: 12, color: subtextColor)),
                ],
              ),
            ),
            Text('$count', style: TextStyle(fontSize: 22, fontWeight: FontWeight.w800, color: countColor)),
          ],
        ),
      );
    }

    return LayoutBuilder(
      builder: (context, constraints) {
        return SingleChildScrollView(
          physics: const ClampingScrollPhysics(),
          child: ConstrainedBox(
            constraints: BoxConstraints(minHeight: constraints.maxHeight),
            child: IntrinsicHeight(
              child: Padding(
                padding: EdgeInsets.symmetric(
                  horizontal: layout.scale(14.0, 18.0),
                  vertical: layout.scale(12.0, 16.0),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                  if (_permissionDenied) ...[
                    _buildPermissionWarningBanner(),
                    const SizedBox(height: 12),
                  ],
                  // ── Header: Date + My Shift + Status Pill ──
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    crossAxisAlignment: CrossAxisAlignment.center,
                    children: [
                      Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(todayHeaderDate, style: TextStyle(fontSize: 12, color: subtextColor, fontWeight: FontWeight.w500)),
                          const SizedBox(height: 2),
                          Text('My Shift', style: TextStyle(fontSize: 24, fontWeight: FontWeight.w800, color: textColor)),
                        ],
                      ),
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                        decoration: BoxDecoration(color: statusBg, borderRadius: BorderRadius.circular(20)),
                        child: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Container(width: 7, height: 7, decoration: BoxDecoration(color: statusFg, shape: BoxShape.circle)),
                            const SizedBox(width: 6),
                            Text(statusLabel, style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: statusFg)),
                          ],
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 14),

                  // ── Hero Dark Navy Work Time Card ──
                  Container(
                    padding: const EdgeInsets.all(20),
                    decoration: BoxDecoration(
                      color: const Color(0xFF0F172A),
                      borderRadius: BorderRadius.circular(20),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          mainAxisAlignment: MainAxisAlignment.spaceBetween,
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                const Text(
                                  'WORK TIME',
                                  style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: Color(0xFF94A3B8), letterSpacing: 1.0),
                                ),
                                const SizedBox(height: 4),
                                Text(
                                  _formatDuration(_telemetry.workingTime),
                                  style: const TextStyle(fontSize: 32, fontWeight: FontWeight.w800, color: Colors.white),
                                ),
                              ],
                            ),
                            Column(
                              crossAxisAlignment: CrossAxisAlignment.end,
                              children: [
                                const SizedBox(height: 10),
                                Text('Target ${_telemetry.workTimeLimitHours}h', style: const TextStyle(fontSize: 12, color: Color(0xFF94A3B8))),
                                const SizedBox(height: 2),
                                Text('$workPercent%', style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w800, color: Color(0xFF60A5FA))),
                              ],
                            ),
                          ],
                        ),
                        const SizedBox(height: 14),
                        ClipRRect(
                          borderRadius: BorderRadius.circular(6),
                          child: Container(
                            height: 8,
                            color: const Color(0xFF1E293B),
                            child: Row(
                              children: [
                                if (totalTime > 0) ...[
                                  if (_telemetry.talkTime > 0)
                                    Flexible(flex: talkFlex, child: Container(color: const Color(0xFF10B981))),
                                  if (_telemetry.breakTime > 0)
                                    Flexible(flex: breakFlex, child: Container(color: const Color(0xFFF59E0B))),
                                  if (_telemetry.idleTime > 0)
                                    Flexible(flex: idleFlex, child: Container(color: const Color(0xFF64748B))),
                                ],
                                Flexible(
                                  flex: ((1.0 - workRatio) * 100).round().clamp(1, 100),
                                  child: const SizedBox.expand(),
                                ),
                              ],
                            ),
                          ),
                        ),
                        const SizedBox(height: 12),
                        Row(
                          children: [
                            Container(width: 7, height: 7, decoration: const BoxDecoration(color: Color(0xFF10B981), shape: BoxShape.circle)),
                            const SizedBox(width: 5),
                            const Text('Talk', style: TextStyle(fontSize: 11.5, color: Color(0xFF94A3B8))),
                            const SizedBox(width: 14),
                            Container(width: 7, height: 7, decoration: const BoxDecoration(color: Color(0xFFF59E0B), shape: BoxShape.circle)),
                            const SizedBox(width: 5),
                            const Text('Break', style: TextStyle(fontSize: 11.5, color: Color(0xFF94A3B8))),
                            const SizedBox(width: 14),
                            Container(width: 7, height: 7, decoration: const BoxDecoration(color: Color(0xFF64748B), shape: BoxShape.circle)),
                            const SizedBox(width: 5),
                            const Text('Idle', style: TextStyle(fontSize: 11.5, color: Color(0xFF94A3B8))),
                          ],
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 12),

                  // ── 3 Metric Mini Cards ──
                  Row(
                    children: [
                      buildMiniStat('Talk', formatCompact(_telemetry.talkTime), 'of ${_telemetry.talkTimeLimitHours}h', const Color(0xFF059669)),
                      const SizedBox(width: 10),
                      buildMiniStat('Break', formatCompact(_telemetry.breakTime), 'of 2h', const Color(0xFFD97706)),
                      const SizedBox(width: 10),
                      buildMiniStat('Idle', formatCompact(_telemetry.idleTime), 'no limit', textColor),
                    ],
                  ),
                  const SizedBox(height: 12),

                  // ── Calls Today Card (expands to fill remaining vertical space cleanly) ──
                  Expanded(
                    child: Container(
                      padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 16),
                      decoration: BoxDecoration(
                        color: cardColor,
                        borderRadius: BorderRadius.circular(18),
                        border: Border.all(color: borderColor),
                      ),
                      child: Column(
                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                        children: [
                          Row(
                            mainAxisAlignment: MainAxisAlignment.spaceBetween,
                            children: [
                              Text('Calls today', style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800, color: textColor)),
                              Text(
                                '$totalCallsToday total · ${totalDurationToday}s',
                                style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: subtextColor),
                              ),
                            ],
                          ),
                          const SizedBox(height: 6),
                          buildCallRow(
                            icon: Icons.phone_in_talk_rounded,
                            iconColor: const Color(0xFF059669),
                            iconBg: isDark ? const Color(0x1A10B981) : const Color(0xFFDCFCE7),
                            title: 'Connected',
                            subtitle: '${_telemetry.connectedDuration}s talk time',
                            count: _telemetry.connectedCalls,
                            countColor: const Color(0xFF059669),
                          ),
                          buildCallRow(
                            icon: Icons.phone_paused_rounded,
                            iconColor: const Color(0xFFD97706),
                            iconBg: isDark ? const Color(0x1AF59E0B) : const Color(0xFFFEF3C7),
                            title: 'Not connected',
                            subtitle: '${_telemetry.nonConnectedDuration}s ringing',
                            count: _telemetry.nonConnectedCalls,
                            countColor: const Color(0xFFD97706),
                          ),
                          buildCallRow(
                            icon: Icons.call_received_rounded,
                            iconColor: const Color(0xFF2563EB),
                            iconBg: isDark ? const Color(0x1A3B82F6) : const Color(0xFFDBEAFE),
                            title: 'Received',
                            subtitle: '${_telemetry.receivedDuration}s talk time',
                            count: _telemetry.receivedCalls,
                            countColor: const Color(0xFF2563EB),
                          ),
                          buildCallRow(
                            icon: Icons.phone_missed_rounded,
                            iconColor: const Color(0xFFDC2626),
                            iconBg: isDark ? const Color(0x1AEF4444) : const Color(0xFFFEE2E2),
                            title: 'Missed',
                            subtitle: 'Call back pending',
                            count: _telemetry.missedCalls,
                            countColor: const Color(0xFFDC2626),
                          ),
                        ],
                      ),
                    ),
                  ),
                  const SizedBox(height: 14),

                  // ── Bottom Action Controls ──
                  Row(
                    children: [
                      // START button — always opens CallingScreen (company call leads & own leads)
                      Expanded(
                        flex: 3,
                        child: SizedBox(
                          height: 52,
                          child: ElevatedButton.icon(
                            onPressed: () {
                              _telemetry.startSession();
                              Navigator.push(
                                context,
                                MaterialPageRoute(builder: (_) => const CallingScreen()),
                              );
                            },
                            icon: const Icon(Icons.play_arrow_rounded, color: Colors.white, size: 20),
                            label: const Text(
                              'Start',
                              style: TextStyle(color: Colors.white, fontWeight: FontWeight.w700, fontSize: 15),
                            ),
                            style: ElevatedButton.styleFrom(
                              backgroundColor: isDark ? const Color(0xFF6366F1) : const Color(0xFF0F172A),
                              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
                              elevation: 0,
                            ),
                          ),
                        ),
                      ),
                      const SizedBox(width: 8),
                      // BREAK / RESUME button
                      Expanded(
                        flex: 2,
                        child: SizedBox(
                          height: 52,
                          child: OutlinedButton.icon(
                            onPressed: () {
                              final nextBreak = !isOnBreak;
                              _telemetry.setBreakState(nextBreak);
                              setState(() {});
                              ScaffoldMessenger.of(context).showSnackBar(
                                SnackBar(
                                  content: Text(nextBreak ? 'Break started — timer is running' : 'Break ended — back on shift'),
                                  backgroundColor: const Color(0xFF0F172A),
                                  duration: const Duration(seconds: 2),
                                ),
                              );
                            },
                            icon: Icon(
                              isOnBreak ? Icons.play_arrow_rounded : Icons.coffee_rounded,
                              color: const Color(0xFF7C3AED),
                              size: 16,
                            ),
                            label: Text(
                              isOnBreak ? 'Resume' : 'Break',
                              style: const TextStyle(color: Color(0xFF7C3AED), fontWeight: FontWeight.w700, fontSize: 13),
                            ),
                            style: OutlinedButton.styleFrom(
                              side: BorderSide(color: isDark ? const Color(0xFF4C1D95) : const Color(0xFFDDD6FE)),
                              backgroundColor: cardColor,
                              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
                              padding: const EdgeInsets.symmetric(horizontal: 8),
                            ),
                          ),
                        ),
                      ),
                      const SizedBox(width: 8),
                      // END button (2-tap logout)
                      Expanded(
                        flex: 2,
                        child: SizedBox(
                          height: 52,
                          child: OutlinedButton(
                            onPressed: () async {
                              if (!_endConfirmArmed) {
                                setState(() => _endConfirmArmed = true);
                                _endResetTimer?.cancel();
                                _endResetTimer = Timer(const Duration(seconds: 3), () {
                                  if (mounted) setState(() => _endConfirmArmed = false);
                                });
                                ScaffoldMessenger.of(context).showSnackBar(
                                  const SnackBar(
                                    content: Text('Tap End again to logout'),
                                    duration: Duration(seconds: 2),
                                  ),
                                );
                                return;
                              }
                              _endResetTimer?.cancel();
                              await _telemetry.stopSession();
                              await ApiService.logout();
                              if (mounted) {
                                Navigator.of(context).pushAndRemoveUntil(
                                  MaterialPageRoute(builder: (_) => const LoginScreen()),
                                  (route) => false,
                                );
                              }
                            },
                            style: OutlinedButton.styleFrom(
                              side: BorderSide(color: isDark ? const Color(0xFF7F1D1D) : const Color(0xFFFECACA)),
                              backgroundColor: _endConfirmArmed ? const Color(0xFFDC2626) : cardColor,
                              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
                            ),
                            child: Text(
                              _endConfirmArmed ? 'Confirm' : 'End',
                              style: TextStyle(
                                color: _endConfirmArmed ? Colors.white : const Color(0xFFDC2626),
                                fontWeight: FontWeight.w700,
                                fontSize: 14,
                              ),
                            ),
                          ),
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ),
        ),
        );
      },
    );
  }

  @override
  Widget build(BuildContext context) {
    final layout = ResponsiveLayout(context);
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final bgColor = isDark ? const Color(0xFF0A0B10) : const Color(0xFFF5F6FC);
    final cardColor = isDark ? const Color(0xFF12131A) : Colors.white;
    final textColor = isDark ? Colors.white : const Color(0xFF111827);

    return Scaffold(
      backgroundColor: isDark ? const Color(0xFF0A0B10) : const Color(0xFFF8FAFC),
      appBar: _currentTabIndex <= 1
          ? null
          : AppBar(
              backgroundColor: Colors.transparent,
              surfaceTintColor: Colors.transparent,
              elevation: 0,
              title: Text(
                _currentTabIndex == 2
                    ? 'Leads'
                    : (_showProfile ? 'My Profile' : 'Settings'),
                style: TextStyle(
                  fontWeight: FontWeight.w800,
                  color: textColor,
                  fontSize: 24,
                ),
              ),
              leading: _showProfile && _currentTabIndex == 3
                  ? IconButton(
                      icon: Icon(Icons.arrow_back_rounded, color: textColor),
                      tooltip: 'Back to Settings',
                      onPressed: () => setState(() => _showProfile = false),
                    )
                  : null,
              actions: _currentTabIndex == 2
                  ? [
                      IconButton(
                        icon: Icon(Icons.refresh_rounded, color: textColor),
                        tooltip: 'Refresh',
                        onPressed: _loadLeadManagerData,
                      ),
                      Padding(
                        padding: const EdgeInsets.only(right: 12),
                        child: ElevatedButton.icon(
                          onPressed: _showAddLeadDialog,
                          icon: const Icon(Icons.add_rounded, size: 18, color: Colors.white),
                          label: const Text('Add lead', style: TextStyle(color: Colors.white, fontWeight: FontWeight.w700, fontSize: 13)),
                          style: ElevatedButton.styleFrom(
                            backgroundColor: const Color(0xFF4F46E5),
                            elevation: 0,
                            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
                            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
                          ),
                        ),
                      ),
                    ]
                  : null,
            ),
      body: SafeArea(
        child: _buildActiveTab(layout, isDark),
      ),
      bottomNavigationBar: Container(
        decoration: BoxDecoration(
          color: isDark ? const Color(0xFF12131A) : Colors.white,
          border: Border(
            top: BorderSide(
              color: isDark ? const Color(0xFF222435) : const Color(0xFFE5E7EB),
              width: 1,
            ),
          ),
        ),
        child: BottomNavigationBar(
          currentIndex: _currentTabIndex,
          onTap: (index) {
            setState(() {
              _currentTabIndex = index;
              _showProfile = false;
            });
            if (index == 2) {
              _loadLeadManagerData();
            } else if (index == 3) {
              _loadProfileData();
            }
          },
          backgroundColor: Colors.transparent,
          elevation: 0,
          type: BottomNavigationBarType.fixed,
          selectedItemColor: const Color(0xFF6366F1),
          unselectedItemColor: isDark ? const Color(0xFF64748B) : const Color(0xFF94A3B8),
          selectedLabelStyle: const TextStyle(fontWeight: FontWeight.bold, fontSize: 11),
          unselectedLabelStyle: const TextStyle(fontWeight: FontWeight.normal, fontSize: 11),
          items: const [
            BottomNavigationBarItem(
              icon: Icon(Icons.dialpad_rounded),
              activeIcon: Icon(Icons.dialpad_rounded, color: Color(0xFF6366F1)),
              label: 'Calling Pad',
            ),
            BottomNavigationBarItem(
              icon: Icon(Icons.dashboard_rounded),
              activeIcon: Icon(Icons.dashboard_rounded, color: Color(0xFF6366F1)),
              label: 'Workspace',
            ),
            BottomNavigationBarItem(
              icon: Icon(Icons.people_alt_rounded),
              activeIcon: Icon(Icons.people_alt_rounded, color: Color(0xFF6366F1)),
              label: 'Lead Manager',
            ),
            BottomNavigationBarItem(
              icon: Icon(Icons.settings_rounded),
              activeIcon: Icon(Icons.settings_rounded, color: Color(0xFF6366F1)),
              label: 'Settings',
            ),
          ],
        ),
      ),
    );
  }




  Widget _buildTimerCard({
    required String title,
    required String value,
    required String target,
    required double? progress,
    required Color valueColor,
    required IconData icon,
    required BuildContext context,
  }) {
    final layout = ResponsiveLayout(context);
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final cardColor = isDark ? const Color(0xFF12131A) : Colors.white;
    final borderColor = isDark ? const Color(0xFF222435) : const Color(0xFFEEF2FF);

    return Container(
      decoration: BoxDecoration(
        color: cardColor,
        borderRadius: BorderRadius.circular(layout.cardRadius),
        border: Border.all(
          color: isDark ? borderColor : valueColor.withOpacity(0.12),
          width: 1,
        ),
        boxShadow: [
          BoxShadow(
            color: Colors.black.withOpacity(0.02),
            blurRadius: 8,
            offset: const Offset(0, 4),
          ),
        ],
      ),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(layout.cardRadius),
        child: Stack(
          children: [
            Positioned(
              left: 0,
              top: 0,
              bottom: 0,
              child: Container(
                width: 5,
                color: valueColor,
              ),
            ),
            Padding(
              padding: EdgeInsets.only(
                left: layout.scale(12.0, 16.0) + 5,
                right: layout.scale(12.0, 16.0),
                top: layout.scale(12.0, 16.0),
                bottom: layout.scale(12.0, 16.0),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Expanded(
                        child: Text(
                          title,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            color: isDark ? const Color(0xFF94A3B8) : const Color(0xFF64748B),
                            fontSize: layout.fontSizeHeading - 2,
                            fontWeight: FontWeight.bold,
                          ),
                         ),
                      ),
                      const SizedBox(width: 4),
                      Container(
                        padding: EdgeInsets.all(layout.scale(4.0, 6.0)),
                        decoration: BoxDecoration(
                          color: valueColor.withOpacity(0.08),
                          shape: BoxShape.circle,
                        ),
                        child: Icon(icon, color: valueColor, size: layout.scale(14.0, 16.0)),
                      ),
                    ],
                  ),
                  SizedBox(height: layout.scale(8.0, 12.0)),
                  FittedBox(
                    fit: BoxFit.scaleDown,
                    alignment: Alignment.centerLeft,
                    child: RichText(
                      text: TextSpan(
                        children: [
                          TextSpan(
                            text: value,
                            style: TextStyle(
                              color: valueColor,
                              fontSize: layout.scale(20.0, 24.0),
                              fontWeight: FontWeight.bold,
                            ),
                          ),
                          TextSpan(
                            text: ' / ',
                            style: TextStyle(
                              color: isDark ? const Color(0xFF64748B) : const Color(0xFF94A3B8),
                              fontSize: layout.scale(12.0, 14.0),
                              fontWeight: FontWeight.normal,
                            ),
                          ),
                          TextSpan(
                            text: target,
                            style: TextStyle(
                              color: isDark ? const Color(0xFF64748B) : const Color(0xFF94A3B8),
                              fontSize: layout.scale(12.0, 14.0),
                              fontWeight: FontWeight.normal,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                  SizedBox(height: layout.scale(8.0, 12.0)),
                  if (progress != null)
                    ClipRRect(
                      borderRadius: BorderRadius.circular(2),
                      child: LinearProgressIndicator(
                        value: progress.clamp(0.0, 1.0),
                        minHeight: 2,
                        backgroundColor: isDark ? const Color(0xFF1E293B) : const Color(0xFFEEF2FF),
                        valueColor: AlwaysStoppedAnimation<Color>(valueColor),
                      ),
                    ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildCallCounter({
    required String label,
    required int count,
    required int durationSeconds,
    required Color baseColor,
    required Color badgeBgColor,
    required IconData icon,
    required BuildContext context,
    required bool isDark,
  }) {
    final layout = ResponsiveLayout(context);
    final cardColor = isDark ? const Color(0xFF12131A) : Colors.white;

    return Container(
      padding: EdgeInsets.symmetric(
        vertical: layout.scale(10.0, 14.0),
        horizontal: layout.scale(8.0, 12.0),
      ),
      decoration: BoxDecoration(
        color: cardColor,
        borderRadius: BorderRadius.circular(layout.cardRadius),
        border: Border.all(
          color: baseColor.withOpacity(0.50),
          width: 1.5,
        ),
        boxShadow: [
          BoxShadow(
            color: Colors.black.withOpacity(0.01),
            blurRadius: 4,
            offset: const Offset(0, 2),
          ),
        ],
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          Container(
            padding: EdgeInsets.symmetric(
              horizontal: layout.scale(8.0, 10.0),
              vertical: layout.scale(4.0, 5.0),
            ),
            decoration: BoxDecoration(
              color: badgeBgColor,
              borderRadius: BorderRadius.circular(20),
            ),
            child: FittedBox(
              fit: BoxFit.scaleDown,
              child: Row(
                mainAxisSize: MainAxisSize.min,
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  Icon(
                    icon,
                    color: baseColor,
                    size: layout.scale(11.0, 14.0),
                  ),
                  SizedBox(width: layout.scale(4.0, 6.0)),
                  Text(
                    label,
                    style: TextStyle(
                      color: baseColor,
                      fontSize: layout.scale(9.0, 11.0),
                      fontWeight: FontWeight.bold,
                    ),
                  ),
                ],
              ),
            ),
          ),
          SizedBox(height: layout.scale(8.0, 12.0)),
          Text(
            count.toString(),
            style: TextStyle(
              color: baseColor,
              fontSize: layout.fontSizeLargeCount,
              fontWeight: FontWeight.bold,
            ),
          ),
          const SizedBox(height: 4),
          Text(
            'Duration: ${_formatTelemetryDuration(durationSeconds)}',
            style: TextStyle(
              color: baseColor.withOpacity(0.7),
              fontSize: layout.scale(10.0, 11.0),
              fontWeight: FontWeight.w600,
            ),
          ),
        ],
      ),
    );
  }

  String _formatTelemetryDuration(int seconds) {
    if (seconds <= 0) return '0s';
    final m = seconds ~/ 60;
    final s = seconds % 60;
    if (m > 0) {
      return '${m}m ${s}s';
    }
    return '${s}s';
  }
}
