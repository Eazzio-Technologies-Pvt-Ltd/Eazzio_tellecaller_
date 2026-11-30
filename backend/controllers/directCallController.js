/**
 * Direct Call Controller
 * Handles direct calls made without a pre-existing lead.
 * Automatically creates or finds a lead by phone number on feedback save.
 */
const db = require('../config/database');

// POST /api/direct-calls
// Save a direct call log. Creates or reuses a lead by phone number.
exports.submitDirectCall = async (req, res) => {
  try {
    const telecallerId = req.user.id;
    const {
      phoneNumber,
      callStatus,     // Answered | Not Answered | Busy | Switched Off
      callOutcome,    // Interested | Not Interested | Follow-up Required | Converted
      duration = 0,
      customerName,
      feedback,
      followUpDate,
    } = req.body;

    if (!phoneNumber || !callStatus || !callOutcome) {
      return res.status(400).json({ error: 'phoneNumber, callStatus and callOutcome are required.' });
    }

    const cleanPhone = String(phoneNumber).trim();

    // 1. Find an existing contact with this phone number (across all campaigns for this company)
    let contact = null;
    const existing = await db.query(
      'SELECT * FROM contacts WHERE phone_number = $1 ORDER BY created_at DESC LIMIT 1',
      [cleanPhone]
    );
    if (existing.rows.length > 0) {
      contact = existing.rows[0];

      // Update customer name if not set and a name was provided
      if (customerName && (!contact.name || contact.name === 'Unknown')) {
        await db.query('UPDATE contacts SET name = $1 WHERE id = $2', [customerName.trim(), contact.id]);
        contact.name = customerName.trim();
      }

      // Update follow-up date if provided
      if (followUpDate) {
        await db.query('UPDATE contacts SET follow_up_date = $1, status = $2 WHERE id = $3',
          [followUpDate, 'follow_up', contact.id]);
      }
    } else {
      // 2. Create a new contact (lead) with phone number (reset sequence to 1 if table is empty)
      try {
        const cntRes = await db.query('SELECT COUNT(*) AS cnt FROM contacts');
        if (parseInt(cntRes.rows[0]?.cnt || 0, 10) === 0) {
          await db.query("SELECT setval(pg_get_serial_sequence('contacts', 'id'), 1, false)");
        }
      } catch (_) {}
      const name = customerName && customerName.trim() ? customerName.trim() : (cleanPhone);
      const newContact = await db.query(
        `INSERT INTO contacts (name, phone_number, status, assigned_to, added_by, created_at, follow_up_date)
         VALUES ($1, $2, $3, $4, $5, NOW(), $6) RETURNING *`,
        [name, cleanPhone, followUpDate ? 'follow_up' : 'pending', telecallerId, telecallerId, followUpDate || null]
      );
      contact = newContact.rows[0];
    }

    // 3. Check if call recording is enabled for company and subscription is active
    let hasRecording = false;
    if (req.user && req.user.companyRegNum) {
      const compCheck = await db.queryMain(
        'SELECT plan_type, call_recording_enabled, call_recording_end_date FROM companies WHERE reg_num = $1',
        [req.user.companyRegNum]
      );
      if (compCheck.rows.length > 0) {
        const company = compCheck.rows[0];
        const plan = company.plan_type || 'monthly';
        if (plan === 'growth') {
          hasRecording = true;
        } else if (plan === 'basic') {
          hasRecording = false;
        } else if (company.call_recording_enabled === 1) {
          const endDate = company.call_recording_end_date;
          if (endDate) {
            const now = new Date();
            const expiry = db.parseSafeDate(endDate);
            if (expiry && expiry >= now) {
              hasRecording = true;
            }
          }
        }
      }
    }

    let recordingUrl = null;
    if (req.file) {
      if (hasRecording) {
        recordingUrl = `/uploads/recordings/${req.file.filename}`;
      } else {
        const fs = require('fs');
        fs.unlink(req.file.path, (err) => {
          if (err) console.error('Error deleting unauthorized direct call recording:', err.message);
        });
      }
    }

    // 4. Save the direct call log
    const callStatusDb = callStatus.toLowerCase().replace(/ /g, '_');  // e.g. not_answered
    const durationInt = parseInt(duration, 10) || 0;

    const logResult = await db.query(
      `INSERT INTO direct_call_logs
        (contact_id, telecaller_id, phone_number, call_status, call_outcome, duration, feedback, follow_up_date, calling_source, recording_url, called_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'calling_pad', $9, NOW())
       RETURNING *`,
      [contact.id, telecallerId, cleanPhone, callStatusDb, callOutcome, durationInt, feedback || '', followUpDate || null, recordingUrl]
    );
    const log = logResult.rows[0];

    return res.status(201).json({
      message: 'Direct call saved successfully.',
      log,
      contact: { id: contact.id, name: contact.name, phoneNumber: cleanPhone },
      isNewLead: existing.rows.length === 0,
    });
  } catch (err) {
    console.error('submitDirectCall error:', err);
    return res.status(500).json({ error: 'Failed to save direct call log.' });
  }
};

