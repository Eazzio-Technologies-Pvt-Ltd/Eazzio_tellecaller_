import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'package:eazzio_telecaller/services/api_service.dart';

class SalaryTargetsScreen extends StatefulWidget {
  const SalaryTargetsScreen({super.key});

  @override
  State<SalaryTargetsScreen> createState() => _SalaryTargetsScreenState();
}

class _SalaryTargetsScreenState extends State<SalaryTargetsScreen> {
  bool _loading = true;
  Map<String, dynamic>? _data;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _loading = true);
    final res = await ApiService.fetchMySalaryAndTargets();
    if (mounted) {
      setState(() {
        _data = res;
        _loading = false;
      });
    }
  }

  String _fmtMoney(dynamic v) {
    final num n = num.tryParse(v?.toString() ?? '0') ?? 0;
    return '₹${n.toStringAsFixed(2)}';
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final assigned = _data?['assigned'] == true;
    final current = _data?['current'] as Map<String, dynamic>?;
    final history = (_data?['history'] as List<dynamic>?) ?? [];

    return Scaffold(
      appBar: AppBar(title: const Text('My Salary & Targets')),
      body: RefreshIndicator(
        onRefresh: _load,
        child: _loading
            ? const Center(child: CircularProgressIndicator())
            : ListView(
                padding: const EdgeInsets.all(16),
                children: [
                  if (!assigned || current == null)
                    Container(
                      padding: const EdgeInsets.all(20),
                      decoration: BoxDecoration(
                        color: isDark ? const Color(0xFF151822) : Colors.white,
                        borderRadius: BorderRadius.circular(14),
                        border: Border.all(color: Colors.grey.withOpacity(0.25)),
                      ),
                      child: const Column(
                        children: [
                          Icon(Icons.account_balance_wallet_outlined, size: 42, color: Colors.blueAccent),
                          SizedBox(height: 10),
                          Text('No Salary Plan Assigned Yet', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16)),
                          SizedBox(height: 6),
                          Text(
                            'Your administrator has not assigned a monthly salary & target plan to your account for this month.',
                            textAlign: TextAlign.center,
                            style: TextStyle(color: Colors.grey, fontSize: 13),
                          ),
                        ],
                      ),
                    )
                  else ...[
                    _buildSummaryCard(isDark, current),
                    const SizedBox(height: 14),
                    _buildTargetsProgress(isDark, current),
                    const SizedBox(height: 14),
                    _buildBreakdown(isDark, current),
                  ],
                  if (history.isNotEmpty) ...[
                    const SizedBox(height: 16),
                    const Text('Salary History', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16)),
                    const SizedBox(height: 8),
                    ...history.map((h) {
                      final item = h as Map<String, dynamic>;
                      return Card(
                        color: isDark ? const Color(0xFF151822) : Colors.white,
                        child: ListTile(
                          title: Text('${item['month']} • ${_fmtMoney(item['total_payable'])}'),
                          subtitle: Text(
                            'Status: ${(item['status'] ?? '').toString().toUpperCase()}'
                            '${item['payment_reference'] != null ? ' • Ref: ${item['payment_reference']}' : ''}',
                          ),
                          trailing: Text(_fmtMoney(item['incentive_amount']), style: const TextStyle(color: Colors.green)),
                        ),
                      );
                    }),
                  ],
                ],
              ),
      ),
    );
  }

  Widget _buildSummaryCard(bool isDark, Map<String, dynamic> c) {
    final isEst = c['isEstimated'] == true;
    final status = (c['status'] ?? 'estimated').toString().toUpperCase();
    final snap = (c['plan_snapshot'] as Map<String, dynamic>?) ?? {};
    final lastSync = c['last_synced_at']?.toString();

    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: isDark ? const Color(0xFF151822) : Colors.white,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: Colors.blueAccent.withOpacity(0.35)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Text('${snap['name'] ?? 'Salary Plan'} (${c['month']})', style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 15)),
              Chip(label: Text(isEst ? 'ESTIMATED ($status)' : status, style: const TextStyle(fontSize: 10))),
            ],
          ),
          const SizedBox(height: 8),
          Text(
            '${isEst ? 'Estimated Total: ' : 'Total Payable: '}${_fmtMoney(c['total_payable'])}',
            style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w800, color: Colors.blueAccent),
          ),
          const SizedBox(height: 8),
          Text('Base Salary: ${_fmtMoney(snap['base_salary'])}  •  ${isEst ? 'Est. Base' : 'Base'}: ${_fmtMoney(c['base_payable'])}'),
          Text('${isEst ? 'Est. Incentive' : 'Incentive'}: ${_fmtMoney(c['incentive_amount'])}  •  Adjustment: ${_fmtMoney(c['adjustment_amount'])}'),
          if (c['data_incomplete'] == true)
            const Padding(
              padding: EdgeInsets.only(top: 6),
              child: Text('Note: Some tracking permissions were off — month marked Data Incomplete.', style: TextStyle(color: Colors.orange, fontSize: 12)),
            ),
          const SizedBox(height: 6),
          Text(
            'Last synced: ${lastSync != null ? DateFormat('dd MMM, hh:mm a').format(DateTime.parse(lastSync).toLocal()) : 'Never'}',
            style: const TextStyle(fontSize: 11, color: Colors.grey),
          ),
        ],
      ),
    );
  }

  Widget _buildTargetsProgress(bool isDark, Map<String, dynamic> c) {
    final breakdown = (c['breakdown_json'] as Map<String, dynamic>?) ?? {};
    final metrics = (breakdown['metrics'] as List<dynamic>?) ?? [];
    final usedMetrics = metrics.where((m) => (m as Map)['used'] == true).toList();

    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: isDark ? const Color(0xFF151822) : Colors.white,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: Colors.grey.withOpacity(0.25)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text('Monthly Targets (${c['achievement_pct']}% Achieved)', style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 15)),
          const SizedBox(height: 10),
          if (usedMetrics.isEmpty)
            const Text('No numeric targets configured for this plan.', style: TextStyle(color: Colors.grey))
          else
            ...usedMetrics.map((m) {
              final item = m as Map<String, dynamic>;
              final num actual = num.tryParse(item['actual']?.toString() ?? '0') ?? 0;
              final num target = num.tryParse(item['target']?.toString() ?? '1') ?? 1;
              final double ratio = ((item['ratio'] as num?) ?? 0).toDouble().clamp(0.0, 1.0);
              final remaining = target > actual ? (target - actual) : 0;
              return Padding(
                padding: const EdgeInsets.only(bottom: 10),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Text('${item['label']} (Wt ${item['rescaledWeight']}%)', style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600)),
                        Text('$actual / $target (Rem: $remaining)', style: const TextStyle(fontSize: 12)),
                      ],
                    ),
                    const SizedBox(height: 4),
                    LinearProgressIndicator(value: ratio, minHeight: 7, borderRadius: BorderRadius.circular(4)),
                  ],
                ),
              );
            }),
        ],
      ),
    );
  }

  Widget _buildBreakdown(bool isDark, Map<String, dynamic> c) {
    final breakdown = (c['breakdown_json'] as Map<String, dynamic>?) ?? {};
    final incDetails = (breakdown['incentiveDetails'] as List<dynamic>?) ?? [];

    return ExpansionTile(
      title: const Text('How this was calculated', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 14)),
      children: [
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text('• Pro-rata factor: ${c['pro_rata_factor']}'),
              Text('• Below-target policy: ${breakdown['belowTargetPolicy'] ?? 'pro_rata'}'),
              Text('• All targets met: ${c['target_met'] == true ? 'Yes' : 'No'}'),
              if (incDetails.isNotEmpty) ...[
                const SizedBox(height: 6),
                const Text('Incentives earned:', style: TextStyle(fontWeight: FontWeight.w600)),
                ...incDetails.map((d) => Text('  - ${d['type']}: ${_fmtMoney(d['amount'])}')),
              ],
            ],
          ),
        ),
      ],
    );
  }
}
