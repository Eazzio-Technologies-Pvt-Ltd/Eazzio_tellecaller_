const db = require('../config/database');

/**
 * Normalize a phone number by stripping spaces, dashes, parentheses,
 * leading +91 / 91 (for >10 digit Indian numbers), and leading 0s.
 */
function normalizePhoneNumber(raw) {
  if (!raw) return '';
  let digits = String(raw).replace(/[^\d]/g, '');
  if (!digits) return '';
  // Strip leading 00
  if (digits.startsWith('00')) {
    digits = digits.slice(2);
  }
  // Strip leading 91 if 12 digits (Indian country code)
  if (digits.length === 12 && digits.startsWith('91')) {
    digits = digits.slice(2);
  }
  // Strip leading 0 if 11 digits (STD/trunk prefix)
  if (digits.length === 11 && digits.startsWith('0')) {
    digits = digits.slice(1);
  }
  // Fallback: if > 10 digits and ends with 10-digit mobile, keep last 10
  if (digits.length > 10) {
    digits = digits.slice(-10);
  }
  return digits;
}

/**
 * Merge overlapping or adjacent [startMs, endMs] intervals and return total duration in seconds.
 * Never counts overlapping time twice.
 */
function mergeIntervals(intervals) {
  if (!Array.isArray(intervals) || intervals.length === 0) {
    return { merged: [], totalSeconds: 0 };
  }

  const valid = intervals
    .map((iv) => ({
      startMs: Number(iv.startMs),
      endMs: Number(iv.endMs)
    }))
    .filter((iv) => Number.isFinite(iv.startMs) && Number.isFinite(iv.endMs) && iv.endMs > iv.startMs)
    .sort((a, b) => a.startMs - b.startMs);

  if (valid.length === 0) {
    return { merged: [], totalSeconds: 0 };
  }

  const merged = [{ ...valid[0] }];
  for (let i = 1; i < valid.length; i++) {
    const curr = valid[i];
    const last = merged[merged.length - 1];
    if (curr.startMs <= last.endMs) {
      if (curr.endMs > last.endMs) {
        last.endMs = curr.endMs;
      }
    } else {
      merged.push({ ...curr });
    }
  }

  const totalMs = merged.reduce((sum, iv) => sum + (iv.endMs - iv.startMs), 0);
  return {
    merged,
    totalSeconds: Math.round(totalMs / 1000)
  };
}

/**
 * Format a UTC Date (or ISO string) into YYYY-MM-DD in the given IANA timezone.
 */
function getCompanyDateString(dateInput = new Date(), timeZone = 'Asia/Kolkata') {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (isNaN(d.getTime())) return getCompanyDateString(new Date(), timeZone);
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: timeZone || 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });
  return formatter.format(d);
}

/**
 * Resolve date range filter (today | yesterday | week | month | custom) in company timezone.
 */
function resolveDateRange(range = 'today', from, to, timeZone = 'Asia/Kolkata') {
  const todayStr = getCompanyDateString(new Date(), timeZone);
  const todayDate = new Date(`${todayStr}T00:00:00Z`);

  const shiftDays = (base, deltaDays) => {
    const d = new Date(base.getTime() + deltaDays * 86400000);
    return d.toISOString().slice(0, 10);
  };

  switch (String(range || 'today').toLowerCase()) {
    case 'yesterday': {
      const y = shiftDays(todayDate, -1);
      return { startDate: y, endDate: y };
    }
    case 'week': {
      const dayOfWeek = todayDate.getUTCDay(); // 0=Sun..6=Sat
      const diffToMon = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
      return { startDate: shiftDays(todayDate, diffToMon), endDate: todayStr };
    }
    case 'month': {
      return { startDate: `${todayStr.slice(0, 7)}-01`, endDate: todayStr };
    }
    case 'custom': {
      const startDate = /^\d{4}-\d{2}-\d{2}$/.test(from || '') ? from : todayStr;
      const endDate = /^\d{4}-\d{2}-\d{2}$/.test(to || '') ? to : todayStr;
      return startDate <= endDate ? { startDate, endDate } : { startDate: endDate, endDate: startDate };
    }
    case 'today':
    default:
      return { startDate: todayStr, endDate: todayStr };
  }
}

/**
 * Compute all KPI metrics with safe zero-denominator handling.
 */
