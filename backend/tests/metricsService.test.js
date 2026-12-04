const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizePhoneNumber,
  mergeIntervals,
  computeMetricsSummary,
  getCompanyDateString
} = require('../services/metricsService');

test('normalizePhoneNumber handles +91, 0 prefix, spaces, dashes', () => {
  assert.equal(normalizePhoneNumber('+91 98765 43210'), '9876543210');
  assert.equal(normalizePhoneNumber('09876543210'), '9876543210');
  assert.equal(normalizePhoneNumber('91-98765-43210'), '9876543210');
  assert.equal(normalizePhoneNumber('0091 9876543210'), '9876543210');
  assert.equal(normalizePhoneNumber('9876543210'), '9876543210');
  assert.equal(normalizePhoneNumber(''), '');
});

test('mergeIntervals never double-counts overlapping app and call intervals', () => {
  const t0 = 1700000000000;
  // Interval A: 0..60s, Interval B: 30..90s (overlaps 30..60s), Interval C: 120..150s
  const { merged, totalSeconds } = mergeIntervals([
    { startMs: t0, endMs: t0 + 60000 },
    { startMs: t0 + 30000, endMs: t0 + 90000 },
    { startMs: t0 + 120000, endMs: t0 + 150000 }
  ]);
  assert.equal(merged.length, 2);
  assert.equal(totalSeconds, 120); // 90s + 30s = 120s (not 60+60+30=150s)
});

test('mergeIntervals ignores invalid/zero-length intervals', () => {
  const t0 = 1700000000000;
  const { totalSeconds } = mergeIntervals([
    { startMs: t0, endMs: t0 },
    { startMs: t0 + 10000, endMs: t0 }
  ]);
  assert.equal(totalSeconds, 0);
});

test('computeMetricsSummary handles zero denominators safely', () => {
  const m = computeMetricsSummary({
    workingSeconds: 0,
    callingSeconds: 0,
    totalCalls: 0,
    connectedCalls: 0,
    notConnectedCalls: 0,
    missedCalls: 0,
    mySales: 0,
    teamSales: 0
  });
  assert.equal(m.avgCallDurationSeconds, 0);
  assert.equal(m.callingEfficiencyPct, 0);
  assert.equal(m.talkTimeUtilisationPct, 0);
  assert.equal(m.salesSharePct, 0);
  assert.equal(m.conversionPct, 0);
  assert.equal(m.salesDisplay, '0 / 0');
});

test('computeMetricsSummary calculates percentages accurately', () => {
  const m = computeMetricsSummary({
    workingSeconds: 3600,
    callingSeconds: 1800,
    totalCalls: 20,
    connectedCalls: 10,
    notConnectedCalls: 8,
    missedCalls: 2,
    mySales: 3,
    teamSales: 12
  });
  assert.equal(m.avgCallDurationSeconds, 180);
  assert.equal(m.callingEfficiencyPct, 50);
  assert.equal(m.talkTimeUtilisationPct, 50);
  assert.equal(m.salesSharePct, 25);
  assert.equal(m.conversionPct, 30);
  assert.equal(m.salesDisplay, '3 / 12');
});

test('getCompanyDateString converts UTC to Asia/Kolkata', () => {
  // 2026-05-01T19:00:00Z is 2026-05-02 00:30 IST
  const d = getCompanyDateString('2026-05-01T19:00:00.000Z', 'Asia/Kolkata');
  assert.equal(d, '2026-05-02');
});
