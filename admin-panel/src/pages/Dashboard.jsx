import React, { useEffect, useState, useRef } from 'react';
import API_BASE_URL from '../config/api';
import { 
  PhoneCall, 
  PhoneOff, 
  Hourglass, 
  Briefcase,
  Trophy,
  History,
  Volume2,
  ArrowUpRight,
  Bell,
  Settings,
  Play,
  IndianRupee,
  Users,
  Trash2,
  TrendingUp,
  Phone,
  PhoneIncoming,
  PhoneOutgoing,
  PhoneMissed,
  Building2,
  Calendar,
  CalendarDays,
  Contact2,
  LayoutGrid,
  X
} from 'lucide-react';

const decodeToken = (token) => {
  if (!token) return null;
  try {
    const base64Url = token.split('.')[1];
    const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
    const jsonPayload = decodeURIComponent(
      atob(base64)
        .split('')
        .map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
        .join('')
    );
    return JSON.parse(jsonPayload);
  } catch (e) {
    console.error('Error decoding token:', e);
    return null;
  }
};

const DemoValidityBadge = ({ subscriptionEnd }) => {
  const [timeLeft, setTimeLeft] = useState('');

  useEffect(() => {
    if (!subscriptionEnd) {
      setTimeLeft('Calculating...');
      return;
    }

    const updateTimer = () => {
      const now = new Date();
      let expiryStr = subscriptionEnd;
      if (!expiryStr.includes('Z') && !expiryStr.includes('T')) {
        expiryStr = expiryStr.replace(' ', 'T') + 'Z';
      }
      const expiry = new Date(expiryStr);
      const diffMs = expiry - now;

      if (diffMs <= 0) {
        setTimeLeft('Expired');
        return;
      }

      const days = Math.floor(diffMs / (1000 * 60 * 60 * 24));
      const hours = Math.floor((diffMs % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
      const minutes = Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60));
      const seconds = Math.floor((diffMs % (1000 * 60)) / 1000);

      const parts = [];
      if (days > 0) parts.push(`${days}d`);
      if (hours > 0 || days > 0) parts.push(`${hours}h`);
      if (minutes > 0 || hours > 0 || days > 0) parts.push(`${minutes}m`);
      parts.push(`${seconds}s`);

      setTimeLeft(parts.join(' '));
    };

    updateTimer();
    const interval = setInterval(updateTimer, 1000);

    return () => clearInterval(interval);
  }, [subscriptionEnd]);

  if (!timeLeft) return null;

  return (
    <div style={{
      display: 'inline-flex',
      alignItems: 'center',
      gap: '6px',
      padding: '6px 12px',
      borderRadius: '8px',
      backgroundColor: 'rgba(239, 68, 68, 0.1)',
      border: '1px solid rgba(239, 68, 68, 0.35)',
      color: '#ef4444',
      fontSize: '0.82rem',
      fontWeight: '700',
    }}>
      <span style={{ fontSize: '1rem', display: 'flex', alignItems: 'center' }}>⏳</span>
      <span>Demo Workspace Validity: <span style={{ fontFamily: 'monospace', fontWeight: '800' }}>{timeLeft}</span></span>
    </div>
  );
};