function computeMetricsSummary({
  workingSeconds = 0,
  callingSeconds = 0,
  totalCalls = 0,
  connectedCalls = 0,
  notConnectedCalls = 0,
  missedCalls = 0,
  mySales = 0,
  teamSales = 0
}) {
  const w = Math.max(0, Number(workingSeconds) || 0);
  const c = Math.max(0, Number(callingSeconds) || 0);
  const total = Math.max(0, Number(totalCalls) || 0);
  const conn = Math.max(0, Number(connectedCalls) || 0);
  const notConn = Math.max(0, Number(notConnectedCalls) || 0);
  const missed = Math.max(0, Number(missedCalls) || 0);
  const sales = Math.max(0, Number(mySales) || 0);
  const tSales = Math.max(0, Number(teamSales) || 0);

  const avgCallDurationSeconds = conn > 0 ? Math.round(c / conn) : 0;
  const callingEfficiencyPct = total > 0 ? Number(((conn / total) * 100).toFixed(1)) : 0;
  const talkTimeUtilisationPct = w > 0 ? Number(Math.min(100, (c / w) * 100).toFixed(1)) : 0;
  const salesSharePct = tSales > 0 ? Number(((sales / tSales) * 100).toFixed(1)) : 0;
  const conversionPct = conn > 0 ? Number(((sales / conn) * 100).toFixed(1)) : 0;

  return {
    workingSeconds: w,
    callingSeconds: c,
    totalCalls: total,
    connectedCalls: conn,
    notConnectedCalls: notConn,
    missedCalls: missed,
    avgCallDurationSeconds,
    callingEfficiencyPct,
    talkTimeUtilisationPct,
    mySales: sales,
    teamSales: tSales,
    salesDisplay: `${sales} / ${tSales}`,
    salesSharePct,
    conversionPct
  };
}

/**
 * Recompute and persist daily_performance for a telecaller on a specific YYYY-MM-DD date.
 */
async function recomputeDailyPerformance(telecallerId, dateStr) {
  const usageRes = await db.query(
    `SELECT start_at, end_at FROM app_usage_intervals WHERE telecaller_id = $1 AND date = $2`,
    [telecallerId, dateStr]
  );

  const callsRes = await db.query(
    `SELECT start_at, duration_seconds, status FROM synced_call_logs WHERE telecaller_id = $1 AND date = $2`,
    [telecallerId, dateStr]
  );

  const salesRes = await db.query(
    `SELECT COUNT(*) AS cnt FROM sales WHERE telecaller_id = $1 AND date = $2 AND status = 'approved'`,
    [telecallerId, dateStr]
  );

  const devRes = await db.query(
    `SELECT permissions_json, last_sync_at FROM devices WHERE user_id = $1 AND revoked_at IS NULL ORDER BY last_sync_at DESC NULLS LAST LIMIT 1`,
    [telecallerId]
  );

  const intervals = [];
  for (const row of usageRes.rows) {
    const startMs = new Date(row.start_at).getTime();
    const endMs = new Date(row.end_at).getTime();
    if (endMs > startMs) intervals.push({ startMs, endMs });
  }

  let callingSeconds = 0;
  let totalCalls = 0;
  let connectedCalls = 0;
  let notConnectedCalls = 0;
  let missedCalls = 0;

  for (const call of callsRes.rows) {
    totalCalls += 1;
    const dur = Math.max(0, Number(call.duration_seconds) || 0);
    if (call.status === 'connected') {
      connectedCalls += 1;
      callingSeconds += dur;
    } else if (call.status === 'missed') {
      missedCalls += 1;
    } else {
      notConnectedCalls += 1;
    }

    if (dur > 0) {
      const startMs = new Date(call.start_at).getTime();
      intervals.push({ startMs, endMs: startMs + dur * 1000 });
    }
  }

  const { totalSeconds: workingSeconds } = mergeIntervals(intervals);
  const salesCount = parseInt(salesRes.rows[0]?.cnt || '0', 10);

  let isIncomplete = false;
  let lastSyncedAt = null;
  if (devRes.rows.length > 0) {
    lastSyncedAt = devRes.rows[0].last_sync_at;
    try {
      const perms = JSON.parse(devRes.rows[0].permissions_json || '{}');
      if (perms.usageAccess === false || perms.callLog === false) {
        isIncomplete = true;
      }
    } catch (_) {}
  }

  await db.query(
    `INSERT INTO daily_performance
      (telecaller_id, date, working_seconds, calling_seconds, total_calls, connected_calls, not_connected_calls, missed_calls, sales_count, last_synced_at, is_incomplete)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, COALESCE($10, CURRENT_TIMESTAMP), $11)
     ON CONFLICT (telecaller_id, date) DO UPDATE SET
       working_seconds = EXCLUDED.working_seconds,
       calling_seconds = EXCLUDED.calling_seconds,
       total_calls = EXCLUDED.total_calls,
       connected_calls = EXCLUDED.connected_calls,
       not_connected_calls = EXCLUDED.not_connected_calls,
       missed_calls = EXCLUDED.missed_calls,
       sales_count = EXCLUDED.sales_count,
       last_synced_at = COALESCE(EXCLUDED.last_synced_at, daily_performance.last_synced_at),
       is_incomplete = EXCLUDED.is_incomplete`,
    [
      telecallerId,
      dateStr,
      workingSeconds,
      callingSeconds,
      totalCalls,
      connectedCalls,
      notConnectedCalls,
      missedCalls,
      salesCount,
      lastSyncedAt,
      isIncomplete
    ]
  );

  return {
    telecallerId,
    date: dateStr,
    workingSeconds,
    callingSeconds,
    totalCalls,
    connectedCalls,
    notConnectedCalls,
    missedCalls,
    salesCount,
    isIncomplete
  };
}

module.exports = {
  normalizePhoneNumber,
  mergeIntervals,
  getCompanyDateString,
  resolveDateRange,
  computeMetricsSummary,
  recomputeDailyPerformance
};
