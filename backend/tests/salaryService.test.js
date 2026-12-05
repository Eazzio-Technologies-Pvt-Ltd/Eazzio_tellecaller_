const test = require('node:test');
const assert = require('node:assert/strict');
const {
  calculateSalaryFromInputs,
  validateEfficiencySlabs
} = require('../services/salaryService');

const basePlan = {
  name: 'Standard Plan',
  base_salary: 15000,
  target_calling_minutes: 600,
  target_connected_calls: 200,
  target_efficiency_pct: 60,
  target_sales: 20,
  weight_calling_minutes: 25,
  weight_connected_calls: 25,
  weight_efficiency: 20,
  weight_sales: 30,
  below_target_policy: 'pro_rata',
  min_call_seconds: 10,
  max_incentive: null
};

const baseRules = [
  { rule_type: 'per_extra_sale', amount: 200 },
  { rule_type: 'efficiency_slab', amount: 1500, min_value: 70, max_value: null }
];

test('Test Case 1: 25 sales, 75% efficiency -> base 15000 + incentive 2500 = 17500', () => {
  const res = calculateSalaryFromInputs({
    plan: basePlan,
    rules: baseRules,
    actualWorkingMinutes: 1200,
    actualCallingMinutes: 700,
    actualTotalCalls: 400,
    actualConnectedCalls: 300, // 300/400 = 75%
    actualApprovedSales: 25
  });
  assert.equal(res.targetMet, true);
  assert.equal(res.basePayable, 15000);
  assert.equal(res.incentiveAmount, 2500);
  assert.equal(res.totalPayable, 17500);
});

test('Test Case 2: Exactly 20 sales, 75% efficiency -> base 15000 + incentive 1500 = 16500', () => {
  const res = calculateSalaryFromInputs({
    plan: basePlan,
    rules: baseRules,
    actualWorkingMinutes: 1200,
    actualCallingMinutes: 600,
    actualTotalCalls: 400,
    actualConnectedCalls: 300, // 75%
    actualApprovedSales: 20
  });
  assert.equal(res.targetMet, true);
  assert.equal(res.basePayable, 15000);
  assert.equal(res.incentiveAmount, 1500);
  assert.equal(res.totalPayable, 16500);
});

test('Test Case 3: Sales weight 30, 10 sales, all other targets met, pro_rata -> 85% ach, base 12750, incentive 0', () => {
  const res = calculateSalaryFromInputs({
    plan: basePlan,
    rules: baseRules,
    actualWorkingMinutes: 1200,
    actualCallingMinutes: 600,
    actualTotalCalls: 250,
    actualConnectedCalls: 200, // 80% >= 60%
    actualApprovedSales: 10 // 10/20 = 0.5 * 30 = 15%; other 70% met -> 85%
  });
  assert.equal(res.targetMet, false);
  assert.equal(res.achievementPct, 85);
  assert.equal(res.basePayable, 12750);
  assert.equal(res.incentiveAmount, 0);
  assert.equal(res.totalPayable, 12750);
});

test('Zero calls edge case produces 0 efficiency and no NaN', () => {
  const res = calculateSalaryFromInputs({
    plan: basePlan,
    rules: baseRules,
    actualWorkingMinutes: 0,
    actualCallingMinutes: 0,
    actualTotalCalls: 0,
    actualConnectedCalls: 0,
    actualApprovedSales: 0
  });
  assert.equal(res.actuals.efficiencyPct, 0);
  assert.equal(res.achievementPct, 0);
  assert.equal(res.basePayable, 0);
  assert.equal(res.totalPayable, 0);
});

test('Overlapping efficiency slabs are rejected', () => {
  const err = validateEfficiencySlabs([
    { rule_type: 'efficiency_slab', amount: 500, min_value: 60, max_value: 80 },
    { rule_type: 'efficiency_slab', amount: 1500, min_value: 75, max_value: null }
  ]);
  assert.ok(err !== null);
});

test('Max incentive cap is enforced', () => {
  const res = calculateSalaryFromInputs({
    plan: { ...basePlan, max_incentive: 2000 },
    rules: baseRules,
    actualWorkingMinutes: 1200,
    actualCallingMinutes: 700,
    actualTotalCalls: 400,
    actualConnectedCalls: 300,
    actualApprovedSales: 25 // raw incentive 2500 -> capped to 2000
  });
  assert.equal(res.incentiveAmount, 2000);
  assert.equal(res.totalPayable, 17000);
});

test('Disabled incentives are excluded while base salary remains payable', () => {
  const res = calculateSalaryFromInputs({
    plan: { ...basePlan, incentives_enabled: false },
    rules: baseRules,
    actualWorkingMinutes: 1200,
    actualCallingMinutes: 700,
    actualTotalCalls: 400,
    actualConnectedCalls: 300,
    actualApprovedSales: 25
  });
  assert.equal(res.targetMet, true);
  assert.equal(res.basePayable, 15000);
  assert.equal(res.incentiveAmount, 0);
  assert.equal(res.totalPayable, 15000);
  assert.equal(res.breakdown.incentivesEnabled, false);
});
