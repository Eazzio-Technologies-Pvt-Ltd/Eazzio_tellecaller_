const db = require('../config/database');
const {
  getCompanyDateString,
  resolveDateRange,
  computeMetricsSummary,
  recomputeDailyPerformance
} = require('../services/metricsService');
const { recalculateMonthForTelecaller } = require('../services/salaryService');

async function getCompanyMeta(companyRegNum) {
  if (!companyRegNum) {
    return {
      timezone: 'Asia/Kolkata',
      shiftStartTime: '09:30',
      shiftEndTime: '18:30',
      targetCallingEfficiency: 50,
      targetTalkTimeUtilisation: 40,
      targetConversion: 15
    };
  }
  const res = await db.queryMain(
    `SELECT timezone, shift_start_time, shift_end_time, target_calling_efficiency, target_talk_time_utilisation, target_conversion FROM companies WHERE reg_num = $1`,
    [companyRegNum]
  );
  const r = res.rows[0] || {};
  return {
    timezone: r.timezone || 'Asia/Kolkata',
    shiftStartTime: r.shift_start_time || '09:30',
    shiftEndTime: r.shift_end_time || '18:30',
    targetCallingEfficiency: r.target_calling_efficiency ?? 50,
    targetTalkTimeUtilisation: r.target_talk_time_utilisation ?? 40,
    targetConversion: r.target_conversion ?? 15
  };
}

// Telecaller: get own performance dashboard + team total sales
exports.getTelecallerDashboard = async (req, res) => {
  try {
    const telecallerId = req.user.id;
    const { range = 'today', from, to } = req.query;
    const meta = await getCompanyMeta(req.user.companyRegNum);
    const { startDate, endDate } = resolveDateRange(range, from, to, meta.timezone);

    // Aggregate telecaller's own daily_performance rows in range
    const perfRes = await db.query(
      `SELECT
         COALESCE(SUM(working_seconds), 0) AS working_seconds,
         COALESCE(SUM(calling_seconds), 0) AS calling_seconds,
         COALESCE(SUM(total_calls), 0) AS total_calls,
         COALESCE(SUM(connected_calls), 0) AS connected_calls,
         COALESCE(SUM(not_connected_calls), 0) AS not_connected_calls,
         COALESCE(SUM(missed_calls), 0) AS missed_calls,
         COALESCE(SUM(sales_count), 0) AS sales_count,
         MAX(last_synced_at) AS last_synced_at,
         BOOL_OR(is_incomplete) AS is_incomplete
       FROM daily_performance
       WHERE telecaller_id = $1 AND date >= $2 AND date <= $3`,
      [telecallerId, startDate, endDate]
    );

    // Team total approved sales in same date range (single aggregate number)
    const teamSalesRes = await db.query(
      `SELECT COUNT(*) AS team_sales FROM sales WHERE date >= $1 AND date <= $2 AND status = 'approved'`,
      [startDate, endDate]
    );

    // Individual sales details with time for telecaller
    const salesListRes = await db.query(
      `SELECT id, contact_id, amount, notes, status, rejection_reason, sold_at
       FROM sales
       WHERE telecaller_id = $1 AND date >= $2 AND date <= $3
       ORDER BY sold_at DESC LIMIT 100`,
      [telecallerId, startDate, endDate]
    );

    // Daily trend for chart
    const trendRes = await db.query(
      `SELECT
         TO_CHAR(date, 'YYYY-MM-DD') AS date,
         working_seconds,
         calling_seconds,
         total_calls,
         connected_calls,
         not_connected_calls,
         missed_calls,
         sales_count
       FROM daily_performance
       WHERE telecaller_id = $1 AND date >= $2 AND date <= $3
       ORDER BY date ASC`,
      [telecallerId, startDate, endDate]
    );

    const row = perfRes.rows[0] || {};
    const teamSales = parseInt(teamSalesRes.rows[0]?.team_sales || '0', 10);

    const summary = computeMetricsSummary({
      workingSeconds: parseInt(row.working_seconds || '0', 10),
      callingSeconds: parseInt(row.calling_seconds || '0', 10),
      totalCalls: parseInt(row.total_calls || '0', 10),
      connectedCalls: parseInt(row.connected_calls || '0', 10),
      notConnectedCalls: parseInt(row.not_connected_calls || '0', 10),
      missedCalls: parseInt(row.missed_calls || '0', 10),
      mySales: parseInt(row.sales_count || '0', 10),
      teamSales
    });

    res.json({
      range,
      startDate,
      endDate,
      timezone: meta.timezone,
      lastSyncedAt: row.last_synced_at || null,
      isIncomplete: Boolean(row.is_incomplete),
      targets: {
        callingEfficiency: meta.targetCallingEfficiency,
        talkTimeUtilisation: meta.targetTalkTimeUtilisation,
        conversion: meta.targetConversion
      },
      summary,
      trend: trendRes.rows.map((t) => ({
        date: t.date,
        workingSeconds: parseInt(t.working_seconds || '0', 10),
        callingSeconds: parseInt(t.calling_seconds || '0', 10),
        totalCalls: parseInt(t.total_calls || '0', 10),
        connectedCalls: parseInt(t.connected_calls || '0', 10),
        notConnectedCalls: parseInt(t.not_connected_calls || '0', 10),
        missedCalls: parseInt(t.missed_calls || '0', 10),
        salesCount: parseInt(t.sales_count || '0', 10)
      })),
      salesList: salesListRes.rows
    });
  } catch (error) {
    console.error('getTelecallerDashboard error:', error);
    res.status(500).json({ error: 'Server error fetching performance dashboard.' });
  }
};

