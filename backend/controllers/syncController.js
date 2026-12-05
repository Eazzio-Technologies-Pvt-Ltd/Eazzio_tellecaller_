const db = require('../config/database');
const {
  normalizePhoneNumber,
  getCompanyDateString,
  recomputeDailyPerformance
} = require('../services/metricsService');
const { recalculateMonthForTelecaller } = require('../services/salaryService');

async function getCompanyConfig(companyRegNum) {
  if (!companyRegNum) {
    return {
      timezone: 'Asia/Kolkata',
      shiftStartTime: '09:30',
      shiftEndTime: '18:30',
      allowedWorkApps: [
        'com.google.android.dialer',
        'com.android.dialer',
        'com.samsung.android.dialer',
        'com.whatsapp.w4b'
      ]
    };
  }
  const res = await db.queryMain(
    `SELECT timezone, shift_start_time, shift_end_time, allowed_work_apps FROM companies WHERE reg_num = $1`,
    [companyRegNum]
  );
  const row = res.rows[0] || {};
  let allowedWorkApps = [];
  try {
    allowedWorkApps = JSON.parse(row.allowed_work_apps || '[]');
  } catch (_) {
    allowedWorkApps = [];
  }
  return {
    timezone: row.timezone || 'Asia/Kolkata',
    shiftStartTime: row.shift_start_time || '09:30',
    shiftEndTime: row.shift_end_time || '18:30',
    allowedWorkApps: Array.isArray(allowedWorkApps) ? allowedWorkApps : []
  };
}

exports.getWorkSessionStatus = async (req, res) => {
  try {
    const telecallerId = req.user.id;
    const config = await getCompanyConfig(req.user.companyRegNum);
    const todayStr = getCompanyDateString(new Date(), config.timezone);

    const openRes = await db.query(
      `SELECT id, punch_in_at, punch_out_at, date FROM work_sessions WHERE telecaller_id = $1 AND date = $2 ORDER BY punch_in_at DESC LIMIT 1`,
      [telecallerId, todayStr]
    );

    const activeSession = openRes.rows[0] || null;
    res.json({
      date: todayStr,
      isPunchedIn: Boolean(activeSession && !activeSession.punch_out_at),
      activeSession,
      config
    });
  } catch (error) {
    console.error('getWorkSessionStatus error:', error);
    res.status(500).json({ error: 'Server error fetching work session status.' });
  }
};

exports.punchIn = async (req, res) => {
  try {
    const telecallerId = req.user.id;
    const deviceId = req.user.deviceId || null;
    const config = await getCompanyConfig(req.user.companyRegNum);
    const now = new Date();
    const todayStr = getCompanyDateString(now, config.timezone);

    // Return existing open session if already punched in
    const openRes = await db.query(
      `SELECT * FROM work_sessions WHERE telecaller_id = $1 AND date = $2 AND punch_out_at IS NULL ORDER BY punch_in_at DESC LIMIT 1`,
      [telecallerId, todayStr]
    );
    if (openRes.rows.length > 0) {
      return res.json({ success: true, session: openRes.rows[0], alreadyPunchedIn: true });
    }

    const ins = await db.query(
      `INSERT INTO work_sessions (telecaller_id, device_id, date, punch_in_at) VALUES ($1, $2, $3, $4) RETURNING *`,
      [telecallerId, deviceId, todayStr, now]
    );
    await db.query(
      `UPDATE users
       SET status_changed_at = CASE WHEN status <> 'online' THEN CURRENT_TIMESTAMP ELSE status_changed_at END,
           status = 'online', last_active_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [telecallerId]
    );

    res.status(201).json({ success: true, session: ins.rows[0] });
  } catch (error) {
    console.error('punchIn error:', error);
    res.status(500).json({ error: 'Server error during punch in.' });
  }
};

exports.punchOut = async (req, res) => {
  try {
    const telecallerId = req.user.id;
    const config = await getCompanyConfig(req.user.companyRegNum);
    const now = new Date();
    const todayStr = getCompanyDateString(now, config.timezone);

    const upd = await db.query(
      `UPDATE work_sessions SET punch_out_at = $1 WHERE telecaller_id = $2 AND punch_out_at IS NULL RETURNING *`,
      [now, telecallerId]
    );
    await db.query(
      `UPDATE users
       SET status_changed_at = CASE WHEN status <> 'offline' THEN CURRENT_TIMESTAMP ELSE status_changed_at END,
           status = 'offline', last_active_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [telecallerId]
    );
    await recomputeDailyPerformance(telecallerId, todayStr);

    res.json({ success: true, session: upd.rows[0] || null });
  } catch (error) {
    console.error('punchOut error:', error);
    res.status(500).json({ error: 'Server error during punch out.' });
  }
};

