import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cleanUsage } from '../src/clean.js';
import { addDays, daysBetween, stats, assess, buildSummary, dailySeries } from '../src/analytics.js';

const days = (n, from = '2026-10-01') => Array.from({ length: n }, (_, i) => addDays(from, i));
const make = (service, date, over = {}) => ({
  date,
  service,
  region: 'r1',
  requests: 1000,
  errors: 5,
  p95_ms: 100,
  cost_usd: 10,
  ...over,
});

test('date helpers', () => {
  assert.equal(addDays('2026-10-31', 1), '2026-11-01');
  assert.equal(daysBetween('2026-10-01', '2026-10-30'), 30);
});

test('stats ignores blanked costs instead of counting them as zero', () => {
  const s = stats([make('a', '2026-10-01', { cost_usd: 10 }), make('a', '2026-10-02', { cost_usd: null })]);
  assert.equal(s.avgDailyCost, 10);
  assert.equal(s.errorRate, 0.005);
  assert.equal(s.p95Median, 100);
});

test('stats does not combine p95 across services', () => {
  const s = stats([make('a', '2026-10-01'), make('b', '2026-10-01')]);
  assert.equal(s.p95Median, null);
  assert.equal(s.avgDailyCost, 20);
});

test('daily series leaves a day with a blanked cost blank', () => {
  const d = dailySeries([make('a', '2026-10-01'), make('b', '2026-10-01', { cost_usd: null })]);
  assert.equal(d[0].cost, null);
  assert.equal(d[0].requests, 2000);
});

test('daily series blanks total spend on a day a service has no row', () => {
  const d = dailySeries([make('a', '2026-10-01'), make('b', '2026-10-01'), make('a', '2026-10-02')]);
  assert.equal(d[0].cost, 20);
  assert.equal(d[1].cost, null);
  assert.deepEqual(d[1].missing, ['b']);
});

test('assess flags a real rise and ignores noise', () => {
  const base = { errorRate: 0.005, p95Median: 100, avgDailyCost: 10 };
  assert.equal(assess({ ...base }, base).status, 'ok');
  assert.equal(assess({ ...base, errorRate: 0.0055 }, base).status, 'ok');
  const bad = assess({ ...base, errorRate: 0.02 }, base);
  assert.equal(bad.status, 'act');
  assert.match(bad.reasons[0], /Error rate 0\.50% → 2\.00%/);
  assert.equal(assess({ ...base, p95Median: 200 }, base).status, 'act');
  assert.equal(assess({ ...base, avgDailyCost: 13 }, base).status, 'watch');
  assert.equal(assess(base, null).status, 'ok');
});

test('summary compares the last 7 days with the 7 before', () => {
  const rows = days(14).flatMap((d, i) => [
    make('steady', d),
    make('failing', d, { errors: i >= 7 ? 50 : 5 }),
  ]);
  const s = buildSummary(rows);
  assert.deepEqual(s.window.current, { from: '2026-10-08', to: '2026-10-14' });
  assert.deepEqual(s.window.previous, { from: '2026-10-01', to: '2026-10-07' });
  assert.deepEqual(s.attention.map((a) => a.service), ['failing']);
  assert.equal(s.services[0].service, 'failing');
});

test('summary shrinks the window for a short date range', () => {
  const rows = days(14).map((d) => make('a', d));
  const s = buildSummary(rows, { from: '2026-10-05', to: '2026-10-10' });
  assert.equal(s.window.days, 3);
  assert.equal(s.window.weekdayAligned, false);
  assert.equal(s.range.days, 6);
});

test('summary for a single service filters totals and the daily series', () => {
  const rows = days(14).flatMap((d) => [make('a', d), make('b', d, { requests: 5000 })]);
  const s = buildSummary(rows, { service: 'b' });
  assert.equal(s.totals.current.requests, 7 * 5000);
  assert.equal(s.daily[0].requests, 5000);
  assert.equal(s.services.length, 2); // the table still lists every service
});

test('summary of an empty range is empty, not an error', () => {
  const s = buildSummary([make('a', '2026-10-01')], { from: '2027-01-01' });
  assert.equal(s.range.days, 0);
  assert.deepEqual(s.attention, []);
});

test('on the real data, search is the service that needs action', () => {
  const raw = JSON.parse(readFileSync(new URL('../data/service-usage.json', import.meta.url), 'utf8'));
  const { rows } = cleanUsage(raw);
  const s = buildSummary(rows);
  const act = s.attention.filter((a) => a.status === 'act').map((a) => a.service);
  assert.deepEqual(act, ['search']);
  assert.equal(s.window.current.to, '2026-10-30');
});
