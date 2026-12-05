const db = require('../config/database');
const { getCompanyDateString } = require('../services/metricsService');
const {
  validateEfficiencySlabs,
  recalculateMonthForTelecaller
} = require('../services/salaryService');

async function writeAuditLog({ entityType, entityId, telecallerId, action, req, details }) {
  try {
    await db.query(
      `INSERT INTO salary_audit_logs (entity_type, entity_id, telecaller_id, action, actor_id, actor_role, details)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        entityType,
        entityId || null,
        telecallerId || null,
        action,
        req.user?.id || null,
        req.user?.role || null,
        JSON.stringify(details || {})
      ]
    );
  } catch (err) {
    console.error('Audit log write error:', err.message);
  }
}

function validatePlanPayload(body) {
  const {
    name,
    baseSalary,
    weightCallingMinutes = 25,
    weightConnectedCalls = 25,
    weightEfficiency = 25,
    weightSales = 25,
    belowTargetPolicy = 'pro_rata',
    rules = []
  } = body || {};

  if (!name || !String(name).trim()) {
    return 'Plan name is required.';
  }
  if (Number(baseSalary) < 0 || isNaN(Number(baseSalary))) {
    return 'Base salary must be a valid non-negative number.';
  }
  const totalWeight =
    Number(weightCallingMinutes) +
    Number(weightConnectedCalls) +
    Number(weightEfficiency) +
    Number(weightSales);
  if (totalWeight !== 100) {
    return `Metric weights must total 100 (currently ${totalWeight}).`;
  }
  if (!['pro_rata', 'full_base', 'hold_for_review'].includes(belowTargetPolicy)) {
    return 'Invalid below_target_policy.';
  }
  const slabErr = validateEfficiencySlabs(rules);
  if (slabErr) return slabErr;
  return null;
}

exports.listPlans = async (req, res) => {
  try {
    const plansRes = await db.query('SELECT * FROM salary_plans ORDER BY id DESC');
    const rulesRes = await db.query('SELECT * FROM incentive_rules ORDER BY id ASC');
    const rulesByPlan = new Map();
    for (const r of rulesRes.rows) {
      if (!rulesByPlan.has(r.plan_id)) rulesByPlan.set(r.plan_id, []);
      rulesByPlan.get(r.plan_id).push(r);
    }
    const plans = plansRes.rows.map((p) => ({
      ...p,
      rules: rulesByPlan.get(p.id) || []
    }));
    res.json({ plans });
  } catch (error) {
    console.error('listPlans error:', error);
    res.status(500).json({ error: 'Server error fetching salary plans.' });
  }
};

exports.createPlan = async (req, res) => {
  const errMsg = validatePlanPayload(req.body);
  if (errMsg) return res.status(400).json({ error: errMsg });

  const {
    name,
    baseSalary,
    targetCallingMinutes = 0,
    targetConnectedCalls = 0,
    targetEfficiencyPct = 0,
    targetSales = 0,
    weightCallingMinutes = 25,
    weightConnectedCalls = 25,
    weightEfficiency = 25,
    weightSales = 25,
    belowTargetPolicy = 'pro_rata',
    minCallSeconds = 1,
    maxIncentive = null,
    incentivesEnabled = true,
    rules = []
  } = req.body;

  const isIncentivesEnabled = incentivesEnabled !== false && incentivesEnabled !== 'false';

  try {
    await db.query('BEGIN');
    const planRes = await db.query(
      `INSERT INTO salary_plans (
         name, base_salary, target_calling_minutes, target_connected_calls, target_efficiency_pct, target_sales,
         weight_calling_minutes, weight_connected_calls, weight_efficiency, weight_sales,
         below_target_policy, min_call_seconds, max_incentive, incentives_enabled, created_by
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,
      [
        String(name).trim(),
        Number(baseSalary),
        parseInt(targetCallingMinutes || 0, 10),
        parseInt(targetConnectedCalls || 0, 10),
        Number(targetEfficiencyPct || 0),
        parseInt(targetSales || 0, 10),
        parseInt(weightCallingMinutes, 10),
        parseInt(weightConnectedCalls, 10),
        parseInt(weightEfficiency, 10),
        parseInt(weightSales, 10),
        belowTargetPolicy,
        Math.max(1, parseInt(minCallSeconds || 1, 10)),
        maxIncentive === '' || maxIncentive === null || maxIncentive === undefined ? null : Number(maxIncentive),
        isIncentivesEnabled,
        req.user?.id || null
      ]
    );
    const plan = planRes.rows[0];

    const insertedRules = [];
    for (const r of rules) {
      const rRes = await db.query(
        `INSERT INTO incentive_rules (plan_id, rule_type, amount, min_value, max_value)
         VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [
          plan.id,
          r.ruleType || r.rule_type,
          Number(r.amount || 0),
          r.minValue !== undefined && r.minValue !== '' && r.minValue !== null ? Number(r.minValue) : (r.min_value ?? null),
          r.maxValue !== undefined && r.maxValue !== '' && r.maxValue !== null ? Number(r.maxValue) : (r.max_value ?? null)
        ]
      );
      insertedRules.push(rRes.rows[0]);
    }
    await db.query('COMMIT');

    await writeAuditLog({
      entityType: 'salary_plan',
      entityId: plan.id,
      action: 'create',
      req,
      details: { name: plan.name, baseSalary: plan.base_salary }
    });

    res.status(201).json({ success: true, plan: { ...plan, rules: insertedRules } });
  } catch (error) {
    try { await db.query('ROLLBACK'); } catch (_) {}
    console.error('createPlan error:', error);
    res.status(500).json({ error: 'Server error creating salary plan.' });
  }
};

exports.updatePlan = async (req, res) => {
  const planId = parseInt(req.params.id, 10);
  const errMsg = validatePlanPayload(req.body);
  if (errMsg) return res.status(400).json({ error: errMsg });

  const {
    name,
    baseSalary,
    targetCallingMinutes = 0,
    targetConnectedCalls = 0,
    targetEfficiencyPct = 0,
    targetSales = 0,
    weightCallingMinutes = 25,
    weightConnectedCalls = 25,
    weightEfficiency = 25,
    weightSales = 25,
    belowTargetPolicy = 'pro_rata',
    minCallSeconds = 1,
    maxIncentive = null,
    incentivesEnabled = true,
    rules = []
  } = req.body;

  const isIncentivesEnabled = incentivesEnabled !== false && incentivesEnabled !== 'false';

  try {
    await db.query('BEGIN');
    const updRes = await db.query(
      `UPDATE salary_plans SET
         name = $1, base_salary = $2, target_calling_minutes = $3, target_connected_calls = $4,
         target_efficiency_pct = $5, target_sales = $6,
         weight_calling_minutes = $7, weight_connected_calls = $8, weight_efficiency = $9, weight_sales = $10,
         below_target_policy = $11, min_call_seconds = $12, max_incentive = $13, incentives_enabled = $14, updated_at = CURRENT_TIMESTAMP
       WHERE id = $15 RETURNING *`,
      [
        String(name).trim(),
        Number(baseSalary),
        parseInt(targetCallingMinutes || 0, 10),
        parseInt(targetConnectedCalls || 0, 10),
        Number(targetEfficiencyPct || 0),
        parseInt(targetSales || 0, 10),
        parseInt(weightCallingMinutes, 10),
        parseInt(weightConnectedCalls, 10),
        parseInt(weightEfficiency, 10),
        parseInt(weightSales, 10),
        belowTargetPolicy,
        Math.max(1, parseInt(minCallSeconds || 1, 10)),
        maxIncentive === '' || maxIncentive === null || maxIncentive === undefined ? null : Number(maxIncentive),
        isIncentivesEnabled,
        planId
      ]
    );
    if (updRes.rows.length === 0) {
      await db.query('ROLLBACK');
      return res.status(404).json({ error: 'Salary plan not found.' });
    }

    await db.query('DELETE FROM incentive_rules WHERE plan_id = $1', [planId]);
    const insertedRules = [];
    for (const r of rules) {
      const rRes = await db.query(
        `INSERT INTO incentive_rules (plan_id, rule_type, amount, min_value, max_value)
         VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [
          planId,
          r.ruleType || r.rule_type,
          Number(r.amount || 0),
          r.minValue !== undefined && r.minValue !== '' && r.minValue !== null ? Number(r.minValue) : (r.min_value ?? null),
          r.maxValue !== undefined && r.maxValue !== '' && r.maxValue !== null ? Number(r.maxValue) : (r.max_value ?? null)
        ]
      );
      insertedRules.push(rRes.rows[0]);
    }
    await db.query('COMMIT');

    await writeAuditLog({
      entityType: 'salary_plan',
      entityId: planId,
      action: 'update',
      req,
      details: { name: updRes.rows[0].name }
    });

    // Recalculate the current month for assigned telecallers (skips frozen months).
    const currentMonth = getCompanyDateString(new Date(), 'Asia/Kolkata').slice(0, 7);
    const assignUsers = await db.query('SELECT DISTINCT telecaller_id FROM salary_plan_assignments WHERE plan_id = $1', [planId]);
    const recalculated = new Set();
    if (!isIncentivesEnabled) {
      const pendingCalculations = await db.query(
        `SELECT DISTINCT telecaller_id, month
         FROM salary_calculations
         WHERE plan_id = $1 AND status NOT IN ('approved', 'paid')`,
        [planId]
      );
      for (const calculation of pendingCalculations.rows) {
        await recalculateMonthForTelecaller(calculation.telecaller_id, calculation.month);
        recalculated.add(`${calculation.telecaller_id}:${calculation.month}`);
      }
    }
    for (const u of assignUsers.rows) {
      if (!recalculated.has(`${u.telecaller_id}:${currentMonth}`)) {
        await recalculateMonthForTelecaller(u.telecaller_id, currentMonth);
      }
    }

    res.json({ success: true, plan: { ...updRes.rows[0], rules: insertedRules } });
  } catch (error) {
    try { await db.query('ROLLBACK'); } catch (_) {}
    console.error('updatePlan error:', error);
    res.status(500).json({ error: 'Server error updating salary plan.' });
  }
};

exports.deletePlan = async (req, res) => {
  const planId = parseInt(req.params.id, 10);
  if (!Number.isInteger(planId) || planId <= 0) {
    return res.status(400).json({ error: 'Invalid salary plan ID.' });
  }

  try {
    const assignCheck = await db.query(
      'SELECT COUNT(*) AS cnt FROM salary_plan_assignments WHERE plan_id = $1',
      [planId]
    );
    const assignedCount = parseInt(assignCheck.rows[0]?.cnt || '0', 10);
    if (assignedCount > 0) {
      return res.status(400).json({
        error: 'Cannot delete salary plan because it is assigned to one or more telecallers.'
      });
    }

    const delRes = await db.query(
      'DELETE FROM salary_plans WHERE id = $1 RETURNING id, name',
      [planId]
    );
    if (delRes.rows.length === 0) {
      return res.status(404).json({ error: 'Salary plan not found.' });
    }

    await writeAuditLog({
      entityType: 'salary_plan',
      entityId: planId,
      action: 'delete',
      req,
      details: { name: delRes.rows[0].name }
    });

    res.json({ success: true });
  } catch (error) {
    console.error('deletePlan error:', error);
    res.status(500).json({ error: 'Server error deleting salary plan.' });
  }
};

exports.listAssignments = async (req, res) => {
  try {
    const resRows = await db.query(
      `SELECT a.*, u.name AS telecaller_name, u.email AS telecaller_email, p.name AS plan_name, p.base_salary
       FROM salary_plan_assignments a
       JOIN users u ON u.id = a.telecaller_id
       JOIN salary_plans p ON p.id = a.plan_id
       ORDER BY a.effective_from DESC, a.id DESC`
    );
    res.json({ assignments: resRows.rows });
  } catch (error) {
    console.error('listAssignments error:', error);
    res.status(500).json({ error: 'Server error fetching assignments.' });
  }
};

exports.assignPlan = async (req, res) => {
  const { telecallerIds = [], planId, effectiveFrom, effectiveTo = null, approvedLeaveDays = 0 } = req.body || {};
  if (!Array.isArray(telecallerIds) || telecallerIds.length === 0 || !planId || !effectiveFrom) {
    return res.status(400).json({ error: 'telecallerIds, planId, and effectiveFrom are required.' });
  }

  try {
    const created = [];
    const targetMonth = String(effectiveFrom).slice(0, 7);

    for (const tid of telecallerIds) {
      const ins = await db.query(
        `INSERT INTO salary_plan_assignments (telecaller_id, plan_id, effective_from, effective_to, approved_leave_days, assigned_by)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [parseInt(tid, 10), parseInt(planId, 10), effectiveFrom, effectiveTo || null, parseInt(approvedLeaveDays || 0, 10), req.user?.id || null]
      );
      created.push(ins.rows[0]);
      await recalculateMonthForTelecaller(parseInt(tid, 10), targetMonth);
      await writeAuditLog({
        entityType: 'assignment',
        entityId: ins.rows[0].id,
        telecallerId: parseInt(tid, 10),
        action: 'assign',
        req,
        details: { planId, effectiveFrom, effectiveTo }
      });
    }

    res.status(201).json({ success: true, assignments: created });
  } catch (error) {
    console.error('assignPlan error:', error);
    res.status(500).json({ error: 'Server error assigning salary plan.' });
  }
};

exports.getPayroll = async (req, res) => {
  try {
    const month = /^\d{4}-\d{2}$/.test(req.query.month || '')
      ? req.query.month
      : getCompanyDateString(new Date(), 'Asia/Kolkata').slice(0, 7);

    const usersRes = await db.query("SELECT id, name, email FROM users WHERE role = 'telecaller' ORDER BY name ASC");
    const payroll = [];

    for (const u of usersRes.rows) {
      const calc = await recalculateMonthForTelecaller(u.id, month);
      if (calc) {
        payroll.push({
          ...calc,
          telecaller_name: u.name,
          telecaller_email: u.email
        });
      }
    }

    res.json({ month, payroll });
  } catch (error) {
    console.error('getPayroll error:', error);
    res.status(500).json({ error: 'Server error loading payroll.' });
  }
};

exports.addAdjustment = async (req, res) => {
  const calcId = parseInt(req.params.id, 10);
  const { amount, reason } = req.body || {};

  if (amount === undefined || isNaN(Number(amount))) {
    return res.status(400).json({ error: 'Valid adjustment amount is required.' });
  }
  if (!reason || !String(reason).trim()) {
    return res.status(400).json({ error: 'Adjustment reason is required.' });
  }

  try {
    await db.query('BEGIN');
    const calcRes = await db.query('SELECT * FROM salary_calculations WHERE id = $1', [calcId]);
    if (calcRes.rows.length === 0) {
      await db.query('ROLLBACK');
      return res.status(404).json({ error: 'Salary calculation not found.' });
    }
    const calc = calcRes.rows[0];
    if (calc.status === 'paid') {
      await db.query('ROLLBACK');
      return res.status(400).json({ error: 'Cannot adjust a paid salary record.' });
    }

    await db.query(
      `INSERT INTO salary_adjustments (calculation_id, telecaller_id, month, amount, reason, created_by)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [calcId, calc.telecaller_id, calc.month, Number(amount), String(reason).trim(), req.user?.id || null]
    );

    const sumRes = await db.query('SELECT COALESCE(SUM(amount), 0) AS total_adj FROM salary_adjustments WHERE calculation_id = $1', [calcId]);
    const adjTotal = Number(sumRes.rows[0].total_adj || 0);
    const totalPayable = Math.round((Number(calc.base_payable) + Number(calc.incentive_amount) + adjTotal) * 100) / 100;

    const upd = await db.query(
      `UPDATE salary_calculations SET adjustment_amount = $1, total_payable = $2 WHERE id = $3 RETURNING *`,
      [adjTotal, totalPayable, calcId]
    );
    await db.query('COMMIT');

    await writeAuditLog({
      entityType: 'adjustment',
      entityId: calcId,
      telecallerId: calc.telecaller_id,
      action: 'adjust',
      req,
      details: { month: calc.month, amount: Number(amount), reason: String(reason).trim(), totalPayable }
    });

    res.json({ success: true, calculation: upd.rows[0] });
  } catch (error) {
    try { await db.query('ROLLBACK'); } catch (_) {}
    console.error('addAdjustment error:', error);
    res.status(500).json({ error: 'Server error adding adjustment.' });
  }
};

exports.approvePayroll = async (req, res) => {
  const calcId = parseInt(req.params.id, 10);
  try {
    const upd = await db.query(
      `UPDATE salary_calculations
       SET status = 'approved', approved_by = $1, approved_at = CURRENT_TIMESTAMP
       WHERE id = $2 AND status != 'paid' RETURNING *`,
      [req.user?.id || null, calcId]
    );
    if (upd.rows.length === 0) {
      return res.status(404).json({ error: 'Salary calculation not found or already paid.' });
    }

    await writeAuditLog({
      entityType: 'calculation',
      entityId: calcId,
      telecallerId: upd.rows[0].telecaller_id,
      action: 'approve',
      req,
      details: { month: upd.rows[0].month, totalPayable: upd.rows[0].total_payable }
    });

    res.json({ success: true, calculation: upd.rows[0] });
  } catch (error) {
    console.error('approvePayroll error:', error);
    res.status(500).json({ error: 'Server error approving payroll.' });
  }
};

exports.markPaid = async (req, res) => {
  const calcId = parseInt(req.params.id, 10);
  const { paymentReference } = req.body || {};
  if (!paymentReference || !String(paymentReference).trim()) {
    return res.status(400).json({ error: 'Payment reference is required.' });
  }

  try {
    const upd = await db.query(
      `UPDATE salary_calculations
       SET status = 'paid', paid_by = $1, paid_at = CURRENT_TIMESTAMP, payment_reference = $2
       WHERE id = $3 RETURNING *`,
      [req.user?.id || null, String(paymentReference).trim(), calcId]
    );
    if (upd.rows.length === 0) {
      return res.status(404).json({ error: 'Salary calculation not found.' });
    }

    await writeAuditLog({
      entityType: 'calculation',
      entityId: calcId,
      telecallerId: upd.rows[0].telecaller_id,
      action: 'mark_paid',
      req,
      details: { month: upd.rows[0].month, paymentReference: String(paymentReference).trim() }
    });

    res.json({ success: true, calculation: upd.rows[0] });
  } catch (error) {
    console.error('markPaid error:', error);
    res.status(500).json({ error: 'Server error marking payroll paid.' });
  }
};

exports.deletePayroll = async (req, res) => {
  const calcId = parseInt(req.params.id, 10);
  if (!Number.isInteger(calcId) || calcId <= 0) {
    return res.status(400).json({ error: 'Invalid payroll record ID.' });
  }

  try {
    const existingRes = await db.query(
      'SELECT id, telecaller_id, month, status, total_payable FROM salary_calculations WHERE id = $1',
      [calcId]
    );
    if (existingRes.rows.length === 0) {
      return res.status(404).json({ error: 'Payroll record not found.' });
    }
    const calc = existingRes.rows[0];
    if (calc.status === 'paid') {
      return res.status(400).json({ error: 'Cannot delete a paid payroll record.' });
    }

    await db.query('DELETE FROM salary_calculations WHERE id = $1', [calcId]);

    await writeAuditLog({
      entityType: 'calculation',
      entityId: calcId,
      telecallerId: calc.telecaller_id,
      action: 'delete',
      req,
      details: { month: calc.month, status: calc.status, totalPayable: calc.total_payable }
    });

    res.json({ success: true });
  } catch (error) {
    console.error('deletePayroll error:', error);
    res.status(500).json({ error: 'Server error deleting payroll record.' });
  }
};

exports.exportPayrollCsv = async (req, res) => {
  try {
    const month = /^\d{4}-\d{2}$/.test(req.query.month || '')
      ? req.query.month
      : getCompanyDateString(new Date(), 'Asia/Kolkata').slice(0, 7);

    const rowsRes = await db.query(
      `SELECT sc.*, u.name AS telecaller_name, u.email AS telecaller_email
       FROM salary_calculations sc
       JOIN users u ON u.id = sc.telecaller_id
       WHERE sc.month = $1
       ORDER BY u.name ASC`,
      [month]
    );

    const header = [
      'Telecaller',
      'Mobile/Email',
      'Month',
      'Plan',
      'Calling Min',
      'Connected Calls',
      'Efficiency %',
      'Approved Sales',
      'Achievement %',
      'Base Payable',
      'Incentive',
      'Adjustment',
      'Total Payable',
      'Status',
      'Payment Reference'
    ].join(',');

    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [header];
    for (const r of rowsRes.rows) {
      lines.push([
        esc(r.telecaller_name),
        esc(r.telecaller_email),
        esc(r.month),
        esc(r.plan_snapshot?.name || ''),
        r.actual_calling_minutes,
        r.actual_connected_calls,
        r.actual_efficiency_pct,
        r.actual_sales,
        r.achievement_pct,
        r.base_payable,
        r.incentive_amount,
        r.adjustment_amount,
        r.total_payable,
        esc(r.status),
        esc(r.payment_reference || '')
      ].join(','));
    }

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="salary-payroll-${month}.csv"`);
    res.send(lines.join('\n'));
  } catch (error) {
    console.error('exportPayrollCsv error:', error);
    res.status(500).json({ error: 'Server error exporting payroll CSV.' });
  }
};

exports.listSalesForAdmin = async (req, res) => {
  try {
    const { status } = req.query;
    const params = [];
    let where = '';
    if (status && ['pending', 'approved', 'rejected'].includes(status)) {
      where = 'WHERE s.status = $1';
      params.push(status);
    }
    const rowsRes = await db.query(
      `SELECT s.*, u.name AS telecaller_name, c.name AS contact_name, c.phone_number
       FROM sales s
       JOIN users u ON u.id = s.telecaller_id
       LEFT JOIN contacts c ON c.id = s.contact_id
       ${where}
       ORDER BY s.sold_at DESC LIMIT 200`,
      params
    );
    res.json({ sales: rowsRes.rows });
  } catch (error) {
    console.error('listSalesForAdmin error:', error);
    res.status(500).json({ error: 'Server error fetching sales.' });
  }
};

exports.reviewSale = async (req, res) => {
  const saleId = parseInt(req.params.id, 10);
  const { status, rejectionReason = '' } = req.body || {};
  if (!['approved', 'rejected'].includes(status)) {
    return res.status(400).json({ error: 'status must be approved or rejected.' });
  }

  try {
    const upd = await db.query(
      `UPDATE sales
       SET status = $1, reviewed_by = $2, reviewed_at = CURRENT_TIMESTAMP, rejection_reason = $3
       WHERE id = $4 RETURNING *`,
      [status, req.user?.id || null, status === 'rejected' ? String(rejectionReason) : null, saleId]
    );
    if (upd.rows.length === 0) {
      return res.status(404).json({ error: 'Sale not found.' });
    }
    const sale = upd.rows[0];
    const monthStr = getCompanyDateString(sale.sold_at || new Date(), 'Asia/Kolkata').slice(0, 7);
    await recalculateMonthForTelecaller(sale.telecaller_id, monthStr);

    await writeAuditLog({
      entityType: 'sale_approval',
      entityId: saleId,
      telecallerId: sale.telecaller_id,
      action: status,
      req,
      details: { amount: sale.amount, rejectionReason }
    });

    res.json({ success: true, sale });
  } catch (error) {
    console.error('reviewSale error:', error);
    res.status(500).json({ error: 'Server error reviewing sale.' });
  }
};

exports.getAuditLogs = async (req, res) => {
  try {
    const logsRes = await db.query('SELECT * FROM salary_audit_logs ORDER BY created_at DESC LIMIT 100');
    res.json({ logs: logsRes.rows });
  } catch (error) {
    console.error('getAuditLogs error:', error);
    res.status(500).json({ error: 'Server error fetching audit logs.' });
  }
};

// Telecaller read-only endpoint: My Salary & Targets
exports.getMySalaryAndTargets = async (req, res) => {
  try {
    const telecallerId = req.user.id;
    const month = /^\d{4}-\d{2}$/.test(req.query.month || '')
      ? req.query.month
      : getCompanyDateString(new Date(), 'Asia/Kolkata').slice(0, 7);

    const current = await recalculateMonthForTelecaller(telecallerId, month);
    const historyRes = await db.query(
      `SELECT id, month, base_payable, incentive_amount, adjustment_amount, total_payable, status, payment_reference, calculated_at
       FROM salary_calculations
       WHERE telecaller_id = $1
       ORDER BY month DESC LIMIT 12`,
      [telecallerId]
    );

    if (!current) {
      return res.json({
        assigned: false,
        month,
        current: null,
        history: historyRes.rows
      });
    }

    const adjRes = await db.query(
      `SELECT amount, reason, created_at FROM salary_adjustments WHERE calculation_id = $1 ORDER BY created_at DESC`,
      [current.id]
    );

    res.json({
      assigned: true,
      month,
      current: {
        ...current,
        isEstimated: current.status === 'estimated' || current.status === 'under_review',
        adjustments: adjRes.rows
      },
      history: historyRes.rows
    });
  } catch (error) {
    console.error('getMySalaryAndTargets error:', error);
    res.status(500).json({ error: 'Server error fetching salary details.' });
  }
};
