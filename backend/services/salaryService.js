const db = require('../config/database');
const { getCompanyDateString } = require('./metricsService');

/**
 * Round to 2 decimal places using integer paise/cents arithmetic.
 */
function round2(val) {
  const num = Number(val) || 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

function toPaise(val) {
  return Math.round((Number(val) || 0) * 100);
}

function fromPaise(paise) {
  return Math.round(paise) / 100;
}

/**
 * Validate that efficiency_slab rules do not overlap.
 * Range semantics: min_value <= eff < max_value (null max_value = +Infinity).
 */
function validateEfficiencySlabs(rules) {
  const slabs = (rules || [])
    .filter((r) => r.rule_type === 'efficiency_slab' || r.ruleType === 'efficiency_slab')
    .map((r) => ({
      min: Number(r.min_value ?? r.minValue ?? 0),
      max: (r.max_value ?? r.maxValue) === null || (r.max_value ?? r.maxValue) === '' || (r.max_value ?? r.maxValue) === undefined
        ? Infinity
        : Number(r.max_value ?? r.maxValue)
    }))
    .sort((a, b) => a.min - b.min);

  for (let i = 0; i < slabs.length; i++) {
    if (slabs[i].max <= slabs[i].min) {
      return `Invalid efficiency slab: max (${slabs[i].max}) must be greater than min (${slabs[i].min}).`;
    }
    if (i > 0 && slabs[i].min < slabs[i - 1].max) {
      return `Overlapping efficiency slabs: [${slabs[i - 1].min}, ${slabs[i - 1].max}) overlaps [${slabs[i].min}, ${slabs[i].max}).`;
    }
  }
  return null;
}

/**
 * Pure calculation engine (no DB I/O) — used by both server recalculation and unit tests.
 */
function calculateSalaryFromInputs({
  plan,
  rules = [],
  proRataFactor = 1,
  actualWorkingMinutes = 0,
  actualCallingMinutes = 0,
  actualTotalCalls = 0,
  actualConnectedCalls = 0,
  actualApprovedSales = 0,
  adjustmentAmount = 0,
  existingStatus = null
}) {
  const factor = Math.max(0, Math.min(1, Number(proRataFactor) || 1));
  const effBasePaise = Math.round(toPaise(plan.base_salary) * factor);
  const effBaseSalary = fromPaise(effBasePaise);

  const rawTargets = {
    callingMinutes: Number(plan.target_calling_minutes || 0),
    connectedCalls: Number(plan.target_connected_calls || 0),
    efficiencyPct: Number(plan.target_efficiency_pct || 0),
    sales: Number(plan.target_sales || 0)
  };

  const effTargets = {
    callingMinutes: rawTargets.callingMinutes > 0 ? Math.max(1, Math.round(rawTargets.callingMinutes * factor)) : 0,
    connectedCalls: rawTargets.connectedCalls > 0 ? Math.max(1, Math.round(rawTargets.connectedCalls * factor)) : 0,
    efficiencyPct: rawTargets.efficiencyPct,
    sales: rawTargets.sales > 0 ? Math.max(1, Math.round(rawTargets.sales * factor)) : 0
  };

  const efficiencyPct = actualTotalCalls > 0
    ? round2((actualConnectedCalls / actualTotalCalls) * 100)
    : 0;

  // Build active (used) metrics and rescale weights to 100
  const candidates = [
    { key: 'callingMinutes', label: 'Calling Minutes', target: effTargets.callingMinutes, actual: actualCallingMinutes, weight: Number(plan.weight_calling_minutes || 0) },
    { key: 'connectedCalls', label: 'Connected Calls', target: effTargets.connectedCalls, actual: actualConnectedCalls, weight: Number(plan.weight_connected_calls || 0) },
    { key: 'efficiencyPct', label: 'Calling Efficiency %', target: effTargets.efficiencyPct, actual: efficiencyPct, weight: Number(plan.weight_efficiency || 0) },
    { key: 'sales', label: 'Approved Sales', target: effTargets.sales, actual: actualApprovedSales, weight: Number(plan.weight_sales || 0) }
  ];

  const used = candidates.filter((m) => m.target > 0 && m.weight > 0);
  const totalUsedWeight = used.reduce((s, m) => s + m.weight, 0);

  let weightedSum = 0;
  let targetMet = used.length > 0;
  const metricBreakdown = candidates.map((m) => {
    if (m.target <= 0 || m.weight <= 0 || totalUsedWeight <= 0) {
      return { ...m, used: false, rescaledWeight: 0, ratio: 1, met: true };
    }
    const rescaledWeight = (m.weight / totalUsedWeight) * 100;
    const ratio = Math.min(m.actual / m.target, 1);
    const met = m.actual >= m.target;
    if (!met) targetMet = false;
    weightedSum += (m.weight / totalUsedWeight) * ratio;
    return {
      ...m,
      used: true,
      rescaledWeight: round2(rescaledWeight),
      ratio: Number(ratio.toFixed(4)),
      met
    };
  });

  const achievementPct = used.length > 0 ? round2(weightedSum * 100) : 100;

  // Base payable
  let basePayablePaise = 0;
  let status = existingStatus === 'approved' || existingStatus === 'paid' ? existingStatus : 'estimated';

  if (targetMet) {
    basePayablePaise = effBasePaise;
  } else {
    const policy = plan.below_target_policy || 'pro_rata';
    if (policy === 'full_base') {
      basePayablePaise = effBasePaise;
    } else if (policy === 'hold_for_review') {
      basePayablePaise = 0;
      if (status === 'estimated') status = 'under_review';
    } else {
      // pro_rata
      basePayablePaise = Math.round((effBasePaise * achievementPct) / 100);
    }
  }

  // Incentives (apply ONLY if incentives_enabled !== false AND target_met)
  const incentivesEnabled = plan.incentives_enabled !== false;
  let incentivePaise = 0;
  const incentiveDetails = [];

  if (incentivesEnabled && targetMet) {
    for (const r of rules) {
      const type = r.rule_type || r.ruleType;
      const amtPaise = toPaise(r.amount);
      if (type === 'per_extra_sale' && effTargets.sales > 0) {
        const extra = Math.max(0, actualApprovedSales - effTargets.sales);
        const earned = extra * amtPaise;
        if (earned > 0) {
          incentivePaise += earned;
          incentiveDetails.push({ type, units: extra, rate: fromPaise(amtPaise), amount: fromPaise(earned) });
        }
      } else if (type === 'per_extra_connected_call' && effTargets.connectedCalls > 0) {
        const extra = Math.max(0, actualConnectedCalls - effTargets.connectedCalls);
        const earned = extra * amtPaise;
        if (earned > 0) {
          incentivePaise += earned;
          incentiveDetails.push({ type, units: extra, rate: fromPaise(amtPaise), amount: fromPaise(earned) });
        }
      } else if (type === 'per_extra_calling_minute' && effTargets.callingMinutes > 0) {
        const extra = Math.max(0, actualCallingMinutes - effTargets.callingMinutes);
        const earned = extra * amtPaise;
        if (earned > 0) {
          incentivePaise += earned;
          incentiveDetails.push({ type, units: extra, rate: fromPaise(amtPaise), amount: fromPaise(earned) });
        }
      } else if (type === 'efficiency_slab') {
        const minV = Number(r.min_value ?? r.minValue ?? 0);
        const maxV = (r.max_value ?? r.maxValue) === null || (r.max_value ?? r.maxValue) === undefined || (r.max_value ?? r.maxValue) === ''
          ? Infinity
          : Number(r.max_value ?? r.maxValue);
        if (efficiencyPct >= minV && efficiencyPct < maxV) {
          incentivePaise += amtPaise;
          incentiveDetails.push({ type, min: minV, max: maxV === Infinity ? null : maxV, amount: fromPaise(amtPaise) });
        }
      }
    }

    if (plan.max_incentive !== null && plan.max_incentive !== undefined) {
      const capPaise = toPaise(plan.max_incentive);
      if (incentivePaise > capPaise) {
        incentivePaise = capPaise;
      }
    }
  }

  const adjPaise = toPaise(adjustmentAmount);
  const totalPaise = basePayablePaise + incentivePaise + adjPaise;

  return {
    effectiveBaseSalary: effBaseSalary,
    proRataFactor: Number(factor.toFixed(4)),
    effectiveTargets: effTargets,
    actuals: {
      workingMinutes: actualWorkingMinutes,
      callingMinutes: actualCallingMinutes,
      totalCalls: actualTotalCalls,
      connectedCalls: actualConnectedCalls,
      efficiencyPct,
      approvedSales: actualApprovedSales
    },
    achievementPct,
    targetMet,
    basePayable: fromPaise(basePayablePaise),
    incentiveAmount: fromPaise(incentivePaise),
    adjustmentAmount: fromPaise(adjPaise),
    totalPayable: fromPaise(totalPaise),
    status,
    breakdown: {
      metrics: metricBreakdown,
      belowTargetPolicy: plan.below_target_policy || 'pro_rata',
      incentivesEnabled,
      incentiveDetails,
      maxIncentive: plan.max_incentive !== null && plan.max_incentive !== undefined ? Number(plan.max_incentive) : null
    }
  };
}

function getMonthBounds(monthStr) {
  const [y, m] = monthStr.split('-').map((v) => parseInt(v, 10));
  const totalDays = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const startDate = `${monthStr}-01`;
  const endDate = `${monthStr}-${String(totalDays).padStart(2, '0')}`;
  return { startDate, endDate, totalDays };
}

/**
 * Recalculate and upsert salary_calculations for a telecaller in YYYY-MM.
 * Skips if already approved or paid (frozen).
 */
async function recalculateMonthForTelecaller(telecallerId, monthStr) {
  const { startDate, endDate, totalDays } = getMonthBounds(monthStr);

  // Check if frozen
  const existingRes = await db.query(
    `SELECT * FROM salary_calculations WHERE telecaller_id = $1 AND month = $2`,
    [telecallerId, monthStr]
  );
  const existing = existingRes.rows[0] || null;
  if (existing && (existing.status === 'approved' || existing.status === 'paid')) {
    return existing;
  }

  // Find active plan assignment overlapping this month
  const assignRes = await db.query(
    `SELECT a.*, p.*
     FROM salary_plan_assignments a
     JOIN salary_plans p ON p.id = a.plan_id
     WHERE a.telecaller_id = $1
       AND a.effective_from <= $2
       AND (a.effective_to IS NULL OR a.effective_to >= $3)
     ORDER BY a.effective_from DESC LIMIT 1`,
    [telecallerId, endDate, startDate]
  );

  if (assignRes.rows.length === 0) {
    return null;
  }

  const row = assignRes.rows[0];
  const planId = row.plan_id;

  // Calendar-day pro-rata factor
  const effFromStr = new Date(row.effective_from).toISOString().slice(0, 10);
  const effToStr = row.effective_to ? new Date(row.effective_to).toISOString().slice(0, 10) : endDate;
  const clipStart = effFromStr > startDate ? effFromStr : startDate;
  const clipEnd = effToStr < endDate ? effToStr : endDate;
  const msPerDay = 86400000;
  const activeDays = Math.max(
    1,
    Math.floor((new Date(`${clipEnd}T00:00:00Z`) - new Date(`${clipStart}T00:00:00Z`)) / msPerDay) + 1
  );
  const proRataFactor = Math.min(1, activeDays / totalDays);

  const rulesRes = await db.query('SELECT * FROM incentive_rules WHERE plan_id = $1 ORDER BY id ASC', [planId]);

  const minCallSec = Math.max(1, parseInt(row.min_call_seconds || 1, 10));

  // Query actuals from synced_call_logs, daily_performance, and approved sales
  const [callsAgg, perfAgg, salesAgg, adjAgg, shortCallsRes, repeatedCallsRes] = await Promise.all([
    db.query(
      `SELECT
         COUNT(*) AS total_calls,
         COUNT(*) FILTER (WHERE duration_seconds >= $4) AS connected_calls,
         COALESCE(SUM(duration_seconds) FILTER (WHERE duration_seconds >= $4), 0) AS calling_seconds
       FROM synced_call_logs
       WHERE telecaller_id = $1 AND date >= $2 AND date <= $3`,
      [telecallerId, startDate, endDate, minCallSec]
    ),
    db.query(
      `SELECT
         COALESCE(SUM(working_seconds), 0) AS working_seconds,
         MAX(last_synced_at) AS last_synced_at,
         BOOL_OR(is_incomplete) AS is_incomplete
       FROM daily_performance
       WHERE telecaller_id = $1 AND date >= $2 AND date <= $3`,
      [telecallerId, startDate, endDate]
    ),
    db.query(
      `SELECT COUNT(*) AS approved_sales
       FROM sales
       WHERE telecaller_id = $1 AND date >= $2 AND date <= $3 AND status = 'approved'`,
      [telecallerId, startDate, endDate]
    ),
    db.query(
      `SELECT COALESCE(SUM(amount), 0) AS adj_total
       FROM salary_adjustments
       WHERE telecaller_id = $1 AND month = $2`,
      [telecallerId, monthStr]
    ),
    db.query(
      `SELECT COUNT(*) AS cnt FROM synced_call_logs
       WHERE telecaller_id = $1 AND date >= $2 AND date <= $3 AND duration_seconds > 0 AND duration_seconds < $4`,
      [telecallerId, startDate, endDate, Math.min(5, minCallSec)]
    ),
    db.query(
      `SELECT normalized_number, date, COUNT(*) AS cnt
       FROM synced_call_logs
       WHERE telecaller_id = $1 AND date >= $2 AND date <= $3
       GROUP BY normalized_number, date
       HAVING COUNT(*) >= 5
       LIMIT 10`,
      [telecallerId, startDate, endDate]
    )
  ]);

  const actualWorkingMinutes = Math.round((parseInt(perfAgg.rows[0]?.working_seconds || '0', 10)) / 60);
  const actualCallingMinutes = Math.round((parseInt(callsAgg.rows[0]?.calling_seconds || '0', 10)) / 60);
  const actualTotalCalls = parseInt(callsAgg.rows[0]?.total_calls || '0', 10);
  const actualConnectedCalls = parseInt(callsAgg.rows[0]?.connected_calls || '0', 10);
  const actualApprovedSales = parseInt(salesAgg.rows[0]?.approved_sales || '0', 10);
  const adjustmentAmount = Number(adjAgg.rows[0]?.adj_total || 0);
  const dataIncomplete = Boolean(perfAgg.rows[0]?.is_incomplete);
  const lastSyncedAt = perfAgg.rows[0]?.last_synced_at || null;

  const fairUseFlags = [];
  const shortCnt = parseInt(shortCallsRes.rows[0]?.cnt || '0', 10);
  if (shortCnt > 0) {
    fairUseFlags.push({ type: 'short_calls', count: shortCnt, message: `${shortCnt} very short call(s) below ${Math.min(5, minCallSec)}s` });
  }
  if (repeatedCallsRes.rows.length > 0) {
    fairUseFlags.push({
      type: 'repeated_calls',
      count: repeatedCallsRes.rows.length,
      message: `Repeated calls (>=5/day) to ${repeatedCallsRes.rows.length} number(s)`
    });
  }

  const calc = calculateSalaryFromInputs({
    plan: row,
    rules: rulesRes.rows,
    proRataFactor,
    actualWorkingMinutes,
    actualCallingMinutes,
    actualTotalCalls,
    actualConnectedCalls,
    actualApprovedSales,
    adjustmentAmount
  });

  const planSnapshot = {
    id: planId,
    name: row.name,
    base_salary: Number(row.base_salary),
    target_calling_minutes: Number(row.target_calling_minutes),
    target_connected_calls: Number(row.target_connected_calls),
    target_efficiency_pct: Number(row.target_efficiency_pct),
    target_sales: Number(row.target_sales),
    weight_calling_minutes: Number(row.weight_calling_minutes),
    weight_connected_calls: Number(row.weight_connected_calls),
    weight_efficiency: Number(row.weight_efficiency),
    weight_sales: Number(row.weight_sales),
    below_target_policy: row.below_target_policy,
    min_call_seconds: minCallSec,
    max_incentive: row.max_incentive !== null ? Number(row.max_incentive) : null,
    incentives_enabled: row.incentives_enabled !== false,
    rules: rulesRes.rows
  };

  const upsertRes = await db.query(
    `INSERT INTO salary_calculations (
       telecaller_id, month, plan_id, plan_snapshot,
       actual_working_minutes, actual_calling_minutes, actual_total_calls, actual_connected_calls,
       actual_efficiency_pct, actual_sales, achievement_pct, target_met, pro_rata_factor,
       base_payable, incentive_amount, adjustment_amount, total_payable, status,
       breakdown_json, fair_use_flags, data_incomplete, last_synced_at, calculated_at
     ) VALUES (
       $1, $2, $3, $4,
       $5, $6, $7, $8,
       $9, $10, $11, $12, $13,
       $14, $15, $16, $17, $18,
       $19, $20, $21, $22, CURRENT_TIMESTAMP
     )
     ON CONFLICT (telecaller_id, month) DO UPDATE SET
       plan_id = EXCLUDED.plan_id,
       plan_snapshot = EXCLUDED.plan_snapshot,
       actual_working_minutes = EXCLUDED.actual_working_minutes,
       actual_calling_minutes = EXCLUDED.actual_calling_minutes,
       actual_total_calls = EXCLUDED.actual_total_calls,
       actual_connected_calls = EXCLUDED.actual_connected_calls,
       actual_efficiency_pct = EXCLUDED.actual_efficiency_pct,
       actual_sales = EXCLUDED.actual_sales,
       achievement_pct = EXCLUDED.achievement_pct,
       target_met = EXCLUDED.target_met,
       pro_rata_factor = EXCLUDED.pro_rata_factor,
       base_payable = EXCLUDED.base_payable,
       incentive_amount = EXCLUDED.incentive_amount,
       adjustment_amount = EXCLUDED.adjustment_amount,
       total_payable = EXCLUDED.total_payable,
       status = CASE
         WHEN salary_calculations.status IN ('approved', 'paid') THEN salary_calculations.status
         ELSE EXCLUDED.status
       END,
       breakdown_json = EXCLUDED.breakdown_json,
       fair_use_flags = EXCLUDED.fair_use_flags,
       data_incomplete = EXCLUDED.data_incomplete,
       last_synced_at = EXCLUDED.last_synced_at,
       calculated_at = CURRENT_TIMESTAMP
     RETURNING *`,
    [
      telecallerId,
      monthStr,
      planId,
      JSON.stringify(planSnapshot),
      actualWorkingMinutes,
      actualCallingMinutes,
      actualTotalCalls,
      actualConnectedCalls,
      calc.actuals.efficiencyPct,
      actualApprovedSales,
      calc.achievementPct,
      calc.targetMet,
      calc.proRataFactor,
      calc.basePayable,
      calc.incentiveAmount,
      calc.adjustmentAmount,
      calc.totalPayable,
      calc.status,
      JSON.stringify(calc.breakdown),
      JSON.stringify(fairUseFlags),
      dataIncomplete,
      lastSyncedAt
    ]
  );

  return upsertRes.rows[0];
}

async function recalculateMonthForAllCompanies(monthStr = getCompanyDateString(new Date(), 'Asia/Kolkata').slice(0, 7)) {
  const companiesRes = await db.queryMain('SELECT reg_num FROM companies');
  for (const c of companiesRes.rows) {
    if (!c.reg_num) continue;
    try {
      await db.dbStorage.run({ companyRegNum: c.reg_num }, async () => {
        const usersRes = await db.query("SELECT id FROM users WHERE role = 'telecaller'");
        for (const u of usersRes.rows) {
          await recalculateMonthForTelecaller(u.id, monthStr);
        }
      });
    } catch (err) {
      console.error(`[SalaryNightly] Failed for company ${c.reg_num}:`, err.message);
    }
  }
}

module.exports = {
  round2,
  validateEfficiencySlabs,
  calculateSalaryFromInputs,
  recalculateMonthForTelecaller,
  recalculateMonthForAllCompanies
};