const Dashboard = ({ setActiveTab, theme, user }) => {
  const isLight = theme === 'light';
  const decoded = decodeToken(localStorage.getItem('token'));
  const activeUser = user || decoded;
  const [data, setData] = useState(null);
  const [recentLogs, setRecentLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [selectedTelecaller, setSelectedTelecaller] = useState('');
  const [selectedDate, setSelectedDate] = useState(() => {
    const d = new Date();
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  });
  const [dateMode, setDateMode] = useState('day'); // 'day' or 'month'

  const handleDateModeChange = (mode) => {
    setDateMode(mode);
    const d = new Date();
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    if (mode === 'day') {
      const day = String(d.getDate()).padStart(2, '0');
      setSelectedDate(`${year}-${month}-${day}`);
    } else {
      setSelectedDate(`${year}-${month}`);
    }
  };

  const [showSettings, setShowSettings] = useState(false);
  const [showNotifications, setShowNotifications] = useState(false);
  const [notifications, setNotifications] = useState([]);
  const [toasts, setToasts] = useState([]);
  const seenNotificationIdsRef = useRef(new Set());
  const isFirstLoadNotificationsRef = useRef(true);

  const triggerToast = (message, type) => {
    // Toast popups are disabled per user request
    return;
  };

  const [activeRecordingUrl, setActiveRecordingUrl] = useState(null);
  
  // Settings values (load from localStorage or use defaults)
  const [dialDelay, setDialDelay] = useState(localStorage.getItem('setting_dialDelay') || '5');
  const [maxRetries, setMaxRetries] = useState(localStorage.getItem('setting_maxRetries') || '3');
  const [recordingLimit, setRecordingLimit] = useState(localStorage.getItem('setting_recordingLimit') || '100');

  const parseDbDate = (dateString) => {
    if (!dateString) return new Date();
    if (typeof dateString === 'string') {
      if (!dateString.endsWith('Z') && !dateString.includes('+') && !dateString.includes('GMT')) {
        const isoString = dateString.replace(' ', 'T') + 'Z';
        const parsed = new Date(isoString);
        if (!isNaN(parsed.getTime())) {
          return parsed;
        }
      }
    }
    return new Date(dateString);
  };

  const getHourlyCounts = (logs) => {
    const counts = { '9AM': 0, '10AM': 0, '11AM': 0, '12PM': 0, '1PM': 0 };
    if (!logs || logs.length === 0) {
      return { '9AM': 1, '10AM': 4, '11AM': 3, '12PM': 2, '1PM': 1 };
    }
    logs.forEach(log => {
      if (!log.called_at) return;
      const date = parseDbDate(log.called_at);
      const hour = date.getHours();
      if (hour === 9) counts['9AM']++;
      else if (hour === 10) counts['10AM']++;
      else if (hour === 11) counts['11AM']++;
      else if (hour === 12) counts['12PM']++;
      else if (hour === 13) counts['1PM']++;
    });
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    if (total === 0) {
      return { '9AM': 1, '10AM': 4, '11AM': 3, '12PM': 2, '1PM': 1 };
    }
    return counts;
  };

  const formatTimeAgo = (dateString) => {
    const date = parseDbDate(dateString);
    const now = new Date();
    const diffMs = now - date;
    const diffSecs = Math.max(0, Math.floor(diffMs / 1000));
    const diffMins = Math.floor(diffSecs / 60);
    const diffHours = Math.floor(diffMins / 60);
    const diffDays = Math.floor(diffHours / 24);

    if (diffSecs < 10) return 'just now';
    if (diffSecs < 60) return `${diffSecs}s ago`;
    if (diffMins < 60) return `${diffMins}m ago`;
    if (diffHours < 24) return `${diffHours}h ago`;
    return `${diffDays}d ago`;
  };

  const handleDeleteNotification = async (id) => {
    try {
      const res = await fetch(`${API_BASE_URL}/api/notifications/${id}`, {
        method: 'DELETE',
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('token')}`
        }
      });
      if (res.ok) {
        setNotifications(prev => prev.filter(n => n.id !== id));
      }
    } catch (err) {
      console.error('Delete notification error:', err);
    }
  };

  const handleClearAllNotifications = async () => {
    try {
      const res = await fetch(`${API_BASE_URL}/api/notifications`, {
        method: 'DELETE',
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('token')}`
        }
      });
      if (res.ok) {
        setNotifications([]);
      }
    } catch (err) {
      console.error('Clear all notifications error:', err);
    }
  };
  
  const handleSaveSettings = (e) => {
    e.preventDefault();
    localStorage.setItem('setting_dialDelay', dialDelay);
    localStorage.setItem('setting_maxRetries', maxRetries);
    localStorage.setItem('setting_recordingLimit', recordingLimit);
    setShowSettings(false);
    alert('Operational settings updated successfully!');
  };

  const fetchDashboardData = async () => {
    try {
      const headers = {
        'Authorization': `Bearer ${localStorage.getItem('token')}`
      };

      // If Superadmin, fetch company stats and company details in parallel
      if (activeUser && activeUser.companyRegNum === null) {
        const [statsRes, companiesRes] = await Promise.all([
          fetch(`${API_BASE_URL}/api/auth/superadmin-stats`, { headers }),
          fetch(`${API_BASE_URL}/api/auth/companies`, { headers })
        ]);
        
        if (!statsRes.ok || !companiesRes.ok) {
          throw new Error('Failed to retrieve platform analytics');
        }
        
        const superStats = await statsRes.json();
        const companiesList = await companiesRes.json();
        
        setData({
          ...superStats,
          companies: companiesList
        });
        return;
      }

      // Prepare query params with selectedTelecaller and selectedDate
      const paramsArray = [];
      if (selectedTelecaller) {
        paramsArray.push(`telecallerId=${selectedTelecaller}`);
      }
      if (selectedDate && activeUser && activeUser.companyRegNum !== null) {
        paramsArray.push(`date=${selectedDate}`);
      }
      const queryParams = paramsArray.length > 0 ? `?${paramsArray.join('&')}` : '';

      // Fetch analytics, logs, and notifications in parallel
      const [analyticsRes, logsRes, notificationsRes] = await Promise.all([
        fetch(`${API_BASE_URL}/api/call-logs/analytics${queryParams}`, { headers }),
        fetch(`${API_BASE_URL}/api/call-logs${queryParams}`, { headers }),
        fetch(`${API_BASE_URL}/api/notifications`, { headers })
      ]);

      if (!analyticsRes.ok || !logsRes.ok) {
        throw new Error('Failed to retrieve dashboard analytics');
      }

      const analyticsData = await analyticsRes.json();
      const logsData = await logsRes.json();
      
      let notificationsData = [];
      if (notificationsRes.ok) {
        notificationsData = await notificationsRes.json();
      }

      setData(analyticsData);
      setRecentLogs(logsData.slice(0, 5)); // Only show the 5 most recent calls

      // Real-time Toast alerts for status transitions
      if (notificationsData && notificationsData.length > 0) {
        if (isFirstLoadNotificationsRef.current) {
          notificationsData.forEach(n => {
            seenNotificationIdsRef.current.add(n.id);
            // If the notification was created within the last 15 seconds, trigger a toast popup
            const notifyDate = parseDbDate(n.created_at);
            const diffMs = new Date() - notifyDate;
            if (diffMs > 0 && diffMs < 15000) {
              const msgLower = n.message.toLowerCase();
              if (msgLower.includes('online') || msgLower.includes('offline')) {
                const toastType = msgLower.includes('online') ? 'success' : 'warning';
                // triggerToast(n.message, toastType); // Disabled pop notifications per user request
              }
            }
          });
          isFirstLoadNotificationsRef.current = false;
        } else {
          const newNotifications = notificationsData.filter(n => !seenNotificationIdsRef.current.has(n.id));
          if (newNotifications.length > 0) {
            newNotifications.forEach(n => {
              seenNotificationIdsRef.current.add(n.id);
              const msgLower = n.message.toLowerCase();
              if (msgLower.includes('online') || msgLower.includes('offline')) {
                const toastType = msgLower.includes('online') ? 'success' : 'warning';
                // triggerToast(n.message, toastType); // Disabled pop notifications per user request
              }
            });
          }
        }
      }

      setNotifications(notificationsData);
    } catch (err) {
      console.error('Error fetching dashboard data:', err);
      setData(null);
      setRecentLogs([]);
      setError(null);
    } finally {
      if (loading) setLoading(false);
    }
  };

  const handleDeleteCompany = async (companyId, companyName) => {
    if (!window.confirm(`Are you sure you want to delete "${companyName}"? This will permanently delete their database, and their administrators and telecallers will not be able to log in.`)) {
      return;
    }

    try {
      const response = await fetch(`${API_BASE_URL}/api/auth/companies/${companyId}`, {
        method: 'DELETE',
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('token')}`
        }
      });

      const result = await response.json();

      if (!response.ok) {
        throw new Error(result.error || 'Failed to delete company.');
      }

      alert(result.message || 'Company deleted successfully.');
      fetchDashboardData();
    } catch (err) {
      alert(`Error deleting company: ${err.message}`);
    }
  };

  useEffect(() => {
    const token = localStorage.getItem('token');
    if (!token) return;

    // Connect to Server-Sent Events stream for real-time notifications
    const streamUrl = `${API_BASE_URL}/api/notifications/stream?token=${encodeURIComponent(token)}`;
    const eventSource = new EventSource(streamUrl);

    eventSource.onmessage = (event) => {
      try {
        const newNotification = JSON.parse(event.data);
        if (newNotification && newNotification.id) {
          // Check if we have already seen this notification
          if (!seenNotificationIdsRef.current.has(newNotification.id)) {
            seenNotificationIdsRef.current.add(newNotification.id);
            
            // Add to the top of notifications list
            setNotifications(prev => [newNotification, ...prev]);

            // Trigger beautiful real-time toast popup for online/offline events
            const msgLower = newNotification.message.toLowerCase();
            if (msgLower.includes('online') || msgLower.includes('offline')) {
              const toastType = msgLower.includes('online') ? 'success' : 'warning';
              // triggerToast(newNotification.message, toastType); // Disabled pop notifications per user request
            }
          }
        }
      } catch (err) {
        console.error('Error parsing SSE event data:', err);
      }
    };

    eventSource.onerror = (err) => {
      console.warn('SSE stream encountered error, closing and will retry on next poll:', err);
      eventSource.close();
    };

    return () => {
      eventSource.close();
    };
  }, []);

  useEffect(() => {
    fetchDashboardData();
    // Poll analytics every 8 seconds for real-time monitoring
    const interval = setInterval(fetchDashboardData, 8000);
    return () => clearInterval(interval);
  }, [selectedTelecaller, selectedDate]);

  const formatDuration = (seconds) => {
    if (!seconds) return '0s';
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    
    const parts = [];
    if (h > 0) parts.push(`${h}h`);
    if (m > 0) parts.push(`${m}m`);
    if (s > 0 || parts.length === 0) parts.push(`${s}s`);
    return parts.join(' ');
  };

  if (loading && !data) {
    return <div style={{ color: 'var(--text-primary)', textAlign: 'center', marginTop: '4rem' }}>Loading Dashboard Analytics...</div>;
  }

  const safeData = data || {
    overview: {
      total_contacts: 0,
      connected_calls: 0,
      non_connected_calls: 0,
      received_calls: 0,
      missed_calls: 0,
      total_talk_time: 0
    },
    callers: [],
    campaigns: [],
    companies: [],
    totalCompanies: 0,
    totalTelecallers: 0
  };

  // Superadmin dashboard early return
  if (activeUser && (activeUser.companyRegNum === null || activeUser.email === 'tellecaller111@eazzio.com')) {
    const totalAnnualRevenue = safeData.companies
      ? safeData.companies.reduce((sum, comp) => {
          const plan = comp.plan_type || 'monthly';
          const seats = comp.no_of_telecallers || 0;
          let planPrice = 0;
          if (plan === 'basic') {
            planPrice = seats * 29 * 12;
          } else if (plan === 'starter') {
            planPrice = seats * 49 * 12;
          } else if (plan === 'growth') {
            planPrice = seats * 99 * 12;
          } else if (plan === 'demo') {
            planPrice = 0;
          } else if (plan === 'annual') {
            planPrice = seats * 49 * 12;
          } else {
            planPrice = seats * 59 * 12;
          }
          const isRecEnabled = comp.call_recording_enabled === 1 || comp.call_recording_enabled === true;
          if ((plan === 'starter' || plan === 'monthly') && isRecEnabled) {
            planPrice += 3999;
          }
          return sum + planPrice;
        }, 0)
      : 0;

    const starterPlanCount = safeData.companies
      ? safeData.companies.filter(c => (c.plan_type || 'monthly') === 'monthly').length
      : 0;

    const growthPlanCount = safeData.companies
      ? safeData.companies.filter(c => c.plan_type === 'annual').length
      : 0;

    const formatDateStr = (dateString) => {
      if (!dateString) return 'N/A';
      try {
        const date = new Date(dateString);
        if (isNaN(date.getTime())) return 'N/A';
        return date.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
      } catch (err) {
        return 'N/A';
      }
    };

    const isCompanyExpired = (dateString) => {
      if (!dateString) return false;
      try {
        const expiry = new Date(dateString);
        if (isNaN(expiry.getTime())) return false;
        return expiry < new Date();
      } catch (e) {
        return false;
      }
    };

    return (
      <div>
        <div style={{ ...styles.dashboardHeader, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <h1 style={{ margin: 0 }}>Eazzio Platform Administration</h1>
            <p className="subtitle" style={{ marginTop: '6px' }}>Consolidated platform metrics, company registrations, and billing.</p>
          </div>
          <div style={{
            padding: '6px 14px',
            borderRadius: '8px',
            border: isLight ? '1px solid rgba(14, 165, 233, 0.4)' : '1px solid rgba(56, 189, 248, 0.4)',
            backgroundColor: isLight ? 'rgba(14, 165, 233, 0.08)' : 'rgba(56, 189, 248, 0.08)',
            color: isLight ? '#0284c7' : '#38bdf8',
            fontSize: '0.85rem',
            fontWeight: '700',
            letterSpacing: '1px',
            textTransform: 'uppercase'
          }}>
            SUPERADMIN
          </div>
        </div>

        {/* Grid Cards */}
        <div className="grid-stats" style={{ marginBottom: '2.5rem', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '1.5rem' }}>
          {/* Card 1: Total Registered Companies */}
          <div className="glass-card stat-card stat-card-purple" style={{
            display: 'flex',
            flexDirection: 'row',
            alignItems: 'center',
            gap: '1rem',
            padding: '1.5rem',
            border: '1px solid var(--border-color)'
          }}>
            <div className="stat-icon-wrapper" style={{ width: '48px', height: '48px', borderRadius: '50%', backgroundColor: 'rgba(124, 58, 237, 0.12)', color: '#7c3aed', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
              <Building2 size={22} />
            </div>
            <div className="stat-info" style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
              <span className="stat-label" style={{ fontSize: '0.85rem', fontWeight: '500', color: 'var(--text-muted)' }}>Registered Companies</span>
              <span className="stat-value" style={{ fontSize: '1.75rem', fontWeight: '800', color: '#7c3aed' }}>{safeData.totalCompanies || 0}</span>
            </div>
          </div>

          {/* Card 2: Total Platform Telecallers */}
          <div className="glass-card stat-card stat-card-green" style={{
            display: 'flex',
            flexDirection: 'row',
            alignItems: 'center',
            gap: '1rem',
            padding: '1.5rem',
            border: '1px solid var(--border-color)'
          }}>
            <div className="stat-icon-wrapper" style={{ width: '48px', height: '48px', borderRadius: '50%', backgroundColor: 'rgba(16, 185, 129, 0.12)', color: '#10b981', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
              <Users size={22} />
            </div>
            <div className="stat-info" style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
              <span className="stat-label" style={{ fontSize: '0.85rem', fontWeight: '500', color: 'var(--text-muted)' }}>Total Platform Telecallers</span>
              <span className="stat-value" style={{ fontSize: '1.75rem', fontWeight: '800', color: '#10b981' }}>{safeData.totalTelecallers || 0}</span>
            </div>
          </div>

          {/* Card 3: Est. Annual Revenue */}
          <div className="glass-card stat-card stat-card-teal" style={{
            display: 'flex',
            flexDirection: 'row',
            alignItems: 'center',
            gap: '1rem',
            padding: '1.5rem',
            border: '1px solid var(--border-color)'
          }}>
            <div className="stat-icon-wrapper" style={{ width: '48px', height: '48px', borderRadius: '50%', backgroundColor: 'rgba(13, 148, 136, 0.12)', color: '#0d9488', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
              <IndianRupee size={22} />
            </div>
            <div className="stat-info" style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
              <span className="stat-label" style={{ fontSize: '0.85rem', fontWeight: '500', color: 'var(--text-muted)' }}>Est. Annual Revenue</span>
              <span className="stat-value" style={{ fontSize: '1.75rem', fontWeight: '800', color: '#0d9488' }}>₹{totalAnnualRevenue.toLocaleString('en-IN')}</span>
            </div>
          </div>

        </div>

        {/* Company details list with telecaller count */}
        <div className="glass-card" style={{ padding: '1.75rem', overflowX: 'auto', marginBottom: '2.5rem' }}>
          <h2 style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '1.5rem', fontSize: '1.25rem', color: 'var(--text-primary)' }}>
            <div style={{ width: '6px', height: '24px', backgroundColor: 'var(--color-primary)', borderRadius: '9999px' }}></div>
            Registered Company Directory
          </h2>

          <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--border-color)' }}>
                <th style={{ padding: '12px 16px', color: 'var(--text-muted)', fontSize: '0.82rem', fontWeight: '700', textTransform: 'uppercase' }}>Company Name</th>
                <th style={{ padding: '12px 16px', color: 'var(--text-muted)', fontSize: '0.82rem', fontWeight: '700', textTransform: 'uppercase' }}>Reg Code</th>
                <th style={{ padding: '12px 16px', color: 'var(--text-muted)', fontSize: '0.82rem', fontWeight: '700', textTransform: 'uppercase' }}>Business</th>
                <th style={{ padding: '12px 16px', color: 'var(--text-muted)', fontSize: '0.82rem', fontWeight: '700', textTransform: 'uppercase' }}>Admin Details</th>
                <th style={{ padding: '12px 16px', color: 'var(--text-muted)', fontSize: '0.82rem', fontWeight: '700', textTransform: 'uppercase' }}>Plan Type</th>
                <th style={{ padding: '12px 16px', color: 'var(--text-muted)', fontSize: '0.82rem', fontWeight: '700', textTransform: 'uppercase' }}>Seats / Callers</th>
                <th style={{ padding: '12px 16px', color: 'var(--text-muted)', fontSize: '0.82rem', fontWeight: '700', textTransform: 'uppercase' }}>Subscription Expiry</th>
                <th style={{ padding: '12px 16px', color: 'var(--text-muted)', fontSize: '0.82rem', fontWeight: '700', textTransform: 'uppercase', textAlign: 'center' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {safeData.companies && safeData.companies.map((comp) => {
                const expired = isCompanyExpired(comp.subscription_end);
                return (
                  <tr key={comp.id} style={{ borderBottom: '1px solid var(--border-color)', transition: 'background-color 0.2s' }} className="table-row-hover">
                    <td style={{ padding: '16px', fontSize: '0.92rem', color: 'var(--text-primary)', fontWeight: '700' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                        <div style={{ width: '32px', height: '32px', borderRadius: '8px', backgroundColor: 'var(--color-primary-glow)', color: 'var(--color-primary)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: '700' }}>
                          {comp.name.charAt(0).toUpperCase()}
                        </div>
                        {comp.name}
                      </div>
                    </td>
                    <td style={{ padding: '16px', fontSize: '0.92rem', color: 'var(--color-primary)', fontFamily: 'monospace', fontWeight: '700' }}>
                      {comp.reg_num}
                    </td>
                    <td style={{ padding: '16px', fontSize: '0.92rem', color: 'var(--text-secondary)' }}>
                      {comp.nature}
                    </td>
                    <td style={{ padding: '16px', fontSize: '0.92rem', color: 'var(--text-secondary)' }}>
                      <div style={{ display: 'flex', flexDirection: 'column' }}>
                        <span>{comp.admin_email}</span>
                        <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>PW: {comp.admin_plain_password || 'encrypted'}</span>
                      </div>
                    </td>
                    <td style={{ padding: '16px', fontSize: '0.92rem' }}>
                      <span style={{
                        fontSize: '0.72rem',
                        fontWeight: '800',
                        textTransform: 'uppercase',
                        padding: '4px 8px',
                        borderRadius: '6px',
                        backgroundColor: comp.plan_type === 'basic' 
                          ? 'rgba(99, 102, 241, 0.12)' 
                          : comp.plan_type === 'starter' 
                            ? 'rgba(16, 185, 129, 0.12)' 
                            : comp.plan_type === 'growth' 
                              ? 'rgba(168, 85, 247, 0.12)' 
                              : comp.plan_type === 'demo' 
                                ? 'rgba(245, 158, 11, 0.12)' 
                                : comp.plan_type === 'annual' 
                                  ? 'rgba(37, 99, 235, 0.12)' 
                                  : 'rgba(124, 58, 237, 0.12)',
                        color: comp.plan_type === 'basic' 
                          ? '#6366f1' 
                          : comp.plan_type === 'starter' 
                            ? '#10b981' 
                            : comp.plan_type === 'growth' 
                              ? '#a855f7' 
                              : comp.plan_type === 'demo' 
                                ? '#f59e0b' 
                                : comp.plan_type === 'annual' 
                                  ? '#2563eb' 
                                  : '#7c3aed',
                        letterSpacing: '0.5px'
                      }}>
                        {comp.plan_type === 'basic' 
                          ? 'Basic (₹29)' 
                          : comp.plan_type === 'starter' 
                            ? 'Starter (₹49)' 
                            : comp.plan_type === 'growth' 
                              ? 'Growth (₹99)' 
                              : comp.plan_type === 'demo' 
                                ? 'Free Plan (₹0)' 
                                : comp.plan_type === 'annual' 
                                  ? 'Growth (Legacy ₹49)' 
                                  : 'Starter (Legacy ₹59)'}
                      </span>
                    </td>
                    <td style={{ padding: '16px', fontSize: '0.9rem', color: '#10b981', fontWeight: '800' }}>
                      {comp.telecaller_count || 0} added / {comp.no_of_telecallers || 0} seats
                    </td>
                    <td style={{ padding: '16px', fontSize: '0.92rem' }}>
                      <span style={{
                        fontSize: '0.8rem',
                        fontWeight: '700',
                        color: expired ? '#ef4444' : 'var(--text-secondary)',
                        backgroundColor: expired ? 'rgba(239, 68, 68, 0.1)' : 'transparent',
                        padding: expired ? '4px 8px' : 0,
                        borderRadius: expired ? '6px' : 0,
                      }}>
                        {expired ? `EXPIRED: ${formatDateStr(comp.subscription_end)}` : formatDateStr(comp.subscription_end)}
                      </span>
                    </td>
                    <td style={{ padding: '16px', textAlign: 'center' }}>
                      <button
                        onClick={() => handleDeleteCompany(comp.id, comp.name)}
                        style={{
                          background: 'transparent',
                          border: 'none',
                          color: '#ef4444',
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          padding: '6px',
                          borderRadius: '6px',
                          transition: 'background-color 0.2s',
                        }}
                        onMouseEnter={(e) => e.currentTarget.style.backgroundColor = 'rgba(239, 68, 68, 0.1)'}
                        onMouseLeave={(e) => e.currentTarget.style.backgroundColor = 'transparent'}
                        title="Delete Company"
                      >
                        <Trash2 size={16} />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Toast Notification Container - Disabled per user request */}
        {/*
        <div className="toast-container">
          {toasts.map(toast => (
            <div key={toast.id} className={`toast-item toast-${toast.type}`}>
              <div className="toast-content">
                <div className={`toast-dot toast-dot-${toast.type}`} />
                <span className="toast-text">{toast.message}</span>
              </div>
              <button 
                className="toast-close-btn" 
                onClick={() => setToasts(prev => prev.filter(t => t.id !== toast.id))}
                title="Close notification"
              >
                <X size={15} />
              </button>
            </div>
          ))}
        </div>
        */}
      </div>
    );
  }

  const { overview, callers, campaigns } = safeData;
  const connectedCount = parseInt(overview.connected_calls || 0);
  const nonConnectedCount = parseInt(overview.non_connected_calls || 0);
  const receivedCount = parseInt(overview.received_calls || 0);
  const missedCount = parseInt(overview.missed_calls || 0);
  const totalCalls = connectedCount + nonConnectedCount + receivedCount + missedCount;
  const successfulCalls = connectedCount + receivedCount;
  const connectionRate = totalCalls > 0 ? Math.round((successfulCalls / totalCalls) * 100) : 0;
  const hasNoWorkThisMonth = false; // dateMode === 'month' && totalCalls === 0 && (!overview.total_talk_time || parseInt(overview.total_talk_time) === 0);

  // Sort telecallers by talktime to build the leaderboard
  const topCallers = [...callers].sort((a, b) => b.calling_time - a.calling_time);

  return (
    <div>
    <div style={styles.dashboardHeader} className="dashboard-header-row">
        <div style={{ display: 'flex', alignItems: 'center', gap: '1.25rem', flexWrap: 'wrap' }}>
          <div>
            <span style={{ fontSize: '0.8rem', fontWeight: '700', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Company Registration Code</span>
            {activeUser && activeUser.companyRegNum && (
              <h1 style={{ margin: '4px 0 0 0', fontSize: '1.5rem', fontWeight: '800', color: '#6366f1' }}>
                {activeUser.companyRegNum}
              </h1>
            )}
          </div>
          {activeUser && activeUser.companyRegNum && activeUser.companyRegNum.startsWith('EAZ-DEMO-') && (activeUser.planType ? activeUser.planType === 'demo' : true) && (
            <div style={{ marginTop: '12px' }}>
              <DemoValidityBadge subscriptionEnd={activeUser.subscriptionEnd} />
            </div>
          )}
        </div>
        <div style={styles.headerActions} className="dashboard-header-actions">
          {activeUser && activeUser.companyRegNum !== null && (
            <div className="dashboard-date-filter-wrapper" style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }} className="dashboard-date-filter-group">
                {/* Segmented control for Mode selection */}
                <div style={{ 
                  display: 'flex', 
                  alignItems: 'center', 
                  backgroundColor: 'var(--bg-secondary)', 
                  border: '1px solid var(--border-color)', 
                  borderRadius: '12px', 
                  padding: '2px', 
                  height: '38px', 
                  boxSizing: 'border-box',
                  gap: '2px'
                }}>
                  <button
                    type="button"
                    onClick={() => handleDateModeChange('day')}
                    style={{
                      padding: '0 10px',
                      borderRadius: '10px',
                      border: 'none',
                      fontSize: '0.75rem',
                      fontWeight: '700',
                      cursor: 'pointer',
                      backgroundColor: dateMode === 'day' ? '#6366f1' : 'transparent',
                      color: dateMode === 'day' ? '#ffffff' : 'var(--text-secondary)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '4px',
                      transition: 'all 0.2s ease',
                      height: '32px',
                      lineHeight: '32px',
                      outline: 'none'
                    }}
                    title="Filter by Specific Day"
                  >
                    <Calendar size={13} />
                    Day
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDateModeChange('month')}
                    style={{
                      padding: '0 10px',
                      borderRadius: '10px',
                      border: 'none',
                      fontSize: '0.75rem',
                      fontWeight: '700',
                      cursor: 'pointer',
                      backgroundColor: dateMode === 'month' ? '#6366f1' : 'transparent',
                      color: dateMode === 'month' ? '#ffffff' : 'var(--text-secondary)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '4px',
                      transition: 'all 0.2s ease',
                      height: '32px',
                      lineHeight: '32px',
                      outline: 'none'
                    }}
                    title="Filter by Whole Month"
                  >
                    <CalendarDays size={13} />
                    Month
                  </button>
                </div>

                {/* Date Input */}
                <div className="dashboard-date-input-container" style={{ display: 'flex', flexDirection: 'column', gap: '2px', position: 'relative' }}>
                  <input 
                    type={dateMode === 'day' ? 'date' : 'month'}
                    value={selectedDate}
                    onChange={(e) => setSelectedDate(e.target.value)}
                    style={{
                      ...styles.telecallerSelect,
                      minWidth: dateMode === 'day' ? '150px' : '130px',
                      paddingLeft: '32px',
                    }}
                    className="dashboard-date-select"
                    title={dateMode === 'day' ? "Select Date" : "Select Month"}
                  />
                  <Calendar 
                    size={14} 
                    color="var(--text-muted)" 
                    style={{ 
                      position: 'absolute', 
                      left: '10px', 
                      top: '12px', 
                      pointerEvents: 'none' 
                    }} 
                  />
                </div>
              </div>
              <span style={{ fontSize: '0.62rem', color: 'var(--text-muted)', textAlign: 'right', fontWeight: '500', marginTop: '2px' }}>
                Always updates at 12:00 AM
              </span>
            </div>
          )}
          <select
            value={selectedTelecaller}
            onChange={(e) => setSelectedTelecaller(e.target.value)}
            style={styles.telecallerSelect}
            className="dashboard-telecaller-select"
            title="Filter by Telecaller"
          >
            <option value="">All Telecallers</option>
            {data && data.callers && data.callers.map(caller => (
              <option key={caller.id} value={caller.id}>
                {caller.name}
              </option>
            ))}
          </select>
          <button 
            className="dashboard-action-icon-btn"
            style={{
              ...styles.headerActionBtn,
              backgroundColor: showNotifications ? 'rgba(124, 58, 237, 0.12)' : 'var(--bg-card)',
              borderColor: showNotifications ? 'var(--color-primary)' : 'var(--border-color)',
              color: showNotifications ? 'var(--color-secondary)' : 'var(--text-secondary)',
              position: 'relative'
            }} 
            onClick={() => { setShowNotifications(!showNotifications); setShowSettings(false); }}
            title="Notifications"
          >
            <Bell size={18} />
            {notifications.length > 0 && (
              <span style={{
                position: 'absolute',
                top: '-4px',
                right: '-4px',
                backgroundColor: '#ef4444',
                color: '#fff',
                fontSize: '0.65rem',
                fontWeight: 'bold',
                borderRadius: '50%',
                padding: '2px 5px',
                border: '2px solid var(--bg-card)',
                lineHeight: 1
              }}>
                {notifications.length}
              </span>
            )}
          </button>


          {/* Notifications Popover */}
          {showNotifications && (
            <div style={styles.notificationsPopover}>
              <h4 style={{ margin: '0 0 0.5rem 0', color: 'var(--text-primary)', borderBottom: '1px solid var(--border-color)', paddingBottom: '0.5rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span>Recent System Alerts</span>
                {notifications.length > 0 && (
                  <button 
                    onClick={handleClearAllNotifications}
                    style={{
                      background: 'none',
                      border: 'none',
                      color: 'var(--color-primary)',
                      fontSize: '0.75rem',
                      fontWeight: '700',
                      cursor: 'pointer',
                      padding: 0
                    }}
                  >
                    Clear All
                  </button>
                )}
              </h4>
              <div style={{ display: 'flex', flexDirection: 'column', maxHeight: '300px', overflowY: 'auto' }}>
                {notifications.length === 0 ? (
                  <div style={{ padding: '1rem', textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.85rem' }}>
                    No new alerts.
                  </div>
                ) : (
                  notifications.map(n => (
                    <div key={n.id} style={styles.notificationItem}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
                        <span style={{ fontSize: '0.85rem', fontWeight: '500', color: 'var(--text-primary)', flex: 1 }}>
                          {n.message}
                        </span>
                        <button
                          onClick={() => handleDeleteNotification(n.id)}
                          style={{
                            background: 'none',
                            border: 'none',
                            color: 'var(--text-muted)',
                            cursor: 'pointer',
                            fontSize: '0.75rem',
                            padding: '0 4px',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center'
                          }}
                          title="Dismiss alert"
                        >
                          ✕
                        </button>
                      </div>
                      <span style={styles.notificationTime}>
                        {formatTimeAgo(n.created_at)}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {hasNoWorkThisMonth ? (
        <div className="glass-card" style={{
          padding: '3.5rem 2rem',
          textAlign: 'center',
          marginTop: '1.5rem',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: '1.25rem',
          border: '1px dashed var(--border-color)',
          borderRadius: '16px',
          animation: 'fadeIn 0.3s ease'
        }}>
          <div style={{
            width: '64px',
            height: '64px',
            borderRadius: '50%',
            backgroundColor: 'rgba(99, 102, 241, 0.1)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: '#6366f1',
            marginBottom: '0.5rem'
          }}>
            <Calendar size={32} />
          </div>
          <h3 style={{ margin: 0, fontSize: '1.25rem', fontWeight: '700', color: 'var(--text-primary)' }}>
            No Work Done This Month
          </h3>
          <p style={{ margin: 0, fontSize: '0.9rem', color: 'var(--text-muted)', maxWidth: '300px', lineHeight: '1.5' }}>
            There is no telecalling or session history recorded for the selected month. Please choose another date or start a lead assignment.
          </p>
        </div>
      ) : (
        <>
          {/* Active Recording Sticky Player */}
      {activeRecordingUrl && (
        <div className="glass-card" style={styles.audioPlayerPanel}>
          <div style={styles.playerInfo}>
            <Volume2 size={20} color="#a855f7" className="bounce" />
            <span style={{ fontSize: '0.9rem', fontWeight: '600', color: 'var(--text-primary)' }}>Active Recording Playback</span>
          </div>
          <audio 
            src={activeRecordingUrl} 
            controls 
            autoPlay 
            style={styles.audioElement}
          />
          <button 
            onClick={() => setActiveRecordingUrl(null)}
            style={{
              padding: '6px 12px',
              fontSize: '0.8rem',
              borderRadius: '8px',
              border: '1px solid var(--border-color)',
              background: 'var(--bg-primary)',
              color: 'var(--text-primary)',
              cursor: 'pointer'
            }}
          >
            Close Player
          </button>
        </div>
      )}

      {/* Grid Cards */}
      <div className="grid-stats">
        {/* Total Leads Card */}
        <div className="glass-card stat-card stat-card-purple" style={{
          display: 'flex',
          flexDirection: 'row',
          alignItems: 'center',
          gap: '1rem',
          padding: '1.5rem',
          border: '1px solid var(--border-color)'
        }}>
          <div className="stat-icon-wrapper" style={{ width: '48px', height: '48px', borderRadius: '50%', backgroundColor: 'rgba(124, 58, 237, 0.12)', color: '#7c3aed', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
            <TrendingUp size={22} />
          </div>
          <div className="stat-info" style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
            <span className="stat-label" style={{ fontSize: '0.85rem', fontWeight: '500', color: 'var(--text-muted)' }}>Total Leads</span>
            <span className="stat-value" style={{ fontSize: '1.75rem', fontWeight: '800', color: '#7c3aed' }}>{overview.total_contacts || 0}</span>
          </div>
        </div>

        {/* Talk Time Card */}
        <div className="glass-card stat-card stat-card-blue" style={{
          display: 'flex',
          flexDirection: 'row',
          alignItems: 'center',
          gap: '1rem',
          padding: '1.5rem',
          border: '1px solid var(--border-color)'
        }}>
          <div className="stat-icon-wrapper" style={{ width: '48px', height: '48px', borderRadius: '50%', backgroundColor: 'rgba(37, 99, 235, 0.12)', color: '#2563eb', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
            <Phone size={22} />
          </div>
          <div className="stat-info" style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
            <span className="stat-label" style={{ fontSize: '0.85rem', fontWeight: '500', color: 'var(--text-muted)' }}>Talk Time</span>
            <span className="stat-value" style={{ fontSize: '1.75rem', fontWeight: '800', color: '#2563eb' }}>{formatDuration(overview.total_talk_time)}</span>
          </div>
        </div>

        {/* Connected Card */}
        <div className="glass-card stat-card stat-card-green" style={{
          display: 'flex',
          flexDirection: 'row',
          alignItems: 'center',
          gap: '1rem',
          padding: '1.5rem',
          border: '1px solid var(--border-color)'
        }}>
          <div className="stat-icon-wrapper" style={{ width: '48px', height: '48px', borderRadius: '50%', backgroundColor: 'rgba(16, 185, 129, 0.12)', color: '#10b981', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
            <PhoneOutgoing size={22} />
          </div>
          <div className="stat-info" style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
            <span className="stat-label" style={{ fontSize: '0.85rem', fontWeight: '500', color: 'var(--text-muted)' }}>Connected (Out)</span>
            <span className="stat-value" style={{ fontSize: '1.75rem', fontWeight: '800', color: '#10b981' }}>{overview.connected_calls || 0}</span>
          </div>
        </div>

        {/* Non-Connected Card */}
        <div className="glass-card stat-card stat-card-orange" style={{
          display: 'flex',
          flexDirection: 'row',
          alignItems: 'center',
          gap: '1rem',
          padding: '1.5rem',
          border: '1px solid var(--border-color)'
        }}>
          <div className="stat-icon-wrapper" style={{ width: '48px', height: '48px', borderRadius: '50%', backgroundColor: 'rgba(245, 158, 11, 0.12)', color: '#f59e0b', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
            <PhoneOff size={22} />
          </div>
          <div className="stat-info" style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
            <span className="stat-label" style={{ fontSize: '0.85rem', fontWeight: '500', color: 'var(--text-muted)' }}>Non-Connected</span>
            <span className="stat-value" style={{ fontSize: '1.75rem', fontWeight: '800', color: '#f59e0b' }}>{overview.non_connected_calls || 0}</span>
          </div>
        </div>

        {/* Received Card */}
        <div className="glass-card stat-card stat-card-teal" style={{
          display: 'flex',
          flexDirection: 'row',
          alignItems: 'center',
          gap: '1rem',
          padding: '1.5rem',
          border: '1px solid var(--border-color)'
        }}>
          <div className="stat-icon-wrapper" style={{ width: '48px', height: '48px', borderRadius: '50%', backgroundColor: 'rgba(13, 148, 136, 0.12)', color: '#0d9488', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
            <PhoneIncoming size={22} />
          </div>
          <div className="stat-info" style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
            <span className="stat-label" style={{ fontSize: '0.85rem', fontWeight: '500', color: 'var(--text-muted)' }}>Received (In)</span>
            <span className="stat-value" style={{ fontSize: '1.75rem', fontWeight: '800', color: '#0d9488' }}>{overview.received_calls || 0}</span>
          </div>
        </div>

        {/* Missed Card */}
        <div className="glass-card stat-card stat-card-red" style={{
          display: 'flex',
          flexDirection: 'row',
          alignItems: 'center',
          gap: '1rem',
          padding: '1.5rem',
          border: '1px solid var(--border-color)'
        }}>
          <div className="stat-icon-wrapper" style={{ width: '48px', height: '48px', borderRadius: '50%', backgroundColor: 'rgba(239, 68, 68, 0.12)', color: '#ef4444', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
            <PhoneMissed size={22} />
          </div>
          <div className="stat-info" style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
            <span className="stat-label" style={{ fontSize: '0.85rem', fontWeight: '500', color: 'var(--text-muted)' }}>Missed (In)</span>
            <span className="stat-value" style={{ fontSize: '1.75rem', fontWeight: '800', color: '#ef4444' }}>{overview.missed_calls || 0}</span>
          </div>
        </div>
      </div>

      {/* Company Admin Operations & Subscription Overview */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '1.5rem', marginBottom: '1.5rem' }}>
        {/* Quick Actions Card */}
        <div className="glass-card" style={{ padding: '1.5rem', display: 'flex', flexDirection: 'column', gap: '1.25rem', border: '1px solid var(--border-color)', borderRadius: '16px' }}>
          <h2 style={{ display: 'flex', alignItems: 'center', gap: '10px', margin: 0, fontSize: '1.25rem', color: 'var(--text-primary)', fontWeight: '700' }}>
            <div style={{ width: '6px', height: '24px', backgroundColor: '#8b5cf6', borderRadius: '9999px' }}></div>
            Quick Operations
          </h2>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.85rem' }}>
            <button 
              onClick={() => setActiveTab('campaigns')}
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: '8px',
                padding: '1rem',
                borderRadius: '12px',
                border: '1px solid var(--border-color)',
                backgroundColor: 'rgba(124, 58, 237, 0.05)',
                color: 'var(--text-primary)',
                cursor: 'pointer',
                transition: 'all 0.2s ease',
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.backgroundColor = 'rgba(124, 58, 237, 0.1)';
                e.currentTarget.style.transform = 'translateY(-2px)';
                e.currentTarget.style.borderColor = '#7c3aed';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.backgroundColor = 'rgba(124, 58, 237, 0.05)';
                e.currentTarget.style.transform = 'translateY(0)';
                e.currentTarget.style.borderColor = 'var(--border-color)';
              }}
            >
              <PhoneOutgoing size={20} color="#8b5cf6" />
              <span style={{ fontSize: '0.82rem', fontWeight: '700' }}>Assign Lead</span>
            </button>

            <button 
              onClick={() => setActiveTab('telecallers')}
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: '8px',
                padding: '1rem',
                borderRadius: '12px',
                border: '1px solid var(--border-color)',
                backgroundColor: 'rgba(16, 185, 129, 0.05)',
                color: 'var(--text-primary)',
                cursor: 'pointer',
                transition: 'all 0.2s ease',
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.backgroundColor = 'rgba(16, 185, 129, 0.1)';
                e.currentTarget.style.transform = 'translateY(-2px)';
                e.currentTarget.style.borderColor = '#10b981';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.backgroundColor = 'rgba(16, 185, 129, 0.05)';
                e.currentTarget.style.transform = 'translateY(0)';
                e.currentTarget.style.borderColor = 'var(--border-color)';
              }}
            >
              <Users size={20} color="#10b981" />
              <span style={{ fontSize: '0.82rem', fontWeight: '700' }}>Add Telecaller</span>
            </button>

            <button 
              onClick={() => setActiveTab('contacts')}
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: '8px',
                padding: '1rem',
                borderRadius: '12px',
                border: '1px solid var(--border-color)',
                backgroundColor: 'rgba(37, 99, 235, 0.05)',
                color: 'var(--text-primary)',
                cursor: 'pointer',
                transition: 'all 0.2s ease',
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.backgroundColor = 'rgba(37, 99, 235, 0.1)';
                e.currentTarget.style.transform = 'translateY(-2px)';
                e.currentTarget.style.borderColor = '#2563eb';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.backgroundColor = 'rgba(37, 99, 235, 0.05)';
                e.currentTarget.style.transform = 'translateY(0)';
                e.currentTarget.style.borderColor = 'var(--border-color)';
              }}
            >
              <Contact2 size={20} color="#2563eb" />
              <span style={{ fontSize: '0.82rem', fontWeight: '700' }}>Upload Contacts</span>
            </button>

            <button 
              onClick={() => {
                if (activeUser && activeUser.planType === 'basic') {
                  alert('Monitor Grid is not available on the Basic Plan. Please upgrade your subscription to access live monitoring.');
                } else {
                  setActiveTab('monitor-grid');
                }
              }}
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: '8px',
                padding: '1rem',
                borderRadius: '12px',
                border: '1px solid var(--border-color)',
                backgroundColor: (activeUser && activeUser.planType === 'basic') ? 'rgba(239, 68, 68, 0.02)' : 'rgba(245, 158, 11, 0.05)',
                color: 'var(--text-primary)',
                cursor: (activeUser && activeUser.planType === 'basic') ? 'not-allowed' : 'pointer',
                opacity: (activeUser && activeUser.planType === 'basic') ? 0.5 : 1,
                transition: 'all 0.2s ease',
              }}
              onMouseEnter={(e) => {
                if (activeUser && activeUser.planType !== 'basic') {
                  e.currentTarget.style.backgroundColor = 'rgba(245, 158, 11, 0.1)';
                  e.currentTarget.style.transform = 'translateY(-2px)';
                  e.currentTarget.style.borderColor = '#f59e0b';
                }
              }}
              onMouseLeave={(e) => {
                if (activeUser && activeUser.planType !== 'basic') {
                  e.currentTarget.style.backgroundColor = 'rgba(245, 158, 11, 0.05)';
                  e.currentTarget.style.transform = 'translateY(0)';
                  e.currentTarget.style.borderColor = 'var(--border-color)';
                }
              }}
            >
              <LayoutGrid size={20} color={(activeUser && activeUser.planType === 'basic') ? '#6b7280' : '#f59e0b'} />
              <span style={{ fontSize: '0.82rem', fontWeight: '700' }}>
                {(activeUser && activeUser.planType === 'basic') ? 'Monitor Feed (Locked)' : 'Monitor Live Feed'}
              </span>
            </button>
          </div>
        </div>

        {/* Subscription & Seat Status Card */}
        <div className="glass-card" style={{ padding: '1.5rem', display: 'flex', flexDirection: 'column', gap: '1.25rem', border: '1px solid var(--border-color)', borderRadius: '16px' }}>
          <h2 style={{ display: 'flex', alignItems: 'center', gap: '10px', margin: 0, fontSize: '1.25rem', color: 'var(--text-primary)', fontWeight: '700' }}>
            <div style={{ width: '6px', height: '24px', backgroundColor: '#10b981', borderRadius: '9999px' }}></div>
            Subscription Status
          </h2>
          {activeUser && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', flex: 1, justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', fontWeight: '600', textTransform: 'uppercase' }}>Active Account Plan</span>
                  <span style={{
                    fontSize: '0.75rem',
                    fontWeight: '800',
                    textTransform: 'uppercase',
                    padding: '4px 10px',
                    borderRadius: '8px',
                    width: 'fit-content',
                    backgroundColor: activeUser.planType === 'basic'
                      ? 'rgba(99, 102, 241, 0.12)'
                      : activeUser.planType === 'starter'
                        ? 'rgba(16, 185, 129, 0.12)'
                        : activeUser.planType === 'growth'
                          ? 'rgba(168, 85, 247, 0.12)'
                          : activeUser.planType === 'demo'
                            ? 'rgba(245, 158, 11, 0.12)'
                            : activeUser.planType === 'annual'
                              ? 'rgba(37, 99, 235, 0.12)'
                              : 'rgba(124, 58, 237, 0.12)',
                    color: activeUser.planType === 'basic'
                      ? '#6366f1'
                      : activeUser.planType === 'starter'
                        ? '#10b981'
                        : activeUser.planType === 'growth'
                          ? '#a855f7'
                          : activeUser.planType === 'demo'
                            ? '#f59e0b'
                            : activeUser.planType === 'annual'
                              ? '#2563eb'
                              : '#7c3aed',
                    border: activeUser.planType === 'basic'
                      ? '1px solid rgba(99, 102, 241, 0.25)'
                      : activeUser.planType === 'starter'
                        ? '1px solid rgba(16, 185, 129, 0.25)'
                        : activeUser.planType === 'growth'
                          ? '1px solid rgba(168, 85, 247, 0.25)'
                          : activeUser.planType === 'demo'
                            ? '1px solid rgba(245, 158, 11, 0.25)'
                            : '1px solid rgba(124, 58, 237, 0.25)'
                  }}>
                    {activeUser.planType === 'basic'
                      ? 'Basic Plan'
                      : activeUser.planType === 'starter'
                        ? 'Starter Plan'
                        : activeUser.planType === 'growth'
                          ? 'Growth Plan'
                          : activeUser.planType === 'demo'
                            ? 'Free Demo Plan'
                            : activeUser.planType === 'annual'
                              ? 'Growth Plan (Legacy)'
                              : 'Starter Plan (Legacy)'}
                  </span>
                </div>
                
                {activeUser.subscriptionEnd && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', alignItems: 'flex-start' }}>
                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', fontWeight: '600', textTransform: 'uppercase' }}>Plan Expiry</span>
                    <span style={{ fontSize: '0.85rem', fontWeight: '700', color: 'var(--text-primary)' }}>
                      {new Date(activeUser.subscriptionEnd).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}
                    </span>
                  </div>
                )}
              </div>

              {/* Progress Bar for seats usage */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.82rem' }}>
                  <span style={{ color: 'var(--text-secondary)', fontWeight: '600' }}>Active Telecaller Seats</span>
                  <span style={{ color: 'var(--text-primary)', fontWeight: '800' }}>
                    {callers.length} / {activeUser.noOfTelecallers || 0} Seats Used
                  </span>
                </div>
                {/* Progress bar container */}
                <div style={{ width: '100%', height: '10px', backgroundColor: 'var(--bg-secondary)', borderRadius: '999px', overflow: 'hidden', border: '1px solid var(--border-color)' }}>
                  <div style={{
                    width: `${activeUser.noOfTelecallers > 0 ? Math.min(100, Math.round((callers.length / activeUser.noOfTelecallers) * 100)) : 0}%`,
                    height: '100%',
                    background: 'linear-gradient(90deg, #10b981 0%, #059669 100%)',
                    borderRadius: '999px',
                    transition: 'width 0.4s ease'
                  }}></div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Analytics Charts & Live Lead Lists */}
      <div className="grid-charts" style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: '1.5rem', marginBottom: '1.5rem' }}>
        {/* Left Side: Call Ratio Analysis */}
        <div className="glass-card" style={{ display: 'flex', flexDirection: 'column' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', marginBottom: '1rem' }}>
            <h2 style={{ display: 'flex', alignItems: 'center', gap: '10px', margin: 0, fontSize: '1.2rem', color: 'var(--text-primary)' }}>
              <div style={{ width: '6px', height: '24px', backgroundColor: '#6366f1', borderRadius: '9999px' }}></div>
              Outbound Call Outcomes
            </h2>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', marginTop: '8px' }}>
              <span style={{ fontSize: '2.25rem', fontWeight: '800', color: 'var(--text-primary)' }}>{connectionRate}%</span>
              <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>success rate</span>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', flex: 1, justifyContent: 'space-between' }}>
            {totalCalls === 0 ? (
              <div style={styles.noData}>No calls recorded {dateMode === 'month' ? 'this month' : 'today'}. Start a lead assignment to view logs.</div>
            ) : (
              (() => {
                const hourlyData = getHourlyCounts(recentLogs);
                const rawMax = Math.max(...Object.values(hourlyData));
                const scaleMax = rawMax <= 8 ? 8 : Math.ceil(rawMax / 4) * 4;
                const yGridValues = [0, scaleMax * 0.25, scaleMax * 0.5, scaleMax * 0.75, scaleMax];
                const hours = ['9AM', '10AM', '11AM', '12PM', '1PM'];

                return (
                  <div style={{ width: '100%', height: '200px', position: 'relative', marginTop: '0.5rem' }}>
                    <svg width="100%" height="100%" viewBox="0 0 500 200" preserveAspectRatio="none">
                      {/* Horizontal Grid lines */}
                      {yGridValues.map((val) => {
                        const y = 160 - (val / scaleMax) * 140;
                        return (
                          <g key={val}>
                            <text x="15" y={y + 4} fill="var(--text-muted)" fontSize="10" textAnchor="end">
                              {Math.round(val)}
                            </text>
                            <line x1="30" y1={y} x2="480" y2={y} stroke="rgba(255,255,255,0.06)" strokeWidth="1" />
                          </g>
                        );
                      })}
                      {/* Bars */}
                      {hours.map((hour, idx) => {
                        const val = hourlyData[hour] || 0;
                        const x = 75 + idx * 95;
                        const h = (val / scaleMax) * 140;
                        const y = 160 - h;
                        return (
                          <g key={hour}>
                            <rect
                              x={x - 10}
                              y={y}
                              width="20"
                              height={Math.max(h, 2)}
                              rx="3"
                              ry="3"
                              fill="#ff4d79"
                              style={{ transition: 'all 0.3s ease' }}
                            />
                            <text x={x} y="180" fill="var(--text-muted)" fontSize="10" textAnchor="middle">
                              {hour}
                            </text>
                          </g>
                        );
                      })}
                    </svg>
                  </div>
                );
              })()
            )}

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem 1.25rem', marginTop: '1.25rem', justifyContent: 'flex-start', alignItems: 'center' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.8rem', fontWeight: '500' }}>
                <div style={{ width: '8px', height: '8px', borderRadius: '50%', backgroundColor: '#10b981' }}></div>
                <span style={{ color: 'var(--text-secondary)' }}>Connected (Outbound)</span>
                <span style={{ fontWeight: '700', color: 'var(--text-primary)' }}>{connectedCount}</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.8rem', fontWeight: '500' }}>
                <div style={{ width: '8px', height: '8px', borderRadius: '50%', backgroundColor: '#f59e0b' }}></div>
                <span style={{ color: 'var(--text-secondary)' }}>Non-Connected (Outbound)</span>
                <span style={{ fontWeight: '700', color: 'var(--text-primary)' }}>{nonConnectedCount}</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.8rem', fontWeight: '500' }}>
                <div style={{ width: '8px', height: '8px', borderRadius: '50%', backgroundColor: '#06b6d4' }}></div>
                <span style={{ color: 'var(--text-secondary)' }}>Received (Inbound)</span>
                <span style={{ fontWeight: '700', color: 'var(--text-primary)' }}>{receivedCount}</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.8rem', fontWeight: '500' }}>
                <div style={{ width: '8px', height: '8px', borderRadius: '50%', backgroundColor: '#ff4d79' }}></div>
                <span style={{ color: 'var(--text-secondary)' }}>Missed (Inbound)</span>
                <span style={{ fontWeight: '700', color: 'var(--text-primary)' }}>{missedCount}</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.8rem', fontWeight: '500' }}>
                <div style={{ width: '8px', height: '8px', borderRadius: '50%', backgroundColor: '#94a3b8' }}></div>
                <span style={{ color: 'var(--text-secondary)' }}>Total Placed</span>
                <span style={{ fontWeight: '700', color: 'var(--text-primary)' }}>{totalCalls}</span>
              </div>
            </div>
          </div>
        </div>

        {/* Right Side: Lead List Summary & Top Performers stacked */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
          {/* Lead List Overview Card */}
          <div className="glass-card" style={{ display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: '160px' }}>
            <h2 style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '1.5rem', fontSize: '1.2rem', color: 'var(--text-primary)' }}>
              <div style={{ width: '6px', height: '24px', backgroundColor: '#6366f1', borderRadius: '9999px' }}></div>
              Assign Lead Overview
            </h2>
            <div style={{ display: 'flex', flexDirection: 'column', flex: 1, justifyContent: 'space-between' }}>
              {campaigns.length === 0 ? (
                <p style={{ color: '#6b7280', fontSize: '0.9rem' }}>No lead lists available.</p>
              ) : (
                (() => {
                  const activeCamp = campaigns.find(c => c.status === 'active');
                  const pendingCamp = campaigns.find(c => c.status === 'pending');
                  const pausedCamp = campaigns.find(c => c.status === 'paused');
                  const completedCamp = campaigns.find(c => c.status === 'completed');
                  const totalCount = campaigns.reduce((acc, c) => acc + parseInt(c.count || 0), 0);

                  const activeCount = activeCamp ? parseInt(activeCamp.count || 0) : 0;
                  const pendingCount = pendingCamp ? parseInt(pendingCamp.count || 0) : 0;

                  return (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', flex: 1, justifyContent: 'space-between' }}>
                      <div style={{ display: 'flex', gap: '1rem' }}>
                        <div style={{
                          flex: 1,
                          padding: '1.25rem',
                          borderRadius: '12px',
                          backgroundColor: 'rgba(16, 185, 129, 0.06)',
                          border: '1px solid rgba(16, 185, 129, 0.15)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '0.5rem',
                          alignItems: 'flex-start'
                        }}>
                          <span style={{ fontSize: '2rem', fontWeight: '800', color: '#10b981', lineHeight: 1 }}>{activeCount}</span>
                          <div style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.2 }}>
                            <span style={{ fontSize: '0.75rem', fontWeight: '700', color: '#10b981' }}>Active</span>
                            <span style={{ fontSize: '0.7rem', color: 'rgba(16, 185, 129, 0.7)' }}>lead list</span>
                          </div>
                        </div>

                        <div style={{
                          flex: 1,
                          padding: '1.25rem',
                          borderRadius: '12px',
                          backgroundColor: 'rgba(245, 158, 11, 0.06)',
                          border: '1px solid rgba(245, 158, 11, 0.15)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '0.5rem',
                          alignItems: 'flex-start'
                        }}>
                          <span style={{ fontSize: '2rem', fontWeight: '800', color: '#f59e0b', lineHeight: 1 }}>{pendingCount}</span>
                          <div style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.2 }}>
                            <span style={{ fontSize: '0.75rem', fontWeight: '700', color: '#f59e0b' }}>Pending</span>
                            <span style={{ fontSize: '0.7rem', color: 'rgba(245, 158, 11, 0.7)' }}>lead list</span>
                          </div>
                        </div>
                      </div>

                      {(pausedCamp || completedCamp) && (
                        <div style={{ display: 'flex', gap: '10px' }}>
                          {pausedCamp && (
                            <div style={{ flex: 1, display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0.5rem 0.75rem', borderRadius: '8px', backgroundColor: 'rgba(107, 114, 128, 0.06)', border: '1px solid rgba(107, 114, 128, 0.12)', color: '#4b5563', fontSize: '0.8rem' }}>
                              <span style={{ fontWeight: '600' }}>Paused: {pausedCamp.count}</span>
                            </div>
                          )}
                          {completedCamp && (
                            <div style={{ flex: 1, display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0.5rem 0.75rem', borderRadius: '8px', backgroundColor: 'rgba(59, 130, 246, 0.06)', border: '1px solid rgba(59, 130, 246, 0.12)', color: '#2563eb', fontSize: '0.8rem' }}>
                              <span style={{ fontWeight: '600' }}>Done: {completedCamp.count}</span>
                            </div>
                          )}
                        </div>
                      )}

                      <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', borderTop: '1px solid var(--border-color)', paddingTop: '1rem' }}>
                        <span style={{ fontSize: '2rem', fontWeight: '800', color: 'var(--text-primary)', lineHeight: 1 }}>{totalCount}</span>
                        <span style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>total lead lists</span>
                      </div>
                    </div>
                  );
                })()
              )}
            </div>
          </div>

          {/* Top Performers Leaderboard Card */}
          <div className="glass-card" style={{ padding: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: '220px' }}>
            <div style={{ background: 'linear-gradient(135deg, #7C3AED 0%, #A78BFA 100%)', padding: '1rem 1.25rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#FFFFFF' }}>
                <Trophy size={18} color="#FFFFFF" />
                <span style={{ fontSize: '1rem', fontWeight: '700', letterSpacing: '0.5px' }}>Top Performers</span>
              </div>
              <span style={{ fontSize: '0.7rem', fontWeight: '700', backgroundColor: 'rgba(255, 255, 255, 0.2)', padding: '3px 8px', borderRadius: '99px', color: '#FFFFFF', letterSpacing: '0.5px' }}>
                {dateMode === 'month' ? 'THIS MONTH' : 'TODAY'}
              </span>
            </div>
            
            <div style={{ padding: '1.25rem 1rem', display: 'flex', flexDirection: 'column', gap: '0.75rem', justifyContent: 'flex-start', flex: 1 }}>
              {topCallers.length === 0 ? (
                <div style={{ color: 'var(--text-secondary)', textAlign: 'center', padding: '0.5rem' }}>No active telecallers.</div>
              ) : (
                topCallers.slice(0, 3).map((caller, index) => {
                  const badgeStyle = {
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    width: '20px',
                    height: '20px',
                    borderRadius: '50%',
                    fontSize: '0.7rem',
                    fontWeight: '800',
                    color: '#ffffff',
                    flexShrink: 0
                  };

                  let rankBadge = null;
                  if (index === 0) {
                    rankBadge = (
                      <div style={{ ...badgeStyle, backgroundColor: '#fbbf24', boxShadow: '0 0 8px rgba(251, 191, 36, 0.4)' }} title="Rank 1">
                        1
                      </div>
                    );
                  } else if (index === 1) {
                    rankBadge = (
                      <div style={{ ...badgeStyle, backgroundColor: '#94a3b8' }} title="Rank 2">
                        2
                      </div>
                    );
                  } else if (index === 2) {
                    rankBadge = (
                      <div style={{ ...badgeStyle, backgroundColor: '#b45309' }} title="Rank 3">
                        3
                      </div>
                    );
                  } else {
                    rankBadge = (
                      <div style={{ ...badgeStyle, backgroundColor: '#cbd5e1', color: '#475569' }}>
                        {index + 1}
                      </div>
                    );
                  }

                  return (
                    <div 
                      key={caller.id} 
                      style={{ 
                        display: 'flex', 
                        alignItems: 'center', 
                        justifyContent: 'space-between', 
                        padding: '0.75rem', 
                        borderRadius: '10px', 
                        backgroundColor: 'var(--bg-primary)', 
                        border: '1px solid var(--border-color)',
                        transition: 'transform 0.2s ease, box-shadow 0.2s ease',
                        cursor: 'default'
                      }}
                      onMouseEnter={(e) => {
                        e.currentTarget.style.transform = 'translateY(-1px)';
                        e.currentTarget.style.boxShadow = '0 4px 12px rgba(0,0,0,0.04)';
                      }}
                      onMouseLeave={(e) => {
                        e.currentTarget.style.transform = 'translateY(0)';
                        e.currentTarget.style.boxShadow = 'none';
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                        {rankBadge}
                        <div style={{ 
                          width: '32px', 
                          height: '32px', 
                          borderRadius: '50%', 
                          backgroundColor: index === 0 ? 'rgba(251, 191, 36, 0.12)' : 'rgba(124, 58, 237, 0.08)', 
                          color: index === 0 ? '#d97706' : '#7C3AED', 
                          display: 'flex', 
                          alignItems: 'center', 
                          justifyContent: 'center', 
                          fontSize: '0.85rem', 
                          fontWeight: 'bold',
                          flexShrink: 0
                        }}>
                          {caller.name.charAt(0).toUpperCase()}
                        </div>
                        <div>
                          <div style={{ fontWeight: '700', color: 'var(--text-primary)', fontSize: '0.85rem' }}>{caller.name}</div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '4px', marginTop: '2px' }}>
                            <span className={`dot dot-${caller.status}`} style={{ margin: 0, width: '5px', height: '5px' }}></span>
                            <span style={{ fontSize: '0.65rem', fontWeight: '700', color: 'var(--text-muted)', textTransform: 'uppercase' }}>{caller.status}</span>
                          </div>
                        </div>
                      </div>
                      <div style={{ textAlign: 'right' }}>
                        <div style={{ fontSize: '0.6rem', color: 'var(--text-muted)', textTransform: 'uppercase', fontWeight: 'bold', letterSpacing: '0.5px' }}>Talk Time</div>
                        <div style={{ fontSize: '0.95rem', fontWeight: '800', color: index === 0 ? '#d97706' : '#7C3AED', marginTop: '1px' }}>{formatDuration(caller.calling_time)}</div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Bottom: Recent Outbound Call Traffic */}
      <div className="glass-card" style={{ display: 'flex', flexDirection: 'column', padding: '1.5rem', marginBottom: '1.5rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.25rem' }}>
          <h2 style={{ display: 'flex', alignItems: 'center', gap: '8px', margin: 0, fontSize: '1.2rem', color: 'var(--text-primary)' }}>
            <History size={20} color="#6366f1" />
            Recent Outbound Call Traffic
          </h2>
          <button 
            onClick={() => setActiveTab('call-logs')} 
            style={{ background: 'none', border: 'none', color: '#6366f1', fontWeight: '700', fontSize: '0.85rem', cursor: 'pointer', textTransform: 'uppercase', letterSpacing: '0.5px', outline: 'none' }}
          >
            View All
          </button>
        </div>
        
        {recentLogs.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '2rem', color: 'var(--text-secondary)' }}>
            No calls logged {dateMode === 'month' ? 'this month' : 'today'}.
          </div>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '1rem' }}>
            {recentLogs.map((log) => {
              const isMissed = log.call_status !== 'connected';
              const avatarBg = isMissed ? 'rgba(239, 68, 68, 0.1)' : 'rgba(16, 185, 129, 0.1)';
              const avatarColor = isMissed ? '#ef4444' : '#10b981';
              
              const badgeBg = isMissed ? 'rgba(239, 68, 68, 0.08)' : 'rgba(16, 185, 129, 0.08)';
              const badgeColor = isMissed ? '#ef4444' : '#10b981';
              
              const initials = log.contact_name 
                ? log.contact_name.split(' ').map(n => n[0]).join('').substring(0, 2).toUpperCase() 
                : 'C';

              return (
                <div 
                  key={log.id} 
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    padding: '1.25rem',
                    borderRadius: '12px',
                    backgroundColor: 'rgba(255, 255, 255, 0.02)',
                    border: '1px solid var(--border-color)',
                    transition: 'all 0.3s ease',
                    minHeight: '160px'
                  }} 
                  className="traffic-card-hover"
                >
                  {/* Top Section: Avatar and Name Info */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <div style={{ width: '36px', height: '36px', borderRadius: '50%', backgroundColor: avatarBg, color: avatarColor, display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: '700', fontSize: '0.85rem', flexShrink: 0 }}>
                      {initials}
                    </div>
                    <div style={{ overflow: 'hidden' }}>
                      <div style={{ fontWeight: '700', color: 'var(--text-primary)', fontSize: '0.9rem', whiteSpace: 'nowrap', textOverflow: 'ellipsis', overflow: 'hidden' }} title={log.contact_name}>{log.contact_name}</div>
                      <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', textTransform: 'uppercase', marginTop: '2px', whiteSpace: 'nowrap', textOverflow: 'ellipsis', overflow: 'hidden' }} title={log.telecaller_name}>{log.telecaller_name}</div>
                    </div>
                  </div>

                  {/* Middle Section: Time and Badge */}
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '1.25rem' }}>
                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                      {parseDbDate(log.called_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                    </span>
                    <span style={{ fontSize: '0.65rem', fontWeight: '800', textTransform: 'uppercase', padding: '3px 8px', borderRadius: '4px', backgroundColor: badgeBg, color: badgeColor, letterSpacing: '0.5px' }}>
                      {log.call_status === 'connected' ? 'CONNECTED' : log.call_status.toUpperCase()}
                    </span>
                  </div>

                  {/* Bottom Section: Play recording */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginTop: '1rem', borderTop: '1px solid rgba(255, 255, 255, 0.03)', paddingTop: '0.75rem' }}>
                    {log.recording_url ? (
                      <button
                        onClick={() => {
                          if (activeRecordingUrl === log.recording_url) {
                            setActiveRecordingUrl(null);
                          } else {
                            setActiveRecordingUrl(log.recording_url);
                          }
                        }}
                        style={{
                          background: 'none',
                          border: 'none',
                          color: activeRecordingUrl === log.recording_url ? '#6366f1' : 'var(--text-muted)',
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '6px',
                          fontSize: '0.75rem',
                          fontWeight: '600',
                          padding: 0,
                          transition: 'all 0.2s'
                        }}
                      >
                        <Play size={10} fill={activeRecordingUrl === log.recording_url ? 'currentColor' : 'none'} />
                        <span>Play recording</span>
                      </button>
                    ) : (
                      <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>No recording</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div style={{ height: '2rem' }}></div>


        </>
      )}

      {/* Toast Notification Container - Disabled per user request */}
      {/*
      <div className="toast-container">
        {toasts.map(toast => (
          <div key={toast.id} className={`toast-item toast-${toast.type}`}>
            <div className="toast-content">
              <div className={`toast-dot toast-dot-${toast.type}`} />
              <span className="toast-text">{toast.message}</span>
            </div>
            <button 
              className="toast-close-btn" 
              onClick={() => setToasts(prev => prev.filter(t => t.id !== toast.id))}
              title="Close notification"
            >
              <X size={15} />
            </button>
          </div>
        ))}
      </div>
      */}
    </div>
  );
};

const styles = {
  audioPlayerPanel: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: '1rem',
    border: '1px solid var(--color-primary)',
    borderRadius: '12px',
    background: 'var(--bg-secondary)',
    boxShadow: 'var(--shadow-md)',
    marginBottom: '1.5rem',
    gap: '1.5rem',
    zIndex: 99,
  },
  playerInfo: {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
  },
  audioElement: {
    flex: 1,
    height: '32px',
  },
  chartContainer: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '2.5rem',
    minHeight: '200px',
    flexWrap: 'wrap',
  },
  noData: {
    color: '#6b7280',
    fontSize: '0.9rem',
  },
  ratioWrapper: {
    position: 'relative',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  },
  donutSvg: {
    transform: 'rotate(-90deg)',
  },
  donutText: {
    position: 'absolute',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
  },
  donutPercent: {
    fontSize: '1.5rem',
    fontWeight: '800',
    color: 'var(--text-primary)',
  },
  donutLabel: {
    fontSize: '0.65rem',
    color: 'var(--text-secondary)',
    textTransform: 'uppercase',
    fontWeight: '600',
    letterSpacing: '0.5px',
    marginTop: '2px',
  },
  legendContainer: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.75rem',
  },
  legendItem: {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    fontSize: '0.9rem',
    color: 'var(--text-secondary)',
  },
  legendDot: {
    width: '12px',
    height: '12px',
    borderRadius: '4px',
  },
  campaignList: {
    display: 'flex',
    flexDirection: 'column',
    gap: '1rem',
    marginTop: '0.5rem',
  },
  campaignItem: {
    display: 'flex',
    justifyContent: 'space-between',
    padding: '0.85rem 1rem',
    borderRadius: '10px',
    background: 'var(--bg-primary)',
    border: '1px solid var(--border-color)',
  },
  campaignStatusName: {
    textTransform: 'capitalize',
    fontWeight: '600',
    fontSize: '0.9rem',
  },
  campaignCount: {
    color: 'var(--color-primary)',
    fontWeight: '600',
    fontSize: '0.9rem',
  },
  bottomGrid: {
    display: 'flex',
    gap: '1.5rem',
    marginTop: '1.5rem',
    flexWrap: 'wrap',
  },
  dashboardHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: '1rem',
    flexWrap: 'wrap',
    rowGap: '10px',
  },
  headerActions: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    position: 'relative',
    flexWrap: 'wrap',
  },
  notificationsPopover: {
    position: 'absolute',
    top: '50px',
    right: '0px',
    width: '320px',
    backgroundColor: 'var(--bg-card)',
    border: '1px solid var(--border-color)',
    borderRadius: '12px',
    padding: '1.25rem 1rem',
    boxShadow: 'var(--shadow-md)',
    zIndex: 100,
    backdropFilter: 'blur(16px)',
    textAlign: 'left',
  },
  notificationItem: {
    padding: '0.75rem 0',
    borderBottom: '1px solid var(--border-color)',
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    textAlign: 'left',
  },
  notificationTime: {
    fontSize: '0.75rem',
    color: 'var(--text-muted)',
    textAlign: 'left',
  },
  telecallerSelect: {
    padding: '0 0.75rem',
    height: '38px',
    borderRadius: '10px',
    border: '1px solid var(--border-color)',
    background: 'var(--bg-card)',
    color: 'var(--text-primary)',
    fontSize: '0.9rem',
    outline: 'none',
    cursor: 'pointer',
    transition: 'all 0.2s ease',
    minWidth: '140px',
  },
  headerActionBtn: {
    width: '42px',
    height: '42px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    background: 'var(--bg-card)',
    border: '1px solid var(--border-color)',
    borderRadius: '10px',
    cursor: 'pointer',
    color: 'var(--text-secondary)',
    transition: 'all 0.2s ease',
  },
  campaignCheckWrapper: {
    width: '32px',
    height: '32px',
    borderRadius: '8px',
    backgroundColor: 'rgba(6, 182, 212, 0.12)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  },
  fabButton: {
    position: 'absolute',
    right: '24px',
    bottom: '24px',
    width: '48px',
    height: '48px',
    borderRadius: '50%',
    backgroundColor: 'var(--color-primary)',
    color: '#ffffff',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    border: 'none',
    cursor: 'pointer',
    boxShadow: '0 4px 14px rgba(124, 58, 237, 0.4)',
    transition: 'transform 0.2s, background-color 0.2s',
  },
  searchWrapper: {
    position: 'relative',
    display: 'flex',
    alignItems: 'center',
    marginRight: '1rem'
  },
  searchIcon: {
    position: 'absolute',
    left: '12px'
  },
  searchInput: {
    padding: '8px 12px 8px 36px',
    borderRadius: '999px',
    border: '1px solid var(--border-color)',
    backgroundColor: 'var(--bg-card)',
    color: 'var(--text-primary)',
    fontSize: '0.85rem',
    outline: 'none',
    width: '180px',
    transition: 'all 0.2s'
  }
};

export default Dashboard;
