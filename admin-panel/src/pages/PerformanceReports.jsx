import React, { useEffect, useState } from 'react';
import { Download, RefreshCw, Search, ShieldAlert, Smartphone, Ban, X, Clock, PhoneCall, TrendingUp } from 'lucide-react';
import API_BASE_URL from '../config/api';

function formatDuration(sec) {
  const s = Number(sec) || 0;
  if (s <= 0) return '0m';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  const rem = s % 60;
  return m > 0 ? `${m}m ${rem}s` : `${rem}s`;
}

export default function PerformanceReports({ token }) {
  const [subTab, setSubTab] = useState('overview'); // 'overview' | 'devices'
  const [range, setRange] = useState('today');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [search, setSearch] = useState('');
  const [telecallerFilter, setTelecallerFilter] = useState('');
  const [sortBy, setSortBy] = useState('sales');
  const [sortDir, setSortDir] = useState('desc');

  const [overview, setOverview] = useState(null);
  const [devicesData, setDevicesData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const authHeader = { Authorization: `Bearer ${token || localStorage.getItem('token')}` };

  const fetchOverview = async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ range, sortBy, sortDir });
      if (range === 'custom' && from && to) {
        params.set('from', from);
        params.set('to', to);
      }
      if (search.trim()) params.set('search', search.trim());
      if (telecallerFilter) params.set('telecallerId', telecallerFilter);

      const res = await fetch(`${API_BASE_URL}/api/performance/admin/overview?${params.toString()}`, {
        headers: authHeader,
      });
      if (res.ok) {
        setOverview(await res.json());
      }
    } catch (e) {
      console.error('Error loading performance overview:', e);
    } finally {
      setLoading(false);
    }
  };

  const fetchDevices = async () => {
    setLoading(true);
    try {
      const res = await fetch(`${API_BASE_URL}/api/performance/admin/devices`, {
        headers: authHeader,
      });
      if (res.ok) {
        setDevicesData(await res.json());
      }
    } catch (e) {
      console.error('Error loading devices:', e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (subTab === 'overview') {
      fetchOverview();
    } else {
      fetchDevices();
    }
  }, [subTab, range, sortBy, sortDir, telecallerFilter]);

  const openDetail = async (telecallerId) => {
    setDetailLoading(true);
    setDetail({ loading: true });
    try {
      const params = new URLSearchParams({ range });
      if (range === 'custom' && from && to) {
        params.set('from', from);
        params.set('to', to);
      }
      const res = await fetch(`${API_BASE_URL}/api/performance/admin/telecallers/${telecallerId}?${params.toString()}`, {
        headers: authHeader,
      });
      if (res.ok) {
        setDetail(await res.json());
      } else {
        setDetail(null);
      }
    } catch (_) {
      setDetail(null);
    } finally {
      setDetailLoading(false);
    }
  };

  const handleRevokeDevice = async (deviceId, userId) => {
    if (!window.confirm('Revoke this device session? The telecaller will be logged out immediately.')) return;
    try {
      const res = await fetch(`${API_BASE_URL}/api/auth/revoke-device`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeader },
        body: JSON.stringify({ deviceId, userId }),
      });
      if (res.ok) {
        fetchDevices();
      }
    } catch (e) {
      console.error('Revoke error:', e);
    }
  };

  const handleExportCsv = async () => {
    const params = new URLSearchParams({ range });
    if (range === 'custom' && from && to) {
      params.set('from', from);
      params.set('to', to);
    }
    const res = await fetch(`${API_BASE_URL}/api/performance/admin/export?${params.toString()}`, {
      headers: authHeader,
    });
    if (!res.ok) return;
    const blob = await res.blob();
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `telecaller-performance-${range}.csv`;
    a.click();
    window.URL.revokeObjectURL(url);
  };

  const toggleSort = (col) => {
    if (sortBy === col) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(col);
      setSortDir('desc');
    }
  };

  const totals = overview?.teamTotals || {};
  const telecallers = overview?.telecallers || [];

  return (
    <div style={{ padding: '24px', color: 'var(--text-primary)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h1 style={{ margin: 0, fontSize: '22px' }}>Performance & Device Tracking</h1>
          <p style={{ margin: '4px 0 0', fontSize: '13px', color: 'var(--text-secondary)' }}>
            Server-computed working time, calling efficiency, sales conversion, and device health
          </p>
        </div>
        <div style={{ display: 'flex', gap: '8px' }}>
          <button
            onClick={() => setSubTab('overview')}
            style={{
              padding: '8px 14px',
              borderRadius: '8px',
              border: '1px solid var(--border-color)',
              background: subTab === 'overview' ? '#6366f1' : 'var(--bg-secondary)',
              color: subTab === 'overview' ? '#fff' : 'var(--text-primary)',
              cursor: 'pointer',
            }}
          >
            Team Performance
          </button>
          <button
            onClick={() => setSubTab('devices')}
            style={{
              padding: '8px 14px',
              borderRadius: '8px',
              border: '1px solid var(--border-color)',
              background: subTab === 'devices' ? '#6366f1' : 'var(--bg-secondary)',
              color: subTab === 'devices' ? '#fff' : 'var(--text-primary)',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
            }}
          >
            <Smartphone size={16} /> Devices & Sessions
          </button>
        </div>
      </div>

      {subTab === 'overview' && (
        <>
          {/* Filters */}
          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center', marginBottom: '18px' }}>
            <select value={range} onChange={(e) => setRange(e.target.value)} style={{ padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border-color)', background: 'var(--bg-secondary)', color: 'var(--text-primary)' }}>
              <option value="today">Today</option>
              <option value="yesterday">Yesterday</option>
              <option value="week">This Week</option>
              <option value="month">This Month</option>
              <option value="custom">Custom</option>
            </select>

            {range === 'custom' && (
              <>
                <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} style={{ padding: '7px', borderRadius: '8px', border: '1px solid var(--border-color)' }} />
                <input type="date" value={to} onChange={(e) => setTo(e.target.value)} style={{ padding: '7px', borderRadius: '8px', border: '1px solid var(--border-color)' }} />
                <button onClick={fetchOverview} style={{ padding: '8px 12px', borderRadius: '8px', background: '#6366f1', color: '#fff', border: 'none', cursor: 'pointer' }}>Apply</button>
              </>
            )}

            <div style={{ position: 'relative' }}>
              <Search size={15} style={{ position: 'absolute', left: '10px', top: '10px', color: 'var(--text-secondary)' }} />
              <input
                placeholder="Search telecaller..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && fetchOverview()}
                style={{ padding: '8px 12px 8px 32px', borderRadius: '8px', border: '1px solid var(--border-color)', background: 'var(--bg-secondary)', color: 'var(--text-primary)' }}
              />
            </div>

            <button onClick={fetchOverview} style={{ padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border-color)', background: 'var(--bg-secondary)', color: 'var(--text-primary)', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <RefreshCw size={15} /> Refresh
            </button>

            <button onClick={handleExportCsv} style={{ padding: '8px 12px', borderRadius: '8px', background: '#10b981', color: '#fff', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '6px', marginLeft: 'auto' }}>
              <Download size={15} /> Export CSV
            </button>
          </div>

          {/* Team Totals Cards */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '12px', marginBottom: '20px' }}>
            <div style={{ padding: '14px', borderRadius: '10px', background: 'var(--bg-secondary)', border: '1px solid var(--border-color)' }}>
              <div style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>Team Working Time</div>
              <div style={{ fontSize: '20px', fontWeight: 700 }}>{formatDuration(totals.workingSeconds)}</div>
            </div>
            <div style={{ padding: '14px', borderRadius: '10px', background: 'var(--bg-secondary)', border: '1px solid var(--border-color)' }}>
              <div style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>Team Calling Time</div>
              <div style={{ fontSize: '20px', fontWeight: 700 }}>{formatDuration(totals.callingSeconds)}</div>
            </div>
            <div style={{ padding: '14px', borderRadius: '10px', background: 'var(--bg-secondary)', border: '1px solid var(--border-color)' }}>
              <div style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>Calls (Connected / Total)</div>
              <div style={{ fontSize: '20px', fontWeight: 700 }}>{totals.connectedCalls || 0} / {totals.totalCalls || 0}</div>
            </div>
            <div style={{ padding: '14px', borderRadius: '10px', background: 'var(--bg-secondary)', border: '1px solid var(--border-color)' }}>
              <div style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>Calling Efficiency</div>
              <div style={{ fontSize: '20px', fontWeight: 700 }}>{totals.totalCalls > 0 ? `${totals.callingEfficiencyPct}%` : '-'}</div>
            </div>
            <div style={{ padding: '14px', borderRadius: '10px', background: 'var(--bg-secondary)', border: '1px solid var(--border-color)' }}>
              <div style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>Talk Time Utilisation</div>
              <div style={{ fontSize: '20px', fontWeight: 700 }}>{totals.workingSeconds > 0 ? `${totals.talkTimeUtilisationPct}%` : '-'}</div>
            </div>
            <div style={{ padding: '14px', borderRadius: '10px', background: 'var(--bg-secondary)', border: '1px solid var(--border-color)' }}>
              <div style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>Team Sales / Conversion</div>
              <div style={{ fontSize: '20px', fontWeight: 700 }}>{totals.teamSales || 0} ({totals.connectedCalls > 0 ? `${totals.conversionPct}%` : '-'})</div>
            </div>
          </div>

          {/* Telecaller Table */}
          <div style={{ overflowX: 'auto', background: 'var(--bg-secondary)', borderRadius: '10px', border: '1px solid var(--border-color)' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--border-color)', textAlign: 'left' }}>
                  <th style={{ padding: '12px' }}>Rank</th>
                  <th style={{ padding: '12px', cursor: 'pointer' }} onClick={() => toggleSort('name')}>Telecaller</th>
                  <th style={{ padding: '12px', cursor: 'pointer' }} onClick={() => toggleSort('workingSeconds')}>Working Time</th>
                  <th style={{ padding: '12px', cursor: 'pointer' }} onClick={() => toggleSort('callingSeconds')}>Calling Time</th>
                  <th style={{ padding: '12px', cursor: 'pointer' }} onClick={() => toggleSort('totalCalls')}>Calls (Conn / Not)</th>
                  <th style={{ padding: '12px' }}>Avg Dur</th>
                  <th style={{ padding: '12px', cursor: 'pointer' }} onClick={() => toggleSort('callingEfficiencyPct')}>Efficiency %</th>
                  <th style={{ padding: '12px', cursor: 'pointer' }} onClick={() => toggleSort('talkTimeUtilisationPct')}>Utilisation %</th>
                  <th style={{ padding: '12px', cursor: 'pointer' }} onClick={() => toggleSort('sales')}>Sales / Team</th>
                  <th style={{ padding: '12px', cursor: 'pointer' }} onClick={() => toggleSort('conversionPct')}>Conv %</th>
                  <th style={{ padding: '12px' }}>Sync Status</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr><td colSpan={11} style={{ padding: '24px', textAlign: 'center' }}>Loading...</td></tr>
                ) : telecallers.length === 0 ? (
                  <tr><td colSpan={11} style={{ padding: '24px', textAlign: 'center' }}>No telecallers found.</td></tr>
                ) : (
                  telecallers.map((t) => (
                    <tr
                      key={t.id}
                      onClick={() => openDetail(t.id)}
                      style={{ borderBottom: '1px solid var(--border-color)', cursor: 'pointer' }}
                    >
                      <td style={{ padding: '12px', fontWeight: 700 }}>#{t.rank}</td>
                      <td style={{ padding: '12px' }}>
                        <div style={{ fontWeight: 600 }}>{t.name}</div>
                        <div style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>{t.email}</div>
                      </td>
                      <td style={{ padding: '12px' }}>{formatDuration(t.workingSeconds)}</td>
                      <td style={{ padding: '12px' }}>{formatDuration(t.callingSeconds)}</td>
                      <td style={{ padding: '12px' }}>{t.totalCalls} ({t.connectedCalls} / {t.notConnectedCalls})</td>
                      <td style={{ padding: '12px' }}>{t.connectedCalls > 0 ? formatDuration(t.avgCallDurationSeconds) : '-'}</td>
                      <td style={{ padding: '12px' }}>{t.totalCalls > 0 ? `${t.callingEfficiencyPct}%` : '-'}</td>
                      <td style={{ padding: '12px' }}>{t.workingSeconds > 0 ? `${t.talkTimeUtilisationPct}%` : '-'}</td>
                      <td style={{ padding: '12px' }}>{t.salesDisplay} ({t.salesSharePct}%)</td>
                      <td style={{ padding: '12px' }}>{t.connectedCalls > 0 ? `${t.conversionPct}%` : '-'}</td>
                      <td style={{ padding: '12px' }}>
                        {t.isIncomplete && (
                          <span style={{ padding: '2px 6px', borderRadius: '6px', background: 'rgba(245, 158, 11, 0.15)', color: '#f59e0b', fontSize: '11px', marginRight: '4px' }}>
                            Incomplete
                          </span>
                        )}
                        <span style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>
                          {t.lastSyncedAt ? new Date(t.lastSyncedAt).toLocaleTimeString() : 'Never'}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {subTab === 'devices' && (
        <div style={{ overflowX: 'auto', background: 'var(--bg-secondary)', borderRadius: '10px', border: '1px solid var(--border-color)' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--border-color)', textAlign: 'left' }}>
                <th style={{ padding: '12px' }}>Telecaller</th>
                <th style={{ padding: '12px' }}>Device</th>
                <th style={{ padding: '12px' }}>App Version</th>
                <th style={{ padding: '12px' }}>Permissions</th>
                <th style={{ padding: '12px' }}>Last Sync</th>
                <th style={{ padding: '12px' }}>Status</th>
                <th style={{ padding: '12px' }}>Action</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={7} style={{ padding: '24px', textAlign: 'center' }}>Loading devices...</td></tr>
              ) : (devicesData?.devices || []).length === 0 ? (
                <tr><td colSpan={7} style={{ padding: '24px', textAlign: 'center' }}>No registered devices yet.</td></tr>
              ) : (
                (devicesData?.devices || []).map((d) => (
                  <tr key={d.id} style={{ borderBottom: '1px solid var(--border-color)' }}>
                    <td style={{ padding: '12px' }}>
                      <div style={{ fontWeight: 600 }}>{d.telecallerName}</div>
                      <div style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>{d.telecallerEmail}</div>
                    </td>
                    <td style={{ padding: '12px' }}>{d.platform} ({d.deviceUid?.slice(0, 8)}...)</td>
                    <td style={{ padding: '12px' }}>{d.appVersion || '-'}</td>
                    <td style={{ padding: '12px' }}>
                      <span style={{ marginRight: '8px', color: d.permissions?.usageAccess ? '#10b981' : '#f59e0b' }}>
                        Usage: {d.permissions?.usageAccess ? 'OK' : 'Missing'}
                      </span>
                      <span style={{ color: d.permissions?.callLog ? '#10b981' : '#f59e0b' }}>
                        CallLog: {d.permissions?.callLog ? 'OK' : 'Missing'}
                      </span>
                    </td>
                    <td style={{ padding: '12px' }}>
                      {d.lastSyncAt ? new Date(d.lastSyncAt).toLocaleString() : 'Never'}
                    </td>
                    <td style={{ padding: '12px' }}>
                      {d.revokedAt ? (
                        <span style={{ color: '#ef4444', fontWeight: 600 }}>Revoked</span>
                      ) : d.staleDuringShift ? (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', color: '#ef4444', fontWeight: 600 }}>
                          <ShieldAlert size={14} /> Not syncing in shift
                        </span>
                      ) : (
                        <span style={{ color: '#10b981' }}>Active</span>
                      )}
                    </td>
                    <td style={{ padding: '12px' }}>
                      {!d.revokedAt && (
                        <button
                          onClick={() => handleRevokeDevice(d.id, d.userId)}
                          style={{ padding: '6px 10px', borderRadius: '6px', background: '#ef4444', color: '#fff', border: 'none', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                        >
                          <Ban size={13} /> Revoke
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Telecaller Detail Modal */}
      {detail && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 1000, padding: '20px' }}>
          <div style={{ width: '100%', maxWidth: '860px', maxHeight: '90vh', overflowY: 'auto', background: 'var(--bg-primary)', borderRadius: '12px', padding: '24px', border: '1px solid var(--border-color)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <h2 style={{ margin: 0 }}>{detailLoading ? 'Loading...' : `${detail.telecaller?.name} — Timeline & Calls`}</h2>
              <button onClick={() => setDetail(null)} style={{ background: 'transparent', border: 'none', color: 'var(--text-primary)', cursor: 'pointer' }}>
                <X size={20} />
              </button>
            </div>
            {!detailLoading && detail.telecaller && (
              <>
                <h4 style={{ display: 'flex', alignItems: 'center', gap: '6px' }}><Clock size={16} /> Day Timeline ({detail.timelineDate})</h4>
                <div style={{ marginBottom: '16px', fontSize: '13px' }}>
                  {(detail.timeline?.workSessions || []).length === 0 ? (
                    <p style={{ color: 'var(--text-secondary)' }}>No punch-in sessions recorded on {detail.timelineDate}.</p>
                  ) : (
                    detail.timeline.workSessions.map((ws) => (
                      <div key={ws.id} style={{ padding: '6px 0', borderBottom: '1px solid var(--border-color)' }}>
                        Punch In: <b>{new Date(ws.punch_in_at).toLocaleTimeString()}</b> — Punch Out:{' '}
                        <b>{ws.punch_out_at ? new Date(ws.punch_out_at).toLocaleTimeString() : 'Active'}</b>
                      </div>
                    ))
                  )}
                </div>

                <h4 style={{ display: 'flex', alignItems: 'center', gap: '6px' }}><TrendingUp size={16} /> Daily Trend</h4>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'flex-end', height: '100px', marginBottom: '16px', padding: '10px', background: 'var(--bg-secondary)', borderRadius: '8px' }}>
                  {(detail.trend || []).map((tr) => (
                    <div key={tr.date} style={{ flex: 1, textAlign: 'center' }}>
                      <div style={{ fontSize: '10px' }}>{tr.total_calls}c</div>
                      <div style={{ height: `${Math.min(60, Math.max(4, Number(tr.total_calls) * 3))}px`, background: '#6366f1', borderRadius: '4px', margin: '4px auto', width: '16px' }} />
                      <div style={{ fontSize: '10px', color: 'var(--text-secondary)' }}>{String(tr.date).slice(5)}</div>
                    </div>
                  ))}
                </div>

                <h4 style={{ display: 'flex', alignItems: 'center', gap: '6px' }}><PhoneCall size={16} /> Synced Calls ({(detail.calls || []).length})</h4>
                <div style={{ maxHeight: '260px', overflowY: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
                    <thead>
                      <tr style={{ borderBottom: '1px solid var(--border-color)', textAlign: 'left' }}>
                        <th style={{ padding: '8px' }}>Lead</th>
                        <th style={{ padding: '8px' }}>Number</th>
                        <th style={{ padding: '8px' }}>Direction</th>
                        <th style={{ padding: '8px' }}>Status</th>
                        <th style={{ padding: '8px' }}>Duration</th>
                        <th style={{ padding: '8px' }}>Time</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(detail.calls || []).map((c) => (
                        <tr key={c.id} style={{ borderBottom: '1px solid var(--border-color)' }}>
                          <td style={{ padding: '8px' }}>{c.contact_name || '-'}</td>
                          <td style={{ padding: '8px' }}>{c.phone_number}</td>
                          <td style={{ padding: '8px' }}>{c.direction}</td>
                          <td style={{ padding: '8px' }}>{c.status}</td>
                          <td style={{ padding: '8px' }}>{formatDuration(c.duration_seconds)}</td>
                          <td style={{ padding: '8px' }}>{new Date(c.start_at).toLocaleString()}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
