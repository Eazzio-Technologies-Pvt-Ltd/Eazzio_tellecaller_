import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:intl/intl.dart';
import 'package:phone_state/phone_state.dart';
import 'package:permission_handler/permission_handler.dart';
import 'package:eazzio_telecaller/services/api_service.dart';
import 'package:eazzio_telecaller/services/call_service.dart';
import 'package:eazzio_telecaller/services/layout_service.dart';
import 'package:eazzio_telecaller/services/call_sync/phone_normalizer.dart';
import 'package:eazzio_telecaller/services/recording_service.dart';

class DirectCallScreen extends StatefulWidget {
  const DirectCallScreen({super.key});

  @override
  State<DirectCallScreen> createState() => _DirectCallScreenState();
}

class _DirectCallScreenState extends State<DirectCallScreen>
    with SingleTickerProviderStateMixin {
  final CallService _callService = CallService();
  final RecordingService _recordingService = RecordingService();
  late TabController _tabController;
  String? _recordedFilePath;

  // ── Dial pad state ──
  final TextEditingController _phoneController = TextEditingController();
  bool _isDialing = false;
  bool _isCallActive = false;
  bool _isSaving = false;
  bool _phonePermissionDenied = false;
  bool _callLogPermissionDenied = false;
  String? _permissionError;
  String? _pendingSaveRequestId;
  int _callDurationSeconds = 0;
  Timer? _callDurationTimer;
  int _callStartTimestamp = 0;
  StreamSubscription? _phoneStateSub;

  // ── Post-call feedback state ──
  bool _showPostCallForm = false;
  String _detectedCallStatus = 'Not Answered';
  final TextEditingController _customerNameController = TextEditingController();
  final TextEditingController _feedbackController = TextEditingController();
  String _callOutcome = 'Not Interested';
  DateTime? _followUpDate;

  // ── History state ──
  List<dynamic> _callHistory = [];
  Map<String, dynamic> _stats = {};
  bool _loadingHistory = false;
  String _historyFilter = 'today';
  String? _statusFilter;
  String? _outcomeFilter;
  DateTime? _rangeStart;
  DateTime? _rangeEnd;

  static const _callStatuses = ['Answered', 'Not Answered', 'Busy', 'Switched Off', 'Missed'];
  static const _callOutcomes = ['Interested', 'Not Interested', 'Follow-up Required', 'Converted'];

  @override
  void initState() {
    super.initState();
    _tabController = TabController(length: 2, vsync: this);
    _tabController.addListener(() {
      if (_tabController.index == 1) _loadHistory();
    });
    _initCallListener();
    _loadTodayStats();
  }

  @override
  void dispose() {
    _phoneStateSub?.cancel();
    _callDurationTimer?.cancel();
    _tabController.dispose();
    _phoneController.dispose();
    _customerNameController.dispose();
    _feedbackController.dispose();
    super.dispose();
  }

  Future<void> _initCallListener() async {
    var phoneGranted = false;
    try {
      final statuses = await [Permission.phone, Permission.microphone].request();
      final phone = statuses[Permission.phone];
      if (phone == null || !phone.isGranted) {
        if (mounted) setState(() => _phonePermissionDenied = true);
        return;
      }
      phoneGranted = true;
      if (mounted) {
        setState(() {
          _phonePermissionDenied = false;
          _permissionError = null;
        });
      }

      const channel = MethodChannel('com.eazzio.eazzio_telecaller/app_control');
      var hasCallLogPermission =
          await channel.invokeMethod<bool>('checkCallLogPermission') ?? false;
      if (!hasCallLogPermission) {
        hasCallLogPermission =
            await channel.invokeMethod<bool>('requestCallLogPermission') ?? false;
      }
      if (mounted) {
        setState(() => _callLogPermissionDenied = !hasCallLogPermission);
      }

      _callService.startListening();
      _phoneStateSub?.cancel();
      _phoneStateSub = _callService.callStateStream.listen((status) {
        if (status == PhoneStateStatus.CALL_STARTED) _onCallConnected();
        if (status == PhoneStateStatus.CALL_ENDED) _onCallDisconnected();
        if (status == PhoneStateStatus.NOTHING &&
            (_isCallActive ||
                (_isDialing &&
                    DateTime.now().millisecondsSinceEpoch - _callStartTimestamp > 2000))) {
          _onCallDisconnected();
        }
      });
    } on PlatformException catch (error) {
      debugPrint('Direct call permission setup error: ${error.code}');
      if (mounted) {
        setState(() {
          _permissionError = 'Unable to check call permissions. Open app settings to review them.';
          _phonePermissionDenied = !phoneGranted;
          _callLogPermissionDenied = phoneGranted;
        });
      }
    } on MissingPluginException catch (error) {
      debugPrint('Direct call permission plugin unavailable: ${error.message}');
      if (mounted) {
        setState(() {
          _permissionError = 'Call permission service is unavailable. Restart the app and try again.';
          _phonePermissionDenied = !phoneGranted;
          _callLogPermissionDenied = phoneGranted;
        });
      }
    }
  }

  void _onCallConnected() {
    if (_isCallActive || !mounted) return;
    setState(() { _isDialing = false; _isCallActive = true; });
    _callDurationTimer?.cancel();
    _callDurationTimer = Timer.periodic(const Duration(seconds: 1), (_) {
      if (mounted) setState(() => _callDurationSeconds++);
    });
  }

  Future<void> _onCallDisconnected() async {
    if (!_isCallActive && !_isDialing) return;
    _callDurationTimer?.cancel();

    // Stop call recording if active
    try {
      _recordedFilePath = await _recordingService.stopRecording();
    } catch (_) {}

    // Bring app to foreground
    try {
      const MethodChannel('com.eazzio.eazzio_telecaller/app_control')
          .invokeMethod('bringToForeground');
    } catch (_) {}

    // Auto-detect call outcome
    await _detectCallOutcome();

    if (!mounted) return;
    setState(() {
      _isCallActive = false;
      _isDialing = false;
      _showPostCallForm = true;
    });
  }

  Future<void> _detectCallOutcome() async {
    final phone = _phoneController.text.trim();
    try {
      const channel = MethodChannel('com.eazzio.eazzio_telecaller/app_control');
      for (int attempt = 1; attempt <= 6; attempt++) {
        await Future.delayed(Duration(milliseconds: attempt == 1 ? 1500 : 1000));
        if (!mounted) return;
        final dynamic logs = await channel.invokeMethod('getRecentCallLogs', {'limit': 20});
        if (logs is List) {
          for (final log in logs) {
            if (log is Map) {
              final int date = log['date'] ?? 0;
              if (date < _callStartTimestamp - 10000) continue;
              final String num = (log['number'] ?? '').replaceAll(RegExp(r'\D'), '');
              final String phoneClean = phone.replaceAll(RegExp(r'\D'), '');
              final bool match = num.isNotEmpty && phoneClean.isNotEmpty &&
                  (num.endsWith(phoneClean.length > 10 ? phoneClean.substring(phoneClean.length - 10) : phoneClean) ||
                   phoneClean.endsWith(num.length > 10 ? num.substring(num.length - 10) : num));
              if (match) {
                final int duration = log['duration'] ?? 0;
                final int type = log['type'] ?? 0;
                if (!mounted) return;
                setState(() {
                  _callDurationSeconds = duration;
                  if (type == 2 || type == 1) {
                    _detectedCallStatus = duration > 0 ? 'Answered' : 'Not Answered';
                  } else {
                    _detectedCallStatus = 'Missed';
                  }
                });
                return;
              }
            }
          }
        }
      }
    } catch (e) {
      print('DirectCall detect outcome error: $e');
    }
    if (!mounted) return;
    setState(() {
      _detectedCallStatus = _callDurationSeconds > 10 ? 'Answered' : 'Not Answered';
    });
  }

  Future<void> _dialNumber() async {
    final rawPhone = _phoneController.text.trim();
    final sanitized = normalizeDialablePhoneNumber(rawPhone);
    if (sanitized.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Enter a valid phone number with 7 to 15 digits.')));
      return;
    }

    var phonePermissionGranted = false;
    try {
      phonePermissionGranted = await Permission.phone.isGranted;
    } on PlatformException catch (error) {
      debugPrint('Phone permission status error: ${error.code}');
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Unable to verify Phone permission. Open app settings and try again.')),
        );
      }
      return;
    }

    if (_phonePermissionDenied || !phonePermissionGranted) {
      await _initCallListener();
      if (!mounted) return;
      if (_phonePermissionDenied) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: const Text('Phone permission is required to place calls.'),
            action: SnackBarAction(
              label: 'Settings',
              onPressed: () => openAppSettings(),
            ),
          ),
        );
        return;
      }
    }

    setState(() {
      _isDialing = true;
      _isCallActive = false;
      _callDurationSeconds = 0;
      _showPostCallForm = false;
      _detectedCallStatus = 'Not Answered';
      _customerNameController.clear();
      _feedbackController.clear();
      _callOutcome = 'Not Interested';
      _followUpDate = null;
    });
    _callStartTimestamp = DateTime.now().millisecondsSinceEpoch;
    _pendingSaveRequestId = ApiService.generateClientRequestId();
    _recordedFilePath = null;
    try {
      if (await Permission.microphone.isGranted) {
        await _recordingService.startRecording();
      }
    } catch (_) {}
    final launched = await _callService.dialNumber(sanitized);
    if (!launched) {
      try {
        await _recordingService.stopRecording();
      } catch (_) {}
      if (!mounted) return;
      setState(() => _isDialing = false);
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Could not open dialer. Please check Phone permission and SIM settings.')));
    }
  }

  Future<void> _saveFeedback() async {
    if (_isSaving) return;
    final phone = normalizeDialablePhoneNumber(_phoneController.text);
    if (phone.isEmpty) return;

    setState(() => _isSaving = true);
    final result = await ApiService.submitDirectCallLog(
      phoneNumber: phone,
      callStatus: _detectedCallStatus,
      callOutcome: _callOutcome,
      duration: _callDurationSeconds,
      customerName: _customerNameController.text.trim(),
      feedback: _feedbackController.text.trim(),
      followUpDate: _followUpDate?.toIso8601String(),
      recordingPath: _recordedFilePath,
      clientRequestId: _pendingSaveRequestId,
    );

    if (!mounted) return;
    setState(() => _isSaving = false);
    if (result['success'] == true) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('✅ Feedback saved & lead updated!'),
          backgroundColor: Color(0xFF10B981)));
      setState(() {
        _showPostCallForm = false;
        _phoneController.clear();
        _customerNameController.clear();
        _feedbackController.clear();
        _callOutcome = 'Not Interested';
        _followUpDate = null;
        _callDurationSeconds = 0;
        _pendingSaveRequestId = null;
      });
      _loadTodayStats();
    } else {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Error: ${result['error']}'), backgroundColor: Colors.red));
    }
  }

  Future<void> _loadTodayStats() async {
    final stats = await ApiService.fetchDirectCallStats();
    if (mounted) setState(() => _stats = stats);
  }

  Future<void> _loadHistory() async {
    setState(() => _loadingHistory = true);
    Map<String, dynamic> params = {};
    if (_historyFilter == 'today') {
      params['date'] = DateFormat('yyyy-MM-dd').format(DateTime.now());
    } else if (_historyFilter == 'range' && _rangeStart != null && _rangeEnd != null) {
      params['startDate'] = DateFormat('yyyy-MM-dd').format(_rangeStart!);
      params['endDate'] = DateFormat('yyyy-MM-dd').format(_rangeEnd!);
    }
    if (_statusFilter != null) params['callStatus'] = _statusFilter!;
    if (_outcomeFilter != null) params['callOutcome'] = _outcomeFilter!;

    final result = await ApiService.fetchDirectCallHistory(
      date: params['date'],
      startDate: params['startDate'],
      endDate: params['endDate'],
      callStatus: params['callStatus'],
      callOutcome: params['callOutcome'],
    );
    if (mounted) {
      setState(() {
        _callHistory = result['calls'] ?? [];
        _stats = result['stats'] ?? _stats;
        _loadingHistory = false;
      });
    }
  }

  Future<void> _pickFollowUpDate() async {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final picked = await showDatePicker(
      context: context,
      initialDate: DateTime.now().add(const Duration(days: 1)),
      firstDate: DateTime.now(),
      lastDate: DateTime.now().add(const Duration(days: 365)),
      builder: (ctx, child) => Theme(
        data: Theme.of(ctx).copyWith(
          colorScheme: isDark
              ? const ColorScheme.dark(primary: Color(0xFF6366F1), surface: Color(0xFF12131A))
              : const ColorScheme.light(primary: Color(0xFF6366F1)),
        ),
        child: child!,
      ),
    );
    if (picked != null) setState(() => _followUpDate = picked);
  }

  // ══════════════════════════════════════════════
  //  BUILD
  // ══════════════════════════════════════════════
  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final bgColor = isDark ? const Color(0xFF0A0B10) : const Color(0xFFF8FAFC);
    final cardColor = isDark ? const Color(0xFF12131A) : Colors.white;
    final textColor = isDark ? Colors.white : const Color(0xFF0F172A);

    return Scaffold(
      backgroundColor: bgColor,
      appBar: AppBar(
        backgroundColor: cardColor,
        surfaceTintColor: Colors.transparent,
        elevation: 0,
        title: Text('Direct Calling', style: TextStyle(color: textColor, fontWeight: FontWeight.w800, fontSize: 19)),
      ),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 4),
            child: Container(
              height: 44,
              padding: const EdgeInsets.all(4),
              decoration: BoxDecoration(
                color: isDark ? const Color(0xFF1E293B) : const Color(0xFFE2E8F0),
                borderRadius: BorderRadius.circular(14),
              ),
              child: TabBar(
                controller: _tabController,
                indicator: BoxDecoration(
                  color: cardColor,
                  borderRadius: BorderRadius.circular(10),
                  boxShadow: [BoxShadow(color: Colors.black.withOpacity(0.05), blurRadius: 4)],
                ),
                indicatorSize: TabBarIndicatorSize.tab,
                dividerColor: Colors.transparent,
                labelColor: textColor,
                unselectedLabelColor: isDark ? const Color(0xFF94A3B8) : const Color(0xFF64748B),
                labelStyle: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13),
                tabs: const [
                  Tab(text: 'Dial pad'),
                  Tab(text: 'Call history'),
                ],
              ),
            ),
          ),
          Expanded(
            child: TabBarView(
              controller: _tabController,
              children: [
                _buildDialPadTab(isDark, cardColor, textColor),
                _buildHistoryTab(isDark, cardColor, textColor),
              ],
            ),
          ),
        ],
      ),
    );
  }

  // ── DIAL PAD TAB ──
  Widget _buildDialPadTab(bool isDark, Color cardColor, Color textColor) {
    final layout = ResponsiveLayout(context);
    return SingleChildScrollView(
      padding: EdgeInsets.all(layout.scale(16, 20)),
      child: Column(
        children: [
          // Today stats
          _buildStatsRow(isDark, cardColor, textColor),
          SizedBox(height: layout.scale(18, 24)),

              if (_phonePermissionDenied || _callLogPermissionDenied || _permissionError != null)
                Container(
                  width: double.infinity,
                  margin: const EdgeInsets.only(bottom: 12),
                  padding: const EdgeInsets.all(12),
                  decoration: BoxDecoration(
                    color: const Color(0xFFFEF3C7),
                    borderRadius: BorderRadius.circular(12),
                    border: Border.all(color: const Color(0xFFF59E0B)),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        _permissionError ??
                            (_phonePermissionDenied
                                ? 'Phone permission is required to place calls.'
                                : 'Call log permission is off. Call outcomes may need to be corrected manually.'),
                        style: const TextStyle(color: Color(0xFF92400E), fontSize: 13),
                      ),
                      if (_phonePermissionDenied)
                        TextButton(
                          onPressed: () => openAppSettings(),
                          child: const Text('Open app settings'),
                        ),
                      if (_callLogPermissionDenied && !_phonePermissionDenied)
                        TextButton(
                          onPressed: _initCallListener,
                          child: const Text('Request call log permission'),
                        ),
                    ],
                  ),
                ),

              if (!_showPostCallForm) ...[
            _buildPhoneInput(isDark, cardColor, textColor),
            SizedBox(height: layout.scale(16, 20)),
            _buildDialPad(isDark, cardColor, textColor),
            SizedBox(height: layout.scale(20, 24)),
            _buildCallButton(isDark),
          ] else ...[
            _buildPostCallForm(isDark, cardColor, textColor),
          ],
        ],
      ),
    );
  }

  Widget _buildStatsRow(bool isDark, Color cardColor, Color textColor) {
    final subtextColor = isDark ? const Color(0xFF94A3B8) : const Color(0xFF64748B);
    final borderColor = isDark ? const Color(0xFF222435) : const Color(0xFFE2E8F0);
    final total = _stats['totalCalls'] ?? 0;
    final answered = _stats['answeredCalls'] ?? 0;
    final missed = _stats['missedCalls'] ?? 0;
    final newLeads = _stats['newLeads'] ?? 0;
    final followUps = _stats['followUps'] ?? 0;

    Widget stat(String label, String value, Color color) => Expanded(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(value, style: TextStyle(fontSize: 18, fontWeight: FontWeight.w800, color: color)),
          const SizedBox(height: 2),
          Text(label, textAlign: TextAlign.center, style: TextStyle(fontSize: 10.5, color: subtextColor, fontWeight: FontWeight.w500)),
        ],
      ),
    );

    return Container(
      padding: const EdgeInsets.symmetric(vertical: 12, horizontal: 8),
      decoration: BoxDecoration(
        color: cardColor,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: borderColor),
      ),
      child: Row(
        children: [
          stat('Calls', '$total', textColor),
          Container(width: 1, height: 26, color: borderColor),
          stat('Answered', '$answered', const Color(0xFF059669)),
          Container(width: 1, height: 26, color: borderColor),
          stat('Missed', '$missed', const Color(0xFFDC2626)),
          Container(width: 1, height: 26, color: borderColor),
          stat('New leads', '$newLeads', const Color(0xFF2563EB)),
          Container(width: 1, height: 26, color: borderColor),
          stat('Follow-ups', '$followUps', const Color(0xFFD97706)),
        ],
      ),
    );
  }

  Widget _buildPhoneInput(bool isDark, Color cardColor, Color textColor) {
    final subtextColor = isDark ? const Color(0xFF64748B) : const Color(0xFF94A3B8);

    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
      child: TextField(
        controller: _phoneController,
        keyboardType: TextInputType.phone,
        textAlign: TextAlign.center,
        style: TextStyle(fontSize: 28, fontWeight: FontWeight.w700, color: textColor, letterSpacing: 1.5),
        decoration: InputDecoration(
          hintText: 'Enter number',
          hintStyle: TextStyle(fontSize: 22, fontWeight: FontWeight.w500, color: subtextColor, letterSpacing: 0),
          border: InputBorder.none,
        ),
      ),
    );
  }

  Widget _buildDialPad(bool isDark, Color cardColor, Color textColor) {
    final keys = [
      ['1', ''], ['2', 'ABC'], ['3', 'DEF'],
      ['4', 'GHI'], ['5', 'JKL'], ['6', 'MNO'],
      ['7', 'PQRS'], ['8', 'TUV'], ['9', 'WXYZ'],
      ['*', ''], ['0', '+'], ['#', ''],
    ];

    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 14),
      child: GridView.count(
        crossAxisCount: 3,
        shrinkWrap: true,
        physics: const NeverScrollableScrollPhysics(),
        mainAxisSpacing: 12,
        crossAxisSpacing: 14,
        childAspectRatio: 1.35,
        children: keys.map((k) => _dialButton(k[0], k[1], isDark, cardColor, textColor)).toList(),
      ),
    );
  }

  Widget _dialButton(String digit, String letters, bool isDark, Color cardColor, Color textColor) {
    final subtextColor = isDark ? const Color(0xFF94A3B8) : const Color(0xFF64748B);
    final borderColor = isDark ? const Color(0xFF222435) : const Color(0xFFE2E8F0);

    return Material(
      color: cardColor,
      borderRadius: BorderRadius.circular(18),
      child: InkWell(
        borderRadius: BorderRadius.circular(18),
        onTap: () => setState(() {
          _phoneController.text += digit;
          _phoneController.selection = TextSelection.collapsed(offset: _phoneController.text.length);
        }),
        child: Container(
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(18),
            border: Border.all(color: borderColor.withOpacity(0.7)),
            boxShadow: [BoxShadow(color: Colors.black.withOpacity(0.025), blurRadius: 6, offset: const Offset(0, 2))],
          ),
          child: Column(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Text(digit, style: TextStyle(fontSize: 24, fontWeight: FontWeight.w600, color: textColor)),
              if (letters.isNotEmpty)
                Text(letters, style: TextStyle(fontSize: 9.5, color: subtextColor, letterSpacing: 1.2, fontWeight: FontWeight.w600)),
            ],
          ),
        ),
      ),
    );
  }

  Widget _buildCallButton(bool isDark) {
    final layout = ResponsiveLayout(context);
    final subtextColor = isDark ? const Color(0xFF94A3B8) : const Color(0xFF475569);

    if (_isDialing || _isCallActive) {
      return Column(children: [
        Container(
          width: 72, height: 72,
          decoration: BoxDecoration(color: const Color(0xFF10B981), shape: BoxShape.circle,
            boxShadow: [BoxShadow(color: const Color(0xFF10B981).withOpacity(0.4), blurRadius: 20)]),
          child: const Icon(Icons.call, color: Colors.white, size: 32),
        ),
        const SizedBox(height: 8),
        Text(_isDialing ? 'Dialing…' : 'On Call — ${_formatDuration(_callDurationSeconds)}',
          style: TextStyle(color: const Color(0xFF10B981), fontWeight: FontWeight.bold, fontSize: layout.scale(13, 14))),
        const SizedBox(height: 6),
        TextButton.icon(
          onPressed: _onCallDisconnected,
          icon: const Icon(Icons.call_end, size: 16, color: Colors.redAccent),
          label: const Text('End & Log Call', style: TextStyle(color: Colors.redAccent, fontSize: 12)),
        ),
      ]);
    }

    return Row(
      mainAxisAlignment: MainAxisAlignment.spaceEvenly,
      children: [
        // Left: Clear / Reset button
        InkWell(
          onTap: () => setState(() => _phoneController.clear()),
          borderRadius: BorderRadius.circular(24),
          child: Container(
            width: 48,
            height: 48,
            decoration: BoxDecoration(
              color: isDark ? const Color(0xFF1E1B4B) : const Color(0xFFEEF2FF),
              shape: BoxShape.circle,
            ),
            child: const Icon(Icons.person_add_alt_1_outlined, color: Color(0xFF6366F1), size: 22),
          ),
        ),
        // Center: Mint/Green Call Button
        GestureDetector(
          onTap: _dialNumber,
          child: Container(
            width: 72,
            height: 72,
            decoration: BoxDecoration(
              color: const Color(0xFF86CEB2),
              shape: BoxShape.circle,
              boxShadow: [BoxShadow(color: const Color(0xFF10B981).withOpacity(0.25), blurRadius: 16, offset: const Offset(0, 6))],
            ),
            child: const Icon(Icons.call, color: Colors.white, size: 32),
          ),
        ),
        // Right: Backspace button
        InkWell(
          onTap: () => setState(() {
            if (_phoneController.text.isNotEmpty) {
              _phoneController.text = _phoneController.text.substring(0, _phoneController.text.length - 1);
              _phoneController.selection = TextSelection.collapsed(offset: _phoneController.text.length);
            }
          }),
          onLongPress: () => setState(() => _phoneController.clear()),
          borderRadius: BorderRadius.circular(24),
          child: Container(
            width: 48,
            height: 48,
            alignment: Alignment.center,
            child: Icon(Icons.backspace_outlined, color: subtextColor, size: 22),
          ),
        ),
      ],
    );
  }

  // ── POST-CALL FORM ──
  Widget _buildPostCallForm(bool isDark, Color cardColor, Color textColor) {
    final layout = ResponsiveLayout(context);
    final subtextColor = isDark ? const Color(0xFF9CA3AF) : const Color(0xFF6B7280);
    final fillColor = isDark ? const Color(0xFF1E1F2A) : const Color(0xFFF3F4F6);

    InputDecoration field(String label, IconData icon) => InputDecoration(
      labelText: label,
      labelStyle: TextStyle(color: subtextColor, fontSize: 13),
      prefixIcon: Icon(icon, color: subtextColor, size: 20),
      filled: true, fillColor: fillColor,
      contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 14),
      border: OutlineInputBorder(borderRadius: BorderRadius.circular(10), borderSide: BorderSide(color: isDark ? const Color(0xFF2D2E3A) : const Color(0xFFE5E7EB))),
      enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(10), borderSide: BorderSide(color: isDark ? const Color(0xFF2D2E3A) : const Color(0xFFE5E7EB))),
      focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(10), borderSide: const BorderSide(color: Color(0xFF6366F1), width: 1.5)),
    );

    return Container(
      padding: EdgeInsets.all(layout.scale(16, 20)),
      decoration: BoxDecoration(
        color: cardColor,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: const Color(0xFF6366F1).withOpacity(0.3), width: 1.5),
        boxShadow: [BoxShadow(color: Colors.black.withOpacity(0.05), blurRadius: 12, offset: const Offset(0, 4))],
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(children: [
            const Icon(Icons.feedback_outlined, color: Color(0xFF6366F1), size: 22),
            const SizedBox(width: 8),
            Text('Post-Call Feedback', style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold, color: textColor)),
          ]),
          const SizedBox(height: 4),
          Text('Call ended · ${_formatDuration(_callDurationSeconds)}', style: TextStyle(fontSize: 12, color: subtextColor)),
          const SizedBox(height: 16),

          // Phone number (read-only)
          TextFormField(
            initialValue: _phoneController.text,
            readOnly: true,
            decoration: field('Phone Number', Icons.phone).copyWith(
              fillColor: isDark ? const Color(0xFF1A1B25) : const Color(0xFFEEF2FF)),
          ),
          const SizedBox(height: 10),

          // Customer name
          TextField(
            controller: _customerNameController,
            decoration: field('Customer Name (optional)', Icons.person_outline),
          ),
          const SizedBox(height: 10),

          // Call Status dropdown
          DropdownButtonFormField<String>(
            value: _callStatuses.contains(_detectedCallStatus) ? _detectedCallStatus : 'Not Answered',
            decoration: field('Call Status', Icons.info_outline),
            dropdownColor: cardColor,
            style: TextStyle(color: textColor, fontSize: 14),
            items: _callStatuses.map((s) => DropdownMenuItem(value: s, child: Text(s))).toList(),
            onChanged: (v) => setState(() => _detectedCallStatus = v!),
          ),
          const SizedBox(height: 10),

          // Feedback / Remarks
          TextField(
            controller: _feedbackController,
            maxLines: 3,
            decoration: field('Call Feedback / Remarks', Icons.note_outlined).copyWith(
              alignLabelWithHint: true),
          ),
          const SizedBox(height: 10),

          // Call Outcome dropdown
          DropdownButtonFormField<String>(
            value: _callOutcome,
            decoration: field('Call Outcome', Icons.assessment_outlined),
            dropdownColor: cardColor,
            style: TextStyle(color: textColor, fontSize: 14),
            items: _callOutcomes.map((o) => DropdownMenuItem(value: o, child: Text(o))).toList(),
            onChanged: (v) => setState(() => _callOutcome = v!),
          ),
          const SizedBox(height: 10),

          // Follow-up date
          GestureDetector(
            onTap: _pickFollowUpDate,
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 14),
              decoration: BoxDecoration(
                color: fillColor,
                borderRadius: BorderRadius.circular(10),
                border: Border.all(color: isDark ? const Color(0xFF2D2E3A) : const Color(0xFFE5E7EB)),
              ),
              child: Row(children: [
                Icon(Icons.calendar_today_outlined, color: subtextColor, size: 20),
                const SizedBox(width: 10),
                Text(
                  _followUpDate != null
                      ? 'Follow-up: ${DateFormat('dd MMM yyyy').format(_followUpDate!)}'
                      : 'Next Follow-up Date (optional)',
                  style: TextStyle(fontSize: 13, color: _followUpDate != null ? textColor : subtextColor),
                ),
                const Spacer(),
                if (_followUpDate != null)
                  GestureDetector(
                    onTap: () => setState(() => _followUpDate = null),
                    child: Icon(Icons.close, size: 16, color: subtextColor),
                  ),
              ]),
            ),
          ),
          const SizedBox(height: 20),

          // Save button
          SizedBox(
            width: double.infinity,
            child: ElevatedButton.icon(
              onPressed: _saveFeedback,
              icon: const Icon(Icons.save_outlined, color: Colors.white),
              label: const Text('Save Feedback', style: TextStyle(color: Colors.white, fontWeight: FontWeight.bold, fontSize: 15)),
              style: ElevatedButton.styleFrom(
                backgroundColor: const Color(0xFF6366F1),
                padding: const EdgeInsets.symmetric(vertical: 14),
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
                elevation: 0,
              ),
            ),
          ),
        ],
      ),
    );
  }

  // ── HISTORY TAB ──
  Widget _buildHistoryTab(bool isDark, Color cardColor, Color textColor) {
    final layout = ResponsiveLayout(context);
    final subtextColor = isDark ? const Color(0xFF9CA3AF) : const Color(0xFF6B7280);

    return Column(
      children: [
        // Filter bar
        Container(
          color: cardColor,
          padding: EdgeInsets.symmetric(horizontal: layout.scale(14, 18), vertical: 10),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                child: Row(children: [
                  _filterChip('Today', 'today', isDark),
                  const SizedBox(width: 8),
                  _filterChip('Date Range', 'range', isDark),
                  const SizedBox(width: 8),
                  _filterChip('Answered', 'status_Answered', isDark),
                  const SizedBox(width: 8),
                  _filterChip('Missed', 'status_Not Answered', isDark),
                  const SizedBox(width: 8),
                  _filterChip('Interested', 'outcome_Interested', isDark),
                  const SizedBox(width: 8),
                  _filterChip('Follow-up', 'outcome_Follow-up Required', isDark),
                ]),
              ),
            ],
          ),
        ),

        // List
        Expanded(
          child: _loadingHistory
              ? const Center(child: CircularProgressIndicator(color: Color(0xFF6366F1)))
              : _callHistory.isEmpty
                  ? Center(
                      child: Column(mainAxisSize: MainAxisSize.min, children: [
                        const Icon(Icons.phone_missed_outlined, size: 56, color: Color(0xFF6366F1)),
                        const SizedBox(height: 12),
                        Text('No direct calls found', style: TextStyle(color: subtextColor, fontSize: 15)),
                        const SizedBox(height: 6),
                        TextButton.icon(
                          onPressed: _loadHistory,
                          icon: const Icon(Icons.refresh, color: Color(0xFF6366F1)),
                          label: const Text('Reload', style: TextStyle(color: Color(0xFF6366F1))),
                        ),
                      ]),
                    )
                  : RefreshIndicator(
                      color: const Color(0xFF6366F1),
                      onRefresh: _loadHistory,
                      child: ListView.builder(
                        padding: EdgeInsets.all(layout.scale(12, 16)),
                        itemCount: _callHistory.length,
                        itemBuilder: (ctx, i) => _buildHistoryCard(_callHistory[i], isDark, cardColor, textColor, subtextColor),
                      ),
                    ),
        ),
      ],
    );
  }

  Widget _filterChip(String label, String value, bool isDark) {
    bool isActive = false;
    if (value == _historyFilter) isActive = true;
    if (value.startsWith('status_') && _statusFilter == value.substring(7)) isActive = true;
    if (value.startsWith('outcome_') && _outcomeFilter == value.substring(8)) isActive = true;

    return GestureDetector(
      onTap: () async {
        if (value.startsWith('status_')) {
          setState(() {
            _statusFilter = (_statusFilter == value.substring(7)) ? null : value.substring(7);
          });
        } else if (value.startsWith('outcome_')) {
          setState(() {
            _outcomeFilter = (_outcomeFilter == value.substring(8)) ? null : value.substring(8);
          });
        } else if (value == 'range') {
          final now = DateTime.now();
          final picked = await showDateRangePicker(
            context: context,
            firstDate: DateTime(now.year, now.month - 3),
            lastDate: now,
            initialDateRange: DateTimeRange(
              start: now.subtract(const Duration(days: 7)),
              end: now,
            ),
          );
          if (picked != null) {
            setState(() {
              _rangeStart = picked.start;
              _rangeEnd = picked.end;
              _historyFilter = 'range';
            });
          }
        } else {
          setState(() { _historyFilter = value; _statusFilter = null; _outcomeFilter = null; });
        }
        _loadHistory();
      },
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
        decoration: BoxDecoration(
          color: isActive ? const Color(0xFF6366F1) : (isDark ? const Color(0xFF1E1F2A) : const Color(0xFFEEF2FF)),
          borderRadius: BorderRadius.circular(20),
          border: Border.all(color: isActive ? const Color(0xFF6366F1) : (isDark ? const Color(0xFF2D2E3A) : const Color(0xFFC7D2FE))),
        ),
        child: Text(label,
          style: TextStyle(
            fontSize: 12, fontWeight: FontWeight.w600,
            color: isActive ? Colors.white : (isDark ? const Color(0xFF818CF8) : const Color(0xFF4F46E5)),
          )),
      ),
    );
  }

  Widget _buildHistoryCard(dynamic call, bool isDark, Color cardColor, Color textColor, Color subtextColor) {
    final layout = ResponsiveLayout(context);
    final String status = call['call_status'] ?? 'Unknown';
    final String outcome = call['call_outcome'] ?? '';
    final String name = call['customer_name'] ?? call['phone_number'] ?? '';
    final String phone = call['phone_number'] ?? '';
    final String feedback = call['feedback'] ?? '';
    final String? followUp = call['follow_up_date'];
    final String calledAt = call['called_at'] ?? '';

    Color statusColor;
    switch (status.toLowerCase()) {
      case 'answered': statusColor = const Color(0xFF10B981); break;
      case 'busy': statusColor = const Color(0xFFF59E0B); break;
      case 'switched off': statusColor = const Color(0xFF9CA3AF); break;
      default: statusColor = const Color(0xFFEF4444);
    }

    Color outcomeColor;
    switch (outcome.toLowerCase()) {
      case 'interested': outcomeColor = const Color(0xFF10B981); break;
      case 'converted': outcomeColor = const Color(0xFF6366F1); break;
      case 'follow-up required': outcomeColor = const Color(0xFFF59E0B); break;
      default: outcomeColor = const Color(0xFFEF4444);
    }

    String formattedDate = calledAt;
    try {
      final dt = DateTime.parse(calledAt).toLocal();
      formattedDate = DateFormat('dd MMM yyyy, hh:mm a').format(dt);
    } catch (_) {}

    return Container(
      margin: const EdgeInsets.only(bottom: 10),
      padding: EdgeInsets.all(layout.scale(12, 14)),
      decoration: BoxDecoration(
        color: cardColor,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: isDark ? const Color(0xFF2D2E3A) : const Color(0xFFE5E7EB)),
        boxShadow: [BoxShadow(color: Colors.black.withOpacity(0.03), blurRadius: 6, offset: const Offset(0, 2))],
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(children: [
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(name, style: TextStyle(fontSize: layout.scale(14, 15), fontWeight: FontWeight.bold, color: textColor)),
                Text(phone, style: TextStyle(fontSize: 12, color: subtextColor)),
              ]),
            ),
            Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                decoration: BoxDecoration(color: statusColor.withOpacity(0.1), borderRadius: BorderRadius.circular(8), border: Border.all(color: statusColor.withOpacity(0.4))),
                child: Text(status, style: TextStyle(fontSize: 11, fontWeight: FontWeight.bold, color: statusColor)),
              ),
              if (outcome.isNotEmpty) ...[
                const SizedBox(height: 4),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                  decoration: BoxDecoration(color: outcomeColor.withOpacity(0.1), borderRadius: BorderRadius.circular(8), border: Border.all(color: outcomeColor.withOpacity(0.4))),
                  child: Text(outcome, style: TextStyle(fontSize: 11, fontWeight: FontWeight.bold, color: outcomeColor)),
                ),
              ],
            ]),
          ]),
          const SizedBox(height: 6),
          Row(children: [
            Icon(Icons.access_time_outlined, size: 13, color: subtextColor),
            const SizedBox(width: 4),
            Text(formattedDate, style: TextStyle(fontSize: 11, color: subtextColor)),
          ]),
          if (feedback.isNotEmpty) ...[
            const SizedBox(height: 4),
            Text(feedback, style: TextStyle(fontSize: 12, color: subtextColor), maxLines: 2, overflow: TextOverflow.ellipsis),
          ],
          if (followUp != null) ...[
            const SizedBox(height: 4),
            Row(children: [
              const Icon(Icons.calendar_month_outlined, size: 13, color: Color(0xFFF59E0B)),
              const SizedBox(width: 4),
              Text('Follow-up: ${_formatDate(followUp)}',
                style: const TextStyle(fontSize: 11, color: Color(0xFFF59E0B), fontWeight: FontWeight.w500)),
            ]),
          ],
        ],
      ),
    );
  }

  String _formatDuration(int seconds) {
    final m = seconds ~/ 60;
    final s = seconds % 60;
    return '${m.toString().padLeft(2, '0')}:${s.toString().padLeft(2, '0')}';
  }

  String _formatDate(String dateStr) {
    try {
      final dt = DateTime.parse(dateStr).toLocal();
      return DateFormat('dd MMM yyyy').format(dt);
    } catch (_) {
      return dateStr;
    }
  }
}
