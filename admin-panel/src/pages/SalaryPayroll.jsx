import React, { useEffect, useState } from 'react';
import { Download, Plus, CheckCircle, XCircle, DollarSign, Sliders, Users, AlertTriangle, RefreshCw, Trash2 } from 'lucide-react';
import API_BASE_URL from '../config/api';

function currentMonthIST() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit' }).format(new Date()).slice(0, 7);
}

export default function SalaryPayroll({ token }) {
  const [tab, setTab] = useState('payroll'); // payroll | plans | assignments | sales
  const [month, setMonth] = useState(currentMonthIST());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const [payroll, setPayroll] = useState([]);
  const [plans, setPlans] = useState([]);
  const [assignments, setAssignments] = useState([]);
  const [telecallers, setTelecallers] = useState([]);
  const [sales, setSales] = useState([]);
  const [salesFilter, setSalesFilter] = useState('pending');

  // Plan modal state
  const [showPlanModal, setShowPlanModal] = useState(false);
  const [editingPlanId, setEditingPlanId] = useState(null);
  const [planForm, setPlanForm] = useState({
    name: '',
    baseSalary: 15000,
    targetCallingMinutes: 0,
    targetConnectedCalls: 0,
    targetEfficiencyPct: 0,
    targetSales: 20,
    weightCallingMinutes: 25,
    weightConnectedCalls: 25,
    weightEfficiency: 25,
    weightSales: 25,
    belowTargetPolicy: 'pro_rata',
    minCallSeconds: 1,
    maxIncentive: '',
    incentivesEnabled: true,
    rules: []
  });

  // Assignment form state
  const [assignForm, setAssignForm] = useState({
    planId: '',
    effectiveFrom: `${currentMonthIST()}-01`,
    effectiveTo: '',
    approvedLeaveDays: 0,
    telecallerIds: []
  });

  const authHeaders = () => ({
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token || localStorage.getItem('token')}`
  });

  const loadData = async () => {
    setLoading(true);
    setError('');
    try {
      if (tab === 'payroll') {
        const res = await fetch(`${API_BASE_URL}/api/salary/payroll?month=${month}`, { headers: authHeaders() });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to load payroll');
        setPayroll(data.payroll || []);
      } else if (tab === 'plans') {
        const res = await fetch(`${API_BASE_URL}/api/salary/plans`, { headers: authHeaders() });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to load plans');
        setPlans(data.plans || []);
      } else if (tab === 'assignments') {
        const [aRes, pRes, tRes] = await Promise.all([
          fetch(`${API_BASE_URL}/api/salary/assignments`, { headers: authHeaders() }),
          fetch(`${API_BASE_URL}/api/salary/plans`, { headers: authHeaders() }),
          fetch(`${API_BASE_URL}/api/auth/telecallers`, { headers: authHeaders() })
        ]);
        if (aRes.ok) setAssignments((await aRes.json()).assignments || []);
        if (pRes.ok) setPlans((await pRes.json()).plans || []);
        if (tRes.ok) setTelecallers(await tRes.json());
      } else if (tab === 'sales') {
        const res = await fetch(`${API_BASE_URL}/api/salary/sales?status=${salesFilter}`, { headers: authHeaders() });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to load sales');
        setSales(data.sales || []);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [tab, month, salesFilter]);

  const openCreatePlan = () => {
    setEditingPlanId(null);
    setPlanForm({
      name: '',
      baseSalary: 15000,
      targetCallingMinutes: 0,
      targetConnectedCalls: 0,
      targetEfficiencyPct: 0,
      targetSales: 20,
      weightCallingMinutes: 25,
      weightConnectedCalls: 25,
      weightEfficiency: 25,
      weightSales: 25,
      belowTargetPolicy: 'pro_rata',
      minCallSeconds: 1,
      maxIncentive: '',
      incentivesEnabled: true,
      rules: []
    });
    setShowPlanModal(true);
  };

  const openEditPlan = (p) => {
    setEditingPlanId(p.id);
    setPlanForm({
      name: p.name,
      baseSalary: Number(p.base_salary),
      targetCallingMinutes: Number(p.target_calling_minutes),
      targetConnectedCalls: Number(p.target_connected_calls),
      targetEfficiencyPct: Number(p.target_efficiency_pct),
      targetSales: Number(p.target_sales),
      weightCallingMinutes: Number(p.weight_calling_minutes),
      weightConnectedCalls: Number(p.weight_connected_calls),
      weightEfficiency: Number(p.weight_efficiency),
      weightSales: Number(p.weight_sales),
      belowTargetPolicy: p.below_target_policy,
      minCallSeconds: Number(p.min_call_seconds || 1),
      maxIncentive: p.max_incentive !== null && p.max_incentive !== undefined ? Number(p.max_incentive) : '',
      incentivesEnabled: p.incentives_enabled !== false,
      rules: (p.rules || []).map((r) => ({
        ruleType: r.rule_type,
        amount: Number(r.amount),
        minValue: r.min_value ?? '',
        maxValue: r.max_value ?? ''
      }))
    });
    setShowPlanModal(true);
  };

  const handleSavePlan = async (e) => {
    e.preventDefault();
    setError('');
    const url = editingPlanId
      ? `${API_BASE_URL}/api/salary/plans/${editingPlanId}`
      : `${API_BASE_URL}/api/salary/plans`;
    const res = await fetch(url, {
      method: editingPlanId ? 'PUT' : 'POST',
      headers: authHeaders(),
      body: JSON.stringify(planForm)
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error || 'Failed to save plan');
      return;
    }
    setShowPlanModal(false);
    loadData();
  };

  const handleDeletePlan = async (plan) => {
    if (!window.confirm(`Delete salary plan "${plan.name}"?`)) return;
    setError('');
    try {
      const res = await fetch(`${API_BASE_URL}/api/salary/plans/${plan.id}`, {
        method: 'DELETE',
        headers: authHeaders()
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Failed to delete plan');
        return;
      }
      loadData();
    } catch (err) {
      setError(err.message || 'Failed to delete plan');
    }
  };

  const handleAssignSubmit = async (e) => {
    e.preventDefault();
    setError('');
    const res = await fetch(`${API_BASE_URL}/api/salary/assignments`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(assignForm)
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error || 'Failed to assign plan');
      return;
    }
    setAssignForm((f) => ({ ...f, telecallerIds: [] }));
    loadData();
  };

  const handleAdjust = async (calcId) => {
    const amountStr = window.prompt('Enter adjustment amount (positive or negative, e.g. 500 or -200):');
    if (amountStr === null) return;
    const reason = window.prompt('Enter mandatory reason for adjustment:');
    if (!reason || !reason.trim()) return alert('Reason is required.');
    const res = await fetch(`${API_BASE_URL}/api/salary/payroll/${calcId}/adjust`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ amount: Number(amountStr), reason })
    });
    const data = await res.json();
    if (!res.ok) return alert(data.error || 'Failed to adjust');
    loadData();
  };

  const handleApprove = async (calcId) => {
    if (!window.confirm('Approve and freeze this salary calculation?')) return;
    const res = await fetch(`${API_BASE_URL}/api/salary/payroll/${calcId}/approve`, {
      method: 'POST',
      headers: authHeaders()
    });
    const data = await res.json();
    if (!res.ok) return alert(data.error || 'Failed to approve');
    loadData();
  };

  const handleMarkPaid = async (calcId) => {
    const ref = window.prompt('Enter payment reference (e.g., UTR / NEFT / UPI ref):');
    if (!ref || !ref.trim()) return;
    const res = await fetch(`${API_BASE_URL}/api/salary/payroll/${calcId}/mark-paid`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ paymentReference: ref.trim() })
    });
    const data = await res.json();
    if (!res.ok) return alert(data.error || 'Failed to mark paid');
    loadData();
  };

  const handleDeletePayroll = async (row) => {
    if (!window.confirm(`Delete payroll record for ${row.telecaller_name} (${row.month})?`)) return;
    setError('');
    try {
      const res = await fetch(`${API_BASE_URL}/api/salary/payroll/${row.id}`, {
        method: 'DELETE',
        headers: authHeaders()
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Failed to delete payroll record');
        return;
      }
      loadData();
    } catch (err) {
      setError(err.message || 'Failed to delete payroll record');
    }
  };

  const handleReviewSale = async (saleId, status) => {
    let rejectionReason = '';
    if (status === 'rejected') {
      rejectionReason = window.prompt('Reason for rejection (optional):') || '';
    }
    const res = await fetch(`${API_BASE_URL}/api/salary/sales/${saleId}/review`, {
      method: 'PUT',
      headers: authHeaders(),
      body: JSON.stringify({ status, rejectionReason })
    });
    const data = await res.json();
    if (!res.ok) return alert(data.error || 'Failed to update sale');
    loadData();
  };

  const handleExportPayroll = async () => {
    const res = await fetch(`${API_BASE_URL}/api/salary/payroll/export?month=${month}`, { headers: authHeaders() });
    if (!res.ok) return;
    const blob = await res.blob();
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `salary-payroll-${month}.csv`;
    a.click();
    window.URL.revokeObjectURL(url);
  };

  const btnStyle = (active) => ({
    padding: '8px 14px',
    borderRadius: '8px',
    border: '1px solid var(--border-color)',
    background: active ? '#6366f1' : 'var(--bg-secondary)',
    color: active ? '#fff' : 'var(--text-primary)',
    cursor: 'pointer',
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px'
  });

  return (
    <div style={{ padding: '24px', color: 'var(--text-primary)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', marginBottom: '20px' }}>
        <div>
          <h1 style={{ margin: 0, fontSize: '22px' }}>Salary, Targets & Payroll</h1>
          <p style={{ margin: '4px 0 0', fontSize: '13px', color: 'var(--text-secondary)' }}>
            Configure plans, approve sales, review fair-use flags, and record payroll disbursements
          </p>
        </div>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <button style={btnStyle(tab === 'payroll')} onClick={() => setTab('payroll')}><DollarSign size={15} /> Payroll</button>
          <button style={btnStyle(tab === 'plans')} onClick={() => setTab('plans')}><Sliders size={15} /> Salary Plans</button>
          <button style={btnStyle(tab === 'assignments')} onClick={() => setTab('assignments')}><Users size={15} /> Assignments</button>
          <button style={btnStyle(tab === 'sales')} onClick={() => setTab('sales')}><CheckCircle size={15} /> Sales Approval</button>
        </div>
      </div>

      {error && (
        <div style={{ padding: '10px 14px', marginBottom: '14px', borderRadius: '8px', background: 'rgba(239,68,68,0.12)', color: '#ef4444' }}>
          {error}
        </div>
      )}

      {tab === 'payroll' && (
        <>
          <div style={{ display: 'flex', gap: '10px', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap' }}>
            <input
              type="month"
              value={month}
              onChange={(e) => setMonth(e.target.value)}
              style={{ padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border-color)', background: 'var(--bg-secondary)', color: 'var(--text-primary)' }}
            />
            <button onClick={loadData} style={btnStyle(false)}><RefreshCw size={15} /> Recalculate</button>
            <button onClick={handleExportPayroll} style={{ ...btnStyle(false), background: '#10b981', color: '#fff', border: 'none', marginLeft: 'auto' }}>
              <Download size={15} /> Export CSV
            </button>
          </div>

          <div style={{ overflowX: 'auto', background: 'var(--bg-secondary)', borderRadius: '10px', border: '1px solid var(--border-color)' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--border-color)', textAlign: 'left' }}>
                  <th style={{ padding: '12px' }}>Telecaller</th>
                  <th style={{ padding: '12px' }}>Plan</th>
                  <th style={{ padding: '12px' }}>Actuals (Min / Conn / Eff / Sales)</th>
                  <th style={{ padding: '12px' }}>Ach %</th>
                  <th style={{ padding: '12px' }}>Base</th>
                  <th style={{ padding: '12px' }}>Incentive</th>
                  <th style={{ padding: '12px' }}>Adj</th>
                  <th style={{ padding: '12px' }}>Total</th>
                  <th style={{ padding: '12px' }}>Status & Flags</th>
                  <th style={{ padding: '12px' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr><td colSpan={10} style={{ padding: '24px', textAlign: 'center' }}>Loading payroll...</td></tr>
                ) : payroll.length === 0 ? (
                  <tr><td colSpan={10} style={{ padding: '24px', textAlign: 'center' }}>No telecallers assigned to a salary plan for {month}.</td></tr>
                ) : payroll.map((row) => (
                  <tr key={row.id} style={{ borderBottom: '1px solid var(--border-color)' }}>
                    <td style={{ padding: '12px' }}>
                      <div style={{ fontWeight: 600 }}>{row.telecaller_name}</div>
                      <div style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>{row.telecaller_email}</div>
                    </td>
                    <td style={{ padding: '12px' }}>{row.plan_snapshot?.name || '-'}</td>
                    <td style={{ padding: '12px' }}>
                      {row.actual_calling_minutes}m / {row.actual_connected_calls} / {row.actual_efficiency_pct}% / {row.actual_sales}
                    </td>
                    <td style={{ padding: '12px' }}>{row.achievement_pct}%</td>
                    <td style={{ padding: '12px' }}>₹{Number(row.base_payable).toFixed(2)}</td>
                    <td style={{ padding: '12px' }}>₹{Number(row.incentive_amount).toFixed(2)}</td>
                    <td style={{ padding: '12px' }}>₹{Number(row.adjustment_amount).toFixed(2)}</td>
                    <td style={{ padding: '12px', fontWeight: 700 }}>₹{Number(row.total_payable).toFixed(2)}</td>
                    <td style={{ padding: '12px' }}>
                      <span style={{ padding: '3px 8px', borderRadius: '6px', fontSize: '11px', background: 'rgba(99,102,241,0.15)', color: '#818cf8' }}>
                        {row.status}
                      </span>
                      {row.data_incomplete && (
                        <div style={{ fontSize: '11px', color: '#f59e0b', marginTop: '4px', display: 'flex', alignItems: 'center', gap: '4px' }}>
                          <AlertTriangle size={12} /> Data incomplete
                        </div>
                      )}
                      {Array.isArray(row.fair_use_flags) && row.fair_use_flags.length > 0 && (
                        <div style={{ fontSize: '11px', color: '#ef4444', marginTop: '2px' }}>
                          {row.fair_use_flags.map((f) => f.message).join('; ')}
                        </div>
                      )}
                      {row.payment_reference && (
                        <div style={{ fontSize: '11px', color: '#10b981', marginTop: '2px' }}>Ref: {row.payment_reference}</div>
                      )}
                    </td>
                    <td style={{ padding: '12px', display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                      {row.status !== 'paid' && (
                        <button onClick={() => handleAdjust(row.id)} style={{ padding: '4px 8px', borderRadius: '6px', cursor: 'pointer' }}>Adjust</button>
                      )}
                      {(row.status === 'estimated' || row.status === 'under_review') && (
                        <button onClick={() => handleApprove(row.id)} style={{ padding: '4px 8px', borderRadius: '6px', background: '#6366f1', color: '#fff', border: 'none', cursor: 'pointer' }}>Approve</button>
                      )}
                      {row.status === 'approved' && (
                        <button onClick={() => handleMarkPaid(row.id)} style={{ padding: '4px 8px', borderRadius: '6px', background: '#10b981', color: '#fff', border: 'none', cursor: 'pointer' }}>Mark Paid</button>
                      )}
                      {row.status !== 'paid' && (
                        <button
                          onClick={() => handleDeletePayroll(row)}
                          style={{ padding: '4px 8px', borderRadius: '6px', background: 'rgba(239,68,68,0.12)', color: '#ef4444', border: '1px solid rgba(239,68,68,0.35)', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                        >
                          <Trash2 size={13} /> Delete
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {tab === 'plans' && (
        <>
          <div style={{ marginBottom: '16px' }}>
            <button onClick={openCreatePlan} style={{ ...btnStyle(true) }}><Plus size={16} /> Create Salary Plan</button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))', gap: '14px' }}>
            {plans.map((p) => (
              <div key={p.id} style={{ padding: '16px', borderRadius: '10px', background: 'var(--bg-secondary)', border: '1px solid var(--border-color)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                  <h3 style={{ margin: 0 }}>{p.name}</h3>
                  <div style={{ display: 'flex', gap: '6px' }}>
                    <button onClick={() => openEditPlan(p)} style={{ padding: '4px 10px', borderRadius: '6px', cursor: 'pointer' }}>Edit</button>
                    <button
                      onClick={() => handleDeletePlan(p)}
                      style={{ padding: '4px 10px', borderRadius: '6px', background: 'rgba(239,68,68,0.12)', color: '#ef4444', border: '1px solid rgba(239,68,68,0.35)', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                    >
                      <Trash2 size={13} /> Delete
                    </button>
                  </div>
                </div>
                <div style={{ fontSize: '18px', fontWeight: 700, margin: '8px 0' }}>Base: ₹{Number(p.base_salary).toFixed(2)}</div>
                <div style={{ fontSize: '12px', color: 'var(--text-secondary)', lineHeight: 1.6 }}>
                  <div>Targets: {p.target_calling_minutes}m | {p.target_connected_calls} conn | {p.target_efficiency_pct}% eff | {p.target_sales} sales</div>
                  <div>Weights: {p.weight_calling_minutes}/{p.weight_connected_calls}/{p.weight_efficiency}/{p.weight_sales}</div>
                  <div>Below-target: {p.below_target_policy} | Min call: {p.min_call_seconds}s | Max inc: {p.max_incentive ?? 'None'}</div>
                  <div>Incentives: {p.incentives_enabled !== false ? `ON (${(p.rules || []).length} rules)` : 'OFF'}</div>
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      {tab === 'assignments' && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.4fr', gap: '20px', alignItems: 'start' }}>
          <form onSubmit={handleAssignSubmit} style={{ padding: '16px', borderRadius: '10px', background: 'var(--bg-secondary)', border: '1px solid var(--border-color)' }}>
            <h3 style={{ marginTop: 0 }}>Assign Plan to Telecallers</h3>
            <div style={{ marginBottom: '10px' }}>
              <label>Salary Plan</label>
              <select required value={assignForm.planId} onChange={(e) => setAssignForm({ ...assignForm, planId: e.target.value })} style={{ width: '100%', padding: '8px', marginTop: '4px' }}>
                <option value="">Select plan...</option>
                {plans.map((p) => <option key={p.id} value={p.id}>{p.name} (₹{p.base_salary})</option>)}
              </select>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', marginBottom: '10px' }}>
              <div>
                <label>Effective From</label>
                <input type="date" required value={assignForm.effectiveFrom} onChange={(e) => setAssignForm({ ...assignForm, effectiveFrom: e.target.value })} style={{ width: '100%', padding: '8px', marginTop: '4px' }} />
              </div>
              <div>
                <label>Effective To (optional)</label>
                <input type="date" value={assignForm.effectiveTo} onChange={(e) => setAssignForm({ ...assignForm, effectiveTo: e.target.value })} style={{ width: '100%', padding: '8px', marginTop: '4px' }} />
              </div>
            </div>
            <div style={{ marginBottom: '12px' }}>
              <label>Telecallers</label>
              <div style={{ maxHeight: '180px', overflowY: 'auto', border: '1px solid var(--border-color)', padding: '8px', marginTop: '4px', borderRadius: '6px' }}>
                {telecallers.map((t) => (
                  <label key={t.id} style={{ display: 'flex', gap: '8px', padding: '4px 0', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={assignForm.telecallerIds.includes(t.id)}
                      onChange={(e) => {
                        const next = e.target.checked
                          ? [...assignForm.telecallerIds, t.id]
                          : assignForm.telecallerIds.filter((id) => id !== t.id);
                        setAssignForm({ ...assignForm, telecallerIds: next });
                      }}
                    />
                    <span>{t.name} ({t.email})</span>
                  </label>
                ))}
              </div>
            </div>
            <button type="submit" style={btnStyle(true)}>Assign Plan</button>
          </form>

          <div style={{ padding: '16px', borderRadius: '10px', background: 'var(--bg-secondary)', border: '1px solid var(--border-color)' }}>
            <h3 style={{ marginTop: 0 }}>Active & Historical Assignments</h3>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--border-color)', textAlign: 'left' }}>
                  <th style={{ padding: '8px' }}>Telecaller</th>
                  <th style={{ padding: '8px' }}>Plan</th>
                  <th style={{ padding: '8px' }}>From</th>
                  <th style={{ padding: '8px' }}>To</th>
                </tr>
              </thead>
              <tbody>
                {assignments.map((a) => (
                  <tr key={a.id} style={{ borderBottom: '1px solid var(--border-color)' }}>
                    <td style={{ padding: '8px' }}>{a.telecaller_name}</td>
                    <td style={{ padding: '8px' }}>{a.plan_name}</td>
                    <td style={{ padding: '8px' }}>{String(a.effective_from).slice(0, 10)}</td>
                    <td style={{ padding: '8px' }}>{a.effective_to ? String(a.effective_to).slice(0, 10) : 'Ongoing'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'sales' && (
        <>
          <div style={{ display: 'flex', gap: '8px', marginBottom: '14px' }}>
            {['pending', 'approved', 'rejected'].map((st) => (
              <button key={st} style={btnStyle(salesFilter === st)} onClick={() => setSalesFilter(st)}>
                {st.toUpperCase()}
              </button>
            ))}
          </div>
          <div style={{ overflowX: 'auto', background: 'var(--bg-secondary)', borderRadius: '10px', border: '1px solid var(--border-color)' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--border-color)', textAlign: 'left' }}>
                  <th style={{ padding: '10px' }}>Telecaller</th>
                  <th style={{ padding: '10px' }}>Amount</th>
                  <th style={{ padding: '10px' }}>Notes</th>
                  <th style={{ padding: '10px' }}>Sold Time</th>
                  <th style={{ padding: '10px' }}>Status</th>
                  <th style={{ padding: '10px' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {sales.length === 0 ? (
                  <tr><td colSpan={6} style={{ padding: '20px', textAlign: 'center' }}>No {salesFilter} sales.</td></tr>
                ) : sales.map((s) => (
                  <tr key={s.id} style={{ borderBottom: '1px solid var(--border-color)' }}>
                    <td style={{ padding: '10px' }}>{s.telecaller_name}</td>
                    <td style={{ padding: '10px', fontWeight: 600 }}>₹{Number(s.amount).toFixed(2)}</td>
                    <td style={{ padding: '10px' }}>{s.notes || '-'}</td>
                    <td style={{ padding: '10px' }}>{new Date(s.sold_at).toLocaleString()}</td>
                    <td style={{ padding: '10px' }}>{s.status}</td>
                    <td style={{ padding: '10px', display: 'flex', gap: '6px' }}>
                      {s.status !== 'approved' && (
                        <button onClick={() => handleReviewSale(s.id, 'approved')} style={{ padding: '4px 8px', background: '#10b981', color: '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                          <CheckCircle size={13} /> Approve
                        </button>
                      )}
                      {s.status !== 'rejected' && (
                        <button onClick={() => handleReviewSale(s.id, 'rejected')} style={{ padding: '4px 8px', background: '#ef4444', color: '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                          <XCircle size={13} /> Reject
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/* Plan Create/Edit Modal */}
      {showPlanModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 1000, padding: '16px' }}>
          <form onSubmit={handleSavePlan} style={{ width: '100%', maxWidth: '640px', maxHeight: '90vh', overflowY: 'auto', background: 'var(--bg-primary)', padding: '20px', borderRadius: '12px', border: '1px solid var(--border-color)' }}>
            <h2 style={{ marginTop: 0 }}>{editingPlanId ? 'Edit Salary Plan' : 'Create Salary Plan'}</h2>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginBottom: '12px' }}>
              <div><label>Plan Name</label><input required value={planForm.name} onChange={(e) => setPlanForm({ ...planForm, name: e.target.value })} style={{ width: '100%', padding: '8px' }} /></div>
              <div><label>Base Salary (₹)</label><input type="number" required value={planForm.baseSalary} onChange={(e) => setPlanForm({ ...planForm, baseSalary: e.target.value })} style={{ width: '100%', padding: '8px' }} /></div>
              <div><label>Target Calling Min</label><input type="number" value={planForm.targetCallingMinutes} onChange={(e) => setPlanForm({ ...planForm, targetCallingMinutes: e.target.value })} style={{ width: '100%', padding: '8px' }} /></div>
              <div><label>Target Connected Calls</label><input type="number" value={planForm.targetConnectedCalls} onChange={(e) => setPlanForm({ ...planForm, targetConnectedCalls: e.target.value })} style={{ width: '100%', padding: '8px' }} /></div>
              <div><label>Target Efficiency %</label><input type="number" step="0.1" value={planForm.targetEfficiencyPct} onChange={(e) => setPlanForm({ ...planForm, targetEfficiencyPct: e.target.value })} style={{ width: '100%', padding: '8px' }} /></div>
              <div><label>Target Sales</label><input type="number" value={planForm.targetSales} onChange={(e) => setPlanForm({ ...planForm, targetSales: e.target.value })} style={{ width: '100%', padding: '8px' }} /></div>
              <div><label>Weight: Calling Min</label><input type="number" value={planForm.weightCallingMinutes} onChange={(e) => setPlanForm({ ...planForm, weightCallingMinutes: e.target.value })} style={{ width: '100%', padding: '8px' }} /></div>
              <div><label>Weight: Connected Calls</label><input type="number" value={planForm.weightConnectedCalls} onChange={(e) => setPlanForm({ ...planForm, weightConnectedCalls: e.target.value })} style={{ width: '100%', padding: '8px' }} /></div>
              <div><label>Weight: Efficiency</label><input type="number" value={planForm.weightEfficiency} onChange={(e) => setPlanForm({ ...planForm, weightEfficiency: e.target.value })} style={{ width: '100%', padding: '8px' }} /></div>
              <div><label>Weight: Sales</label><input type="number" value={planForm.weightSales} onChange={(e) => setPlanForm({ ...planForm, weightSales: e.target.value })} style={{ width: '100%', padding: '8px' }} /></div>
              <div>
                <label>Below-Target Policy</label>
                <select value={planForm.belowTargetPolicy} onChange={(e) => setPlanForm({ ...planForm, belowTargetPolicy: e.target.value })} style={{ width: '100%', padding: '8px' }}>
                  <option value="pro_rata">Pro-Rata</option>
                  <option value="full_base">Full Base</option>
                  <option value="hold_for_review">Hold for Review</option>
                </select>
              </div>
              <div><label>Min Call Duration (sec)</label><input type="number" min="1" value={planForm.minCallSeconds} onChange={(e) => setPlanForm({ ...planForm, minCallSeconds: e.target.value })} style={{ width: '100%', padding: '8px' }} /></div>
              <div>
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '20px', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={planForm.incentivesEnabled !== false}
                    onChange={(e) => setPlanForm({ ...planForm, incentivesEnabled: e.target.checked })}
                  />
                  <span>Enable Incentives (ON / OFF)</span>
                </label>
              </div>
              {planForm.incentivesEnabled !== false && (
                <div><label>Max Incentive (₹, optional)</label><input type="number" value={planForm.maxIncentive} onChange={(e) => setPlanForm({ ...planForm, maxIncentive: e.target.value })} style={{ width: '100%', padding: '8px' }} /></div>
              )}
            </div>

            {planForm.incentivesEnabled !== false && (
            <div style={{ marginBottom: '12px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                <strong>Incentive Rules</strong>
                <button type="button" onClick={() => setPlanForm({ ...planForm, rules: [...planForm.rules, { ruleType: 'per_extra_sale', amount: 200, minValue: '', maxValue: '' }] })}>+ Add Rule</button>
              </div>
              {planForm.rules.map((r, idx) => (
                <div key={idx} style={{ display: 'grid', gridTemplateColumns: '1.5fr 1fr 0.8fr 0.8fr auto', gap: '6px', marginBottom: '6px' }}>
                  <select value={r.ruleType} onChange={(e) => { const next = [...planForm.rules]; next[idx].ruleType = e.target.value; setPlanForm({ ...planForm, rules: next }); }}>
                    <option value="per_extra_sale">Per Extra Sale</option>
                    <option value="per_extra_connected_call">Per Extra Connected Call</option>
                    <option value="per_extra_calling_minute">Per Extra Calling Min</option>
                    <option value="efficiency_slab">Efficiency Slab</option>
                  </select>
                  <input type="number" placeholder="Amount" value={r.amount} onChange={(e) => { const next = [...planForm.rules]; next[idx].amount = e.target.value; setPlanForm({ ...planForm, rules: next }); }} />
                  <input type="number" placeholder="Min %" disabled={r.ruleType !== 'efficiency_slab'} value={r.minValue} onChange={(e) => { const next = [...planForm.rules]; next[idx].minValue = e.target.value; setPlanForm({ ...planForm, rules: next }); }} />
                  <input type="number" placeholder="Max %" disabled={r.ruleType !== 'efficiency_slab'} value={r.maxValue} onChange={(e) => { const next = [...planForm.rules]; next[idx].maxValue = e.target.value; setPlanForm({ ...planForm, rules: next }); }} />
                  <button type="button" onClick={() => setPlanForm({ ...planForm, rules: planForm.rules.filter((_, i) => i !== idx) })}>X</button>
                </div>
              ))}
            </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
              <button type="button" onClick={() => setShowPlanModal(false)}>Cancel</button>
              <button type="submit" style={btnStyle(true)}>Save Plan</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