// GET /api/direct-calls
// Fetch direct call history for the current telecaller with optional filters.
exports.getDirectCallHistory = async (req, res) => {
  try {
    const telecallerId = req.user.id;
    const { date, startDate, endDate, callStatus, callOutcome } = req.query;

    let whereClauses = ['d.telecaller_id = $1'];
    const params = [telecallerId];
    let idx = 2;

    if (date) {
      whereClauses.push(`DATE(d.called_at AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata') = $${idx++}`);
      params.push(date);
    } else if (startDate && endDate) {
      whereClauses.push(`DATE(d.called_at AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata') BETWEEN $${idx++} AND $${idx++}`);
      params.push(startDate, endDate);
    }

    if (callStatus) {
      whereClauses.push(`d.call_status = $${idx++}`);
      params.push(callStatus.toLowerCase().replace(/ /g, '_'));
    }

    if (callOutcome) {
      whereClauses.push(`d.call_outcome = $${idx++}`);
      params.push(callOutcome);
    }

    const whereStr = whereClauses.join(' AND ');

    const result = await db.query(
      `SELECT
         d.id,
         d.phone_number,
         COALESCE(c.name, d.phone_number) AS customer_name,
         d.call_status,
         d.call_outcome,
         d.duration,
         d.feedback,
         d.follow_up_date,
         d.called_at,
         c.id AS contact_id
       FROM direct_call_logs d
       LEFT JOIN contacts c ON c.id = d.contact_id
       WHERE ${whereStr}
       ORDER BY d.called_at DESC
       LIMIT 200`,
      params
    );

    // Aggregate stats for the filtered period
    const statsResult = await db.query(
      `SELECT
         COUNT(*) AS total_calls,
         COUNT(*) FILTER (WHERE call_status = 'answered') AS answered_calls,
         COUNT(*) FILTER (WHERE call_status != 'answered') AS missed_calls,
         COUNT(*) FILTER (WHERE call_outcome = 'Follow-up Required') AS follow_ups
       FROM direct_call_logs d
       WHERE ${whereStr}`,
      params
    );

    // Count new leads created today via direct calling
    const todayStr = new Date().toISOString().split('T')[0];
    const newLeadsResult = await db.query(
      `SELECT COUNT(*) AS new_leads
       FROM contacts
       WHERE added_by = $1
         AND DATE(created_at AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata') = $2
         AND EXISTS (
           SELECT 1 FROM direct_call_logs dl WHERE dl.contact_id = contacts.id AND dl.telecaller_id = $1
         )`,
      [telecallerId, date || todayStr]
    );

    const statsRow = statsResult.rows[0] || {};
    const newLeads = parseInt(newLeadsResult.rows[0]?.new_leads || 0, 10);

    return res.json({
      calls: result.rows,
      stats: {
        totalCalls: parseInt(statsRow.total_calls || 0, 10),
        answeredCalls: parseInt(statsRow.answered_calls || 0, 10),
        missedCalls: parseInt(statsRow.missed_calls || 0, 10),
        followUps: parseInt(statsRow.follow_ups || 0, 10),
        newLeads,
      },
    });
  } catch (err) {
    console.error('getDirectCallHistory error:', err);
    return res.status(500).json({ error: 'Failed to fetch call history.' });
  }
};

// GET /api/direct-calls/stats/today
// Quick stats widget for dashboard.
exports.getTodayStats = async (req, res) => {
  try {
    const telecallerId = req.user.id;
    const todayStr = new Date().toISOString().split('T')[0];

    const statsResult = await db.query(
      `SELECT
         COUNT(*) AS total_calls,
         COUNT(*) FILTER (WHERE call_status = 'answered') AS answered_calls,
         COUNT(*) FILTER (WHERE call_status != 'answered') AS missed_calls,
         COUNT(*) FILTER (WHERE call_outcome = 'Follow-up Required') AS follow_ups
       FROM direct_call_logs
       WHERE telecaller_id = $1
         AND DATE(called_at AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata') = $2`,
      [telecallerId, todayStr]
    );

    const newLeadsResult = await db.query(
      `SELECT COUNT(*) AS new_leads
       FROM contacts
       WHERE added_by = $1
         AND DATE(created_at AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata') = $2
         AND EXISTS (
           SELECT 1 FROM direct_call_logs dl WHERE dl.contact_id = contacts.id AND dl.telecaller_id = $1
         )`,
      [telecallerId, todayStr]
    );

    const row = statsResult.rows[0] || {};
    return res.json({
      totalCalls: parseInt(row.total_calls || 0, 10),
      answeredCalls: parseInt(row.answered_calls || 0, 10),
      missedCalls: parseInt(row.missed_calls || 0, 10),
      followUps: parseInt(row.follow_ups || 0, 10),
      newLeads: parseInt(newLeadsResult.rows[0]?.new_leads || 0, 10),
    });
  } catch (err) {
    console.error('getTodayStats error:', err);
    return res.status(500).json({ error: 'Failed to fetch today stats.' });
  }
};