// Record a sale (telecaller or admin)
exports.createSale = async (req, res) => {
  try {
    const telecallerId = req.user.role === 'telecaller' ? req.user.id : (req.body.telecallerId || req.user.id);
    const { contactId = null, amount = 0, notes = '', soldAt } = req.body || {};
    const meta = await getCompanyMeta(req.user.companyRegNum);
    const soldDateObj = soldAt ? new Date(soldAt) : new Date();
    const dateStr = getCompanyDateString(soldDateObj, meta.timezone);

    const ins = await db.query(
      `INSERT INTO sales (telecaller_id, contact_id, amount, notes, status, sold_at, date)
       VALUES ($1, $2, $3, $4, 'pending', $5, $6) RETURNING *`,
      [telecallerId, contactId || null, Number(amount) || 0, notes || '', soldDateObj, dateStr]
    );

    if (contactId) {
      await db.query("UPDATE contacts SET status = 'converted' WHERE id = $1", [contactId]);
    }

    await recomputeDailyPerformance(telecallerId, dateStr);
    await recalculateMonthForTelecaller(telecallerId, dateStr.slice(0, 7));
    res.status(201).json({ success: true, sale: ins.rows[0] });
  } catch (error) {
    console.error('createSale error:', error);
    res.status(500).json({ error: 'Server error recording sale.' });
  }
};

