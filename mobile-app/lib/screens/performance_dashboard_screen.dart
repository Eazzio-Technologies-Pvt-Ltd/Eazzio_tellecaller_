import 'dart:io';
import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'package:eazzio_telecaller/services/api_service.dart';
import 'package:eazzio_telecaller/services/work_time_tracker.dart';
import 'package:eazzio_telecaller/screens/tracking_onboarding_screen.dart';

class PerformanceDashboardScreen extends StatefulWidget {
  const PerformanceDashboardScreen({super.key});

  @override
  State<PerformanceDashboardScreen> createState() => _PerformanceDashboardScreenState();
}

class _PerformanceDashboardScreenState extends State<PerformanceDashboardScreen> with WidgetsBindingObserver {
  String _range = 'today';
  DateTimeRange? _customRange;
  bool _loading = true;
  bool _syncing = false;
  String? _loadError;
  Map<String, dynamic>? _data;
  Map<String, dynamic> _perms = {};

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _loadAll();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      _refreshPermissions();
    }
  }

  Future<void> _refreshPermissions() async {
    try {
      final perms = await WorkTimeTracker.instance.checkPermissionsStatus();
      if (mounted) setState(() => _perms = perms);
    } catch (error) {
      debugPrint('[PerformanceDashboard] Permission check failed: $error');
    }
  }

  Future<void> _loadAll() async {
    if (!mounted) return;
    setState(() => _loading = true);
    try {
      String? fromStr;
      String? toStr;
      if (_range == 'custom' && _customRange != null) {
        fromStr = DateFormat('yyyy-MM-dd').format(_customRange!.start);
        toStr = DateFormat('yyyy-MM-dd').format(_customRange!.end);
      }

      final results = await Future.wait<dynamic>([
        ApiService.fetchTelecallerPerformance(
          range: _range,
          from: fromStr,
          to: toStr,
        ).timeout(const Duration(seconds: 30)),
        WorkTimeTracker.instance.checkPermissionsStatus().timeout(
          const Duration(seconds: 10),
          onTimeout: () => <String, dynamic>{},
        ),
      ]);
      final res = results[0] as Map<String, dynamic>?;
      final perms = results[1] as Map<String, dynamic>;
      if (mounted) {
        setState(() {
          _perms = perms;
          _data = res;
          _loadError = res == null
              ? 'Performance data could not be loaded. Check your connection and try again.'
              : null;
        });
      }
    } catch (error) {
      debugPrint('[PerformanceDashboard] Failed to load dashboard: $error');
      if (mounted) {
        setState(() {
          _loadError = 'Performance data could not be loaded. Check your connection and try again.';
        });
      }
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _syncNow() async {
    setState(() => _syncing = true);
    try {
      await WorkTimeTracker.instance.syncNow();
      await _loadAll();
    } catch (error) {
      debugPrint('[PerformanceDashboard] Sync failed: $error');
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Sync failed. Please try again.')),
        );
      }
    } finally {
      if (mounted) setState(() => _syncing = false);
    }
  }

  Future<void> _showRecordSaleDialog() async {
    final amountCtrl = TextEditingController();
    final notesCtrl = TextEditingController();
    final saved = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Record Sale'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            TextField(
              controller: amountCtrl,
              keyboardType: TextInputType.number,
              decoration: const InputDecoration(labelText: 'Deal Amount (optional)'),
            ),
            TextField(
              controller: notesCtrl,
              decoration: const InputDecoration(labelText: 'Notes / Customer'),
            ),
          ],
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          ElevatedButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Save'),
          ),
        ],
      ),
    );
    if (saved == true) {
      final res = await ApiService.recordSale(
        amount: double.tryParse(amountCtrl.text.trim()) ?? 0,
        notes: notesCtrl.text.trim(),
      );
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(res['success'] == true ? 'Sale recorded!' : (res['error'] ?? 'Failed'))),
        );
        await _loadAll();
      }
    }
  }

  String _formatDuration(int seconds) {
    if (seconds <= 0) return '0m';
    final h = seconds ~/ 3600;
    final m = (seconds % 3600) ~/ 60;
    if (h > 0) return '${h}h ${m}m';
    final s = seconds % 60;
    return m > 0 ? '${m}m ${s}s' : '${s}s';
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final summary = (_data?['summary'] as Map<String, dynamic>?) ?? {};
    final trend = (_data?['trend'] as List<dynamic>?) ?? [];
    final salesList = (_data?['salesList'] as List<dynamic>?) ?? [];
    final lastSyncedAt = _data?['lastSyncedAt']?.toString();

    final int workingSec = (summary['workingSeconds'] as num?)?.toInt() ?? 0;
    final int callingSec = (summary['callingSeconds'] as num?)?.toInt() ?? 0;
    final int totalCalls = (summary['totalCalls'] as num?)?.toInt() ?? 0;
    final int connectedCalls = (summary['connectedCalls'] as num?)?.toInt() ?? 0;
    final int notConnectedCalls = (summary['notConnectedCalls'] as num?)?.toInt() ?? 0;
    final int avgDurSec = (summary['avgCallDurationSeconds'] as num?)?.toInt() ?? 0;
    final num effPct = (summary['callingEfficiencyPct'] as num?) ?? 0;
    final num utilPct = (summary['talkTimeUtilisationPct'] as num?) ?? 0;
    final String salesDisplay = (summary['salesDisplay'] ?? '0 / 0').toString();
    final num salesSharePct = (summary['salesSharePct'] as num?) ?? 0;
    final num convPct = (summary['conversionPct'] as num?) ?? 0;

    final List<String> missingList = [];
    if (Platform.isAndroid) {
      if (_perms['usageAccess'] != true) missingList.add('Usage Access');
      if (_perms['callLog'] != true) missingList.add('Call Log');
    }
    final bool missingPerms = missingList.isNotEmpty;

    return Scaffold(
      appBar: AppBar(
        title: const Text('My Performance'),
        actions: [
          IconButton(
            icon: _syncing
                ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
                : const Icon(Icons.sync),
            tooltip: 'Sync Now',
            onPressed: _syncing ? null : _syncNow,
          ),
          IconButton(
            icon: const Icon(Icons.security),
            tooltip: 'Tracking Permissions',
            onPressed: () async {
              await Navigator.push(
                context,
                MaterialPageRoute(builder: (_) => const TrackingOnboardingScreen()),
              );
              await _loadAll();
            },
          ),
        ],
      ),
      floatingActionButton: FloatingActionButton.extended(
        onPressed: _showRecordSaleDialog,
        icon: const Icon(Icons.add_shopping_cart),
        label: const Text('Record Sale'),
      ),
      body: RefreshIndicator(
        onRefresh: _loadAll,
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            if (Platform.isIOS)
              Container(
                margin: const EdgeInsets.only(bottom: 12),
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: Colors.amber.withOpacity(0.15),
                  borderRadius: BorderRadius.circular(10),
                ),
                child: const Text(
                  'Call Sync: Not available on iOS. Only in-app working time is tracked.',
                  style: TextStyle(fontSize: 13),
                ),
              ),

            if (missingPerms)
              InkWell(
                onTap: () async {
                  await Navigator.push(
                    context,
                    MaterialPageRoute(builder: (_) => const TrackingOnboardingScreen()),
                  );
                  await _loadAll();
                },
                child: Container(
                  margin: const EdgeInsets.only(bottom: 12),
                  padding: const EdgeInsets.all(12),
                  decoration: BoxDecoration(
                    color: Colors.orange.withOpacity(0.15),
                    borderRadius: BorderRadius.circular(10),
                    border: Border.all(color: Colors.orange),
                  ),
                  child: Row(
                    children: [
                      const Icon(Icons.warning_amber_rounded, color: Colors.orange),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Text(
                          'Missing: ${missingList.join(', ')}. Data may be marked incomplete. Tap to configure.',
                          style: const TextStyle(fontSize: 12.5),
                        ),
                      ),
                    ],
                  ),
                ),
              ),

            // Filter Chips
            SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: Row(
                children: [
                  for (final entry in const {
                    'today': 'Today',
                    'yesterday': 'Yesterday',
                    'week': 'This Week',
                    'month': 'This Month',
                    'custom': 'Custom',
                  }.entries)
                    Padding(
                      padding: const EdgeInsets.only(right: 8),
                      child: ChoiceChip(
                        label: Text(entry.value),
                        selected: _range == entry.key,
                        onSelected: (_) async {
                          if (entry.key == 'custom') {
                            final picked = await showDateRangePicker(
                              context: context,
                              firstDate: DateTime.now().subtract(const Duration(days: 365)),
                              lastDate: DateTime.now(),
                            );
                            if (picked != null) {
                              _customRange = picked;
                              _range = 'custom';
                              await _loadAll();
                            }
                          } else {
                            _range = entry.key;
                            await _loadAll();
                          }
                        },
                      ),
                    ),
                ],
              ),
            ),
            const SizedBox(height: 12),

            if (_loading)
              const Padding(
                padding: EdgeInsets.all(32),
                child: Center(child: CircularProgressIndicator()),
              )
            else if (_loadError != null)
              Padding(
                padding: const EdgeInsets.all(24),
                child: Column(
                  children: [
                    const Icon(Icons.cloud_off_outlined, size: 40, color: Colors.grey),
                    const SizedBox(height: 12),
                    Text(_loadError!, textAlign: TextAlign.center),
                    const SizedBox(height: 12),
                    OutlinedButton.icon(
                      onPressed: _loadAll,
                      icon: const Icon(Icons.refresh),
                      label: const Text('Try again'),
                    ),
                  ],
                ),
              )
            else ...[
              GridView.count(
                crossAxisCount: 2,
                shrinkWrap: true,
                physics: const NeverScrollableScrollPhysics(),
                mainAxisSpacing: 10,
                crossAxisSpacing: 10,
                childAspectRatio: 1.55,
                children: [
                  _kpiCard(isDark, 'Total Working Time', _formatDuration(workingSec), Icons.work_history),
                  _kpiCard(isDark, 'Calling Time', _formatDuration(callingSec), Icons.phone_in_talk),
                  _kpiCard(isDark, 'Total / Connected', '$totalCalls / $connectedCalls', Icons.call),
                  _kpiCard(isDark, 'Not Connected', '$notConnectedCalls', Icons.call_missed_outgoing),
                  _kpiCard(isDark, 'Avg Call Duration', connectedCalls > 0 ? _formatDuration(avgDurSec) : '-', Icons.timer),
                  _kpiCard(isDark, 'Calling Efficiency', totalCalls > 0 ? '$effPct%' : '-', Icons.speed),
                  _kpiCard(isDark, 'Talk Time Utilisation', workingSec > 0 ? '$utilPct%' : '-', Icons.pie_chart),
                  _kpiCard(isDark, 'Sales / Team Sales', '$salesDisplay ($salesSharePct%)', Icons.trending_up),
                  _kpiCard(isDark, 'Conversion %', connectedCalls > 0 ? '$convPct%' : '-', Icons.verified),
                ],
              ),
              const SizedBox(height: 16),

              // Daily Trend Chart
              Container(
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(
                  color: isDark ? const Color(0xFF151822) : Colors.white,
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(color: Colors.grey.withOpacity(0.25)),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Text('Daily Trend (Calls & Sales)', style: TextStyle(fontWeight: FontWeight.bold)),
                    const SizedBox(height: 12),
                    if (trend.isEmpty)
                      const Text('No synced activity in this period.', style: TextStyle(color: Colors.grey))
                    else
                      SizedBox(
                        height: 140,
                        child: Row(
                          crossAxisAlignment: CrossAxisAlignment.end,
                          children: trend.map((item) {
                            final t = item as Map<String, dynamic>;
                            final calls = (t['totalCalls'] as num?)?.toInt() ?? 0;
                            final sales = (t['salesCount'] as num?)?.toInt() ?? 0;
                            final maxCalls = trend.fold<int>(
                              1,
                              (mx, e) => ((e['totalCalls'] as num?)?.toInt() ?? 0) > mx
                                  ? ((e['totalCalls'] as num?)?.toInt() ?? 0)
                                  : mx,
                            );
                            final barH = (calls / maxCalls) * 90;
                            final label = (t['date'] ?? '').toString().split('-').last;
                            return Expanded(
                              child: Column(
                                mainAxisAlignment: MainAxisAlignment.end,
                                children: [
                                  Text('$calls', style: const TextStyle(fontSize: 10)),
                                  const SizedBox(height: 4),
                                  Container(
                                    height: barH < 4 && calls > 0 ? 4 : barH,
                                    width: 16,
                                    decoration: BoxDecoration(
                                      color: Colors.blueAccent,
                                      borderRadius: BorderRadius.circular(4),
                                    ),
                                  ),
                                  const SizedBox(height: 4),
                                  Text(label, style: const TextStyle(fontSize: 10, color: Colors.grey)),
                                  Text('${sales}s', style: const TextStyle(fontSize: 9, color: Colors.green)),
                                ],
                              ),
                            );
                          }).toList(),
                        ),
                      ),
                  ],
                ),
              ),
              const SizedBox(height: 16),

              // Sales Details with Time
              Container(
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(
                  color: isDark ? const Color(0xFF151822) : Colors.white,
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(color: Colors.grey.withOpacity(0.25)),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Text('Sales Details', style: TextStyle(fontWeight: FontWeight.bold)),
                    const SizedBox(height: 8),
                    if (salesList.isEmpty)
                      const Text('No sales recorded in this period.', style: TextStyle(color: Colors.grey))
                    else
                      ...salesList.map((s) {
                        final sale = s as Map<String, dynamic>;
                        final status = (sale['status'] ?? 'pending').toString();
                        final soldAtRaw = sale['sold_at']?.toString();
                        final soldTime = soldAtRaw != null
                            ? DateFormat('dd MMM, hh:mm a').format(DateTime.parse(soldAtRaw).toLocal())
                            : '-';
                        final Color statusColor = status == 'approved'
                            ? Colors.green
                            : (status == 'rejected' ? Colors.redAccent : Colors.orange);
                        return ListTile(
                          dense: true,
                          contentPadding: EdgeInsets.zero,
                          title: Text('₹${sale['amount'] ?? 0} • ${(sale['notes'] ?? '').toString().isNotEmpty ? sale['notes'] : 'Sale'}'),
                          subtitle: Text('Time: $soldTime'),
                          trailing: Container(
                            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                            decoration: BoxDecoration(
                              color: statusColor.withOpacity(0.15),
                              borderRadius: BorderRadius.circular(8),
                            ),
                            child: Text(status.toUpperCase(), style: TextStyle(fontSize: 10, fontWeight: FontWeight.bold, color: statusColor)),
                          ),
                        );
                      }),
                  ],
                ),
              ),
              const SizedBox(height: 12),
              Text(
                'Last synced at: ${lastSyncedAt != null ? DateFormat('dd MMM, hh:mm a').format(DateTime.parse(lastSyncedAt).toLocal()) : 'Never'}',
                textAlign: TextAlign.center,
                style: const TextStyle(fontSize: 12, color: Colors.grey),
              ),
              const SizedBox(height: 60),
            ],
          ],
        ),
      ),
    );
  }

  Widget _kpiCard(bool isDark, String title, String value, IconData icon) {
    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: isDark ? const Color(0xFF151822) : Colors.white,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: Colors.grey.withOpacity(0.2)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          Row(
            children: [
              Icon(icon, size: 16, color: Colors.blueAccent),
              const SizedBox(width: 6),
              Expanded(
                child: Text(title, style: const TextStyle(fontSize: 12, color: Colors.grey), overflow: TextOverflow.ellipsis),
              ),
            ],
          ),
          Text(value, style: const TextStyle(fontSize: 17, fontWeight: FontWeight.bold)),
        ],
      ),
    );
  }
}