// Return normalized company lead/customer numbers for offline local matching on mobile
exports.getLeadNumbers = async (req, res) => {
  try {
    const contactsRes = await db.query('SELECT id, phone_number FROM contacts');
    const map = {};
    for (const row of contactsRes.rows) {
      const norm = normalizePhoneNumber(row.phone_number);
      if (norm) {
        map[norm] = row.id;
      }
    }
    res.json({
      count: Object.keys(map).length,
      numbers: Object.keys(map)
    });
  } catch (error) {
    console.error('getLeadNumbers error:', error);
    res.status(500).json({ error: 'Server error fetching lead numbers.' });
  }
};

// Idempotent bulk sync for device status, usage intervals, and matched work calls
exports.syncBatch = async (req, res) => {
  const telecallerId = req.user.id;
  const {
    deviceUid,
    platform,
    appVersion,
    selectedSimSlot,
    permissions,
    appForegroundIntervals = [],
    workAppIntervals = [],
    calls = []
  } = req.body || {};

  try {
    const config = await getCompanyConfig(req.user.companyRegNum);
    const allowedSet = new Set(config.allowedWorkApps);

    // 1. Upsert device record
    let deviceId = req.user.deviceId || null;
    if (deviceUid) {
      const permsJson = JSON.stringify(permissions || {});
      const devRes = await db.query(
        `INSERT INTO devices (user_id, device_uid, platform, app_version, selected_sim_slot, permissions_json, last_sync_at)
         VALUES ($1, $2, $3, $4, $5, $6, CURRENT_TIMESTAMP)
         ON CONFLICT (user_id, device_uid) DO UPDATE SET
           platform = COALESCE(EXCLUDED.platform, devices.platform),
           app_version = COALESCE(EXCLUDED.app_version, devices.app_version),
           selected_sim_slot = COALESCE(EXCLUDED.selected_sim_slot, devices.selected_sim_slot),
           permissions_json = EXCLUDED.permissions_json,
           last_sync_at = CURRENT_TIMESTAMP
         RETURNING id, revoked_at`,
        [telecallerId, deviceUid, platform || 'android', appVersion || null, selectedSimSlot ?? null, permsJson]
      );
      if (devRes.rows.length > 0) {
        if (devRes.rows[0].revoked_at) {
          return res.status(401).json({ error: 'device_revoked', message: 'Device has been revoked.' });
        }
        deviceId = devRes.rows[0].id;
      }
    }

    const affectedDates = new Set();
    let insertedIntervals = 0;

    // 2. Insert app foreground intervals
    for (const iv of Array.isArray(appForegroundIntervals) ? appForegroundIntervals : []) {
      const startAt = new Date(iv.startAt);
      const endAt = new Date(iv.endAt);
      if (isNaN(startAt.getTime()) || isNaN(endAt.getTime()) || endAt <= startAt) continue;
      const dateStr = getCompanyDateString(startAt, config.timezone);
      affectedDates.add(dateStr);

      const ins = await db.query(
        `INSERT INTO app_usage_intervals (telecaller_id, device_id, package_name, source, start_at, end_at, date)
         VALUES ($1, $2, $3, 'app_foreground', $4, $5, $6)
         ON CONFLICT (telecaller_id, device_id, package_name, start_at, end_at) DO NOTHING`,
        [telecallerId, deviceId, iv.packageName || 'com.eazzio.eazzio_telecaller', startAt, endAt, dateStr]
      );
      insertedIntervals += ins.rowCount || 0;
    }

    // 3. Insert allow-listed work app intervals ONLY
    for (const iv of Array.isArray(workAppIntervals) ? workAppIntervals : []) {
      if (!iv.packageName || !allowedSet.has(iv.packageName)) continue;
      const startAt = new Date(iv.startAt);
      const endAt = new Date(iv.endAt);
      if (isNaN(startAt.getTime()) || isNaN(endAt.getTime()) || endAt <= startAt) continue;
      const dateStr = getCompanyDateString(startAt, config.timezone);
      affectedDates.add(dateStr);

      const ins = await db.query(
        `INSERT INTO app_usage_intervals (telecaller_id, device_id, package_name, source, start_at, end_at, date)
         VALUES ($1, $2, $3, 'work_app', $4, $5, $6)
         ON CONFLICT (telecaller_id, device_id, package_name, start_at, end_at) DO NOTHING`,
        [telecallerId, deviceId, iv.packageName, startAt, endAt, dateStr]
      );
      insertedIntervals += ins.rowCount || 0;
    }

    // 4. Build normalized company contact lookup for server-side privacy guard
    const contactsRes = await db.query('SELECT id, phone_number FROM contacts');
    const contactMap = new Map();
    for (const row of contactsRes.rows) {
      const norm = normalizePhoneNumber(row.phone_number);
      if (norm && !contactMap.has(norm)) {
        contactMap.set(norm, row.id);
      }
    }

    // 5. Insert matched work calls (deduplicated by telecaller + device + normalized_number + start_at)
    let insertedCalls = 0;
    for (const c of Array.isArray(calls) ? calls : []) {
      const norm = normalizePhoneNumber(c.phoneNumber);
      if (!norm) continue;
      const matchedContactId = contactMap.get(norm) || null;
      if (!matchedContactId) {
        // Privacy guard: never store non-company / personal numbers
        continue;
      }

      const startAt = new Date(c.startAt);
      if (isNaN(startAt.getTime())) continue;
      const durationSec = Math.max(0, parseInt(c.durationSeconds || 0, 10) || 0);
      const direction = ['outgoing', 'incoming', 'missed'].includes(c.direction) ? c.direction : 'outgoing';
      const status = durationSec > 0 ? 'connected' : (direction === 'missed' ? 'missed' : 'not_connected');
      const dateStr = getCompanyDateString(startAt, config.timezone);
      affectedDates.add(dateStr);

      const ins = await db.query(
        `INSERT INTO synced_call_logs
          (telecaller_id, device_id, contact_id, phone_number, normalized_number, direction, status, sim_slot, start_at, duration_seconds, date)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (telecaller_id, device_id, normalized_number, start_at) DO NOTHING`,
        [
          telecallerId,
          deviceId,
          matchedContactId,
          c.phoneNumber,
          norm,
          direction,
          status,
          c.simSlot ?? null,
          startAt,
          durationSec,
          dateStr
        ]
      );
      insertedCalls += ins.rowCount || 0;
    }

    // 6. Recompute daily_performance and monthly salary calculations for affected dates/months
    const todayStr = getCompanyDateString(new Date(), config.timezone);
    affectedDates.add(todayStr);
    const affectedMonths = new Set();
    for (const dStr of affectedDates) {
      await recomputeDailyPerformance(telecallerId, dStr);
      affectedMonths.add(dStr.slice(0, 7));
    }
    for (const mStr of affectedMonths) {
      try {
        await recalculateMonthForTelecaller(telecallerId, mStr);
      } catch (salErr) {
        console.error('Salary recalc error after sync:', salErr.message);
      }
    }

    await db.query('UPDATE users SET last_active_at = CURRENT_TIMESTAMP WHERE id = $1', [telecallerId]);

    res.json({
      success: true,
      insertedIntervals,
      insertedCalls,
      lastSyncedAt: new Date().toISOString(),
      config
    });
  } catch (error) {
    console.error('syncBatch error:', error);
    res.status(500).json({ error: 'Server error during batch sync.' });
  }
};