// Admin: overview of all telecallers, team totals, ranking, filtering & sorting
exports.getAdminOverview = async (req, res) => {
  try {
    const { range = 'today', from, to, telecallerId, search = '', sortBy = 'sales', sortDir = 'desc' } = req.query;
    const meta = await getCompanyMeta(req.user.companyRegNum);
    const { startDate, endDate } = resolveDateRange(range, from, to, meta.timezone);

    const usersRes = await db.query(
      `SELECT id, name, email, status, last_active_at, is_active FROM users WHERE role = 'telecaller' ORDER BY name ASC`
    );

    const perfRes = await db.query(
      `SELECT
         telecaller_id,
         COALESCE(SUM(working_seconds), 0) AS working_seconds,
         COALESCE(SUM(calling_seconds), 0) AS calling_seconds,
         COALESCE(SUM(total_calls), 0) AS total_calls,
         COALESCE(SUM(connected_calls), 0) AS connected_calls,
         COALESCE(SUM(not_connected_calls), 0) AS not_connected_calls,
         COALESCE(SUM(missed_calls), 0) AS missed_calls,
         COALESCE(SUM(sales_count), 0) AS sales_count,
         MAX(last_synced_at) AS last_synced_at,
         BOOL_OR(is_incomplete) AS is_incomplete
       FROM daily_performance
       WHERE date >= $1 AND date <= $2
       GROUP BY telecaller_id`,
      [startDate, endDate]
    );

    const perfMap = new Map();
    let teamSales = 0;
    for (const r of perfRes.rows) {
      perfMap.set(r.telecaller_id, r);
      teamSales += parseInt(r.sales_count || '0', 10);
    }

    let rows = usersRes.rows.map((u) => {
      const p = perfMap.get(u.id) || {};
      const metrics = computeMetricsSummary({
        workingSeconds: parseInt(p.working_seconds || '0', 10),
        callingSeconds: parseInt(p.calling_seconds || '0', 10),
        totalCalls: parseInt(p.total_calls || '0', 10),
        connectedCalls: parseInt(p.connected_calls || '0', 10),
        notConnectedCalls: parseInt(p.not_connected_calls || '0', 10),
        missedCalls: parseInt(p.missed_calls || '0', 10),
        mySales: parseInt(p.sales_count || '0', 10),
        teamSales
      });
      return {
        id: u.id,
        name: u.name,
        email: u.email,
        status: u.status,
        isActive: u.is_active !== false,
        lastActiveAt: u.last_active_at,
        lastSyncedAt: p.last_synced_at || null,
        isIncomplete: Boolean(p.is_incomplete),
        ...metrics
      };
    });

    if (telecallerId) {
      const tid = parseInt(telecallerId, 10);
      rows = rows.filter((r) => r.id === tid);
    }

    if (search.trim()) {
      const q = search.trim().toLowerCase();
      rows = rows.filter((r) => r.name.toLowerCase().includes(q) || (r.email || '').toLowerCase().includes(q));
    }

    // Ranking by sales, then connectedCalls, then workingSeconds
    const ranked = [...rows].sort((a, b) =>
      b.mySales - a.mySales || b.connectedCalls - a.connectedCalls || b.workingSeconds - a.workingSeconds
    );
    const rankMap = new Map();
    ranked.forEach((r, idx) => rankMap.set(r.id, idx + 1));
    rows.forEach((r) => {
      r.rank = rankMap.get(r.id);
    });

    const sortFields = {
      name: (a, b) => a.name.localeCompare(b.name),
      workingSeconds: (a, b) => a.workingSeconds - b.workingSeconds,
      callingSeconds: (a, b) => a.callingSeconds - b.callingSeconds,
      totalCalls: (a, b) => a.totalCalls - b.totalCalls,
      connectedCalls: (a, b) => a.connectedCalls - b.connectedCalls,
      callingEfficiencyPct: (a, b) => a.callingEfficiencyPct - b.callingEfficiencyPct,
      talkTimeUtilisationPct: (a, b) => a.talkTimeUtilisationPct - b.talkTimeUtilisationPct,
      sales: (a, b) => a.mySales - b.mySales,
      conversionPct: (a, b) => a.conversionPct - b.conversionPct
    };
    const cmp = sortFields[sortBy] || sortFields.sales;
    rows.sort((a, b) => (sortDir === 'asc' ? cmp(a, b) : cmp(b, a)));

    // Team totals
    const totalsAgg = rows.reduce(
      (acc, r) => ({
        workingSeconds: acc.workingSeconds + r.workingSeconds,
        callingSeconds: acc.callingSeconds + r.callingSeconds,
        totalCalls: acc.totalCalls + r.totalCalls,
        connectedCalls: acc.connectedCalls + r.connectedCalls,
        notConnectedCalls: acc.notConnectedCalls + r.notConnectedCalls,
        missedCalls: acc.missedCalls + r.missedCalls,
        mySales: acc.mySales + r.mySales
      }),
      { workingSeconds: 0, callingSeconds: 0, totalCalls: 0, connectedCalls: 0, notConnectedCalls: 0, missedCalls: 0, mySales: 0 }
    );
    const teamTotals = computeMetricsSummary({ ...totalsAgg, teamSales });

    res.json({
      range,
      startDate,
      endDate,
      timezone: meta.timezone,
      targets: {
        callingEfficiency: meta.targetCallingEfficiency,
        talkTimeUtilisation: meta.targetTalkTimeUtilisation,
        conversion: meta.targetConversion
      },
      teamTotals,
      telecallers: rows
    });
  } catch (error) {
    console.error('getAdminOverview error:', error);
    res.status(500).json({ error: 'Server error fetching admin performance overview.' });
  }
};

// Admin: telecaller detail page (day timeline, trend charts, call list)
exports.getAdminTelecallerDetail = async (req, res) => {
  try {
    const telecallerId = parseInt(req.params.id, 10);
    const { range = 'today', from, to, date } = req.query;
    const meta = await getCompanyMeta(req.user.companyRegNum);
    const { startDate, endDate } = resolveDateRange(range, from, to, meta.timezone);
    const timelineDate = /^\d{4}-\d{2}-\d{2}$/.test(date || '') ? date : endDate;

    const userRes = await db.query(
      'SELECT id, name, email, status, last_active_at, is_active FROM users WHERE id = $1',
      [telecallerId]
    );
    if (userRes.rows.length === 0) {
      return res.status(404).json({ error: 'Telecaller not found.' });
    }

    const [sessionsRes, usageRes, callsRes, trendRes, teamSalesRes] = await Promise.all([
      db.query(
        'SELECT id, punch_in_at, punch_out_at, is_incomplete FROM work_sessions WHERE telecaller_id = $1 AND date = $2 ORDER BY punch_in_at ASC',
        [telecallerId, timelineDate]
      ),
      db.query(
        'SELECT id, package_name, source, start_at, end_at FROM app_usage_intervals WHERE telecaller_id = $1 AND date = $2 ORDER BY start_at ASC',
        [telecallerId, timelineDate]
      ),
      db.query(
        `SELECT scl.*, c.name AS contact_name
         FROM synced_call_logs scl
         LEFT JOIN contacts c ON c.id = scl.contact_id
         WHERE scl.telecaller_id = $1 AND scl.date >= $2 AND scl.date <= $3
         ORDER BY scl.start_at DESC LIMIT 200`,
        [telecallerId, startDate, endDate]
      ),
      db.query(
        `SELECT TO_CHAR(date, 'YYYY-MM-DD') AS date, working_seconds, calling_seconds, total_calls, connected_calls, not_connected_calls, missed_calls, sales_count
         FROM daily_performance
         WHERE telecaller_id = $1 AND date >= $2 AND date <= $3
         ORDER BY date ASC`,
        [telecallerId, startDate, endDate]
      ),
      db.query('SELECT COUNT(*) AS team_sales FROM sales WHERE date >= $1 AND date <= $2', [startDate, endDate])
    ]);

    const teamSales = parseInt(teamSalesRes.rows[0]?.team_sales || '0', 10);
    const agg = trendRes.rows.reduce(
      (acc, r) => ({
        workingSeconds: acc.workingSeconds + parseInt(r.working_seconds || '0', 10),
        callingSeconds: acc.callingSeconds + parseInt(r.calling_seconds || '0', 10),
        totalCalls: acc.totalCalls + parseInt(r.total_calls || '0', 10),
        connectedCalls: acc.connectedCalls + parseInt(r.connected_calls || '0', 10),
        notConnectedCalls: acc.notConnectedCalls + parseInt(r.not_connected_calls || '0', 10),
        missedCalls: acc.missedCalls + parseInt(r.missed_calls || '0', 10),
        mySales: acc.mySales + parseInt(r.sales_count || '0', 10)
      }),
      { workingSeconds: 0, callingSeconds: 0, totalCalls: 0, connectedCalls: 0, notConnectedCalls: 0, missedCalls: 0, mySales: 0 }
    );

    res.json({
      telecaller: userRes.rows[0],
      startDate,
      endDate,
      timelineDate,
      timezone: meta.timezone,
      summary: computeMetricsSummary({ ...agg, teamSales }),
      timeline: {
        workSessions: sessionsRes.rows,
        appUsageIntervals: usageRes.rows,
        calls: callsRes.rows.filter((c) => getCompanyDateString(c.start_at, meta.timezone) === timelineDate)
      },
      trend: trendRes.rows,
      calls: callsRes.rows
    });
  } catch (error) {
    console.error('getAdminTelecallerDetail error:', error);
    res.status(500).json({ error: 'Server error fetching telecaller detail.' });
  }
};

// Admin: per-device status & shift-hour non-sync flagging
exports.getAdminDevices = async (req, res) => {
  try {
    const meta = await getCompanyMeta(req.user.companyRegNum);
    const devRes = await db.query(
      `SELECT d.*, u.name AS telecaller_name, u.email AS telecaller_email, u.status AS telecaller_status
       FROM devices d
       JOIN users u ON u.id = d.user_id
       ORDER BY d.last_sync_at DESC NULLS LAST`
    );

    // Determine if currently inside shift hours in company timezone
    const now = new Date();
    const hmFormatter = new Intl.DateTimeFormat('en-GB', {
      timeZone: meta.timezone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    });
    const currentHm = hmFormatter.format(now);
    const inShift = currentHm >= meta.shiftStartTime && currentHm <= meta.shiftEndTime;

    const devices = devRes.rows.map((d) => {
      let permissions = {};
      try {
        permissions = JSON.parse(d.permissions_json || '{}');
      } catch (_) {}
      const lastSyncMs = d.last_sync_at ? new Date(d.last_sync_at).getTime() : 0;
      const minsSinceSync = lastSyncMs ? Math.round((Date.now() - lastSyncMs) / 60000) : null;
      const staleDuringShift = inShift && !d.revoked_at && (minsSinceSync === null || minsSinceSync > 30);

      return {
        id: d.id,
        userId: d.user_id,
        telecallerName: d.telecaller_name,
        telecallerEmail: d.telecaller_email,
        telecallerStatus: d.telecaller_status,
        deviceUid: d.device_uid,
        platform: d.platform,
        deviceName: d.device_name,
        appVersion: d.app_version,
        selectedSimSlot: d.selected_sim_slot,
        permissions,
        lastSyncAt: d.last_sync_at,
        minsSinceSync,
        staleDuringShift,
        revokedAt: d.revoked_at
      };
    });

    res.json({ inShift, shiftStartTime: meta.shiftStartTime, shiftEndTime: meta.shiftEndTime, devices });
  } catch (error) {
    console.error('getAdminDevices error:', error);
    res.status(500).json({ error: 'Server error fetching devices.' });
  }
};

// Admin: CSV export of telecaller performance
exports.exportAdminReportCsv = async (req, res) => {
  try {
    const { range = 'today', from, to } = req.query;
    const meta = await getCompanyMeta(req.user.companyRegNum);
    const { startDate, endDate } = resolveDateRange(range, from, to, meta.timezone);

    const usersRes = await db.query(
      `SELECT id, name, email FROM users WHERE role = 'telecaller' ORDER BY name ASC`
    );
    const perfRes = await db.query(
      `SELECT telecaller_id,
              COALESCE(SUM(working_seconds), 0) AS working_seconds,
              COALESCE(SUM(calling_seconds), 0) AS calling_seconds,
              COALESCE(SUM(total_calls), 0) AS total_calls,
              COALESCE(SUM(connected_calls), 0) AS connected_calls,
              COALESCE(SUM(not_connected_calls), 0) AS not_connected_calls,
              COALESCE(SUM(missed_calls), 0) AS missed_calls,
              COALESCE(SUM(sales_count), 0) AS sales_count
       FROM daily_performance
       WHERE date >= $1 AND date <= $2
       GROUP BY telecaller_id`,
      [startDate, endDate]
    );

    const perfMap = new Map();
    let teamSales = 0;
    for (const r of perfRes.rows) {
      perfMap.set(r.telecaller_id, r);
      teamSales += parseInt(r.sales_count || '0', 10);
    }

    const header = [
      'Name',
      'Mobile/Email',
      'Working Time (min)',
      'Calling Time (min)',
      'Total Calls',
      'Connected Calls',
      'Not Connected Calls',
      'Missed Calls',
      'Avg Call Duration (sec)',
      'Calling Efficiency %',
      'Talk Time Utilisation %',
      'My Sales',
      'Team Sales',
      'Sales Share %',
      'Conversion %'
    ].join(',');

    const lines = [header];
    for (const u of usersRes.rows) {
      const p = perfMap.get(u.id) || {};
      const m = computeMetricsSummary({
        workingSeconds: parseInt(p.working_seconds || '0', 10),
        callingSeconds: parseInt(p.calling_seconds || '0', 10),
        totalCalls: parseInt(p.total_calls || '0', 10),
        connectedCalls: parseInt(p.connected_calls || '0', 10),
        notConnectedCalls: parseInt(p.not_connected_calls || '0', 10),
        missedCalls: parseInt(p.missed_calls || '0', 10),
        mySales: parseInt(p.sales_count || '0', 10),
        teamSales
      });
      const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
      lines.push([
        esc(u.name),
        esc(u.email),
        Math.round(m.workingSeconds / 60),
        Math.round(m.callingSeconds / 60),
        m.totalCalls,
        m.connectedCalls,
        m.notConnectedCalls,
        m.missedCalls,
        m.avgCallDurationSeconds,
        m.callingEfficiencyPct,
        m.talkTimeUtilisationPct,
        m.mySales,
        m.teamSales,
        m.salesSharePct,
        m.conversionPct
      ].join(','));
    }

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="telecaller-performance-${startDate}-to-${endDate}.csv"`);
    res.send(lines.join('\n'));
  } catch (error) {
    console.error('exportAdminReportCsv error:', error);
    res.status(500).json({ error: 'Server error exporting CSV.' });
  }
};
