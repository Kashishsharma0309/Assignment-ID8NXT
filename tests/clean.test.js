import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cleanUsage, normaliseServiceName, isValidDate } from '../src/clean.js';

const row = (over = {}) => ({
  date: '2026-10-01',
  service: 'auth-api',
  region: 'ap-south-1',
  requests: 1000,
  errors: 10,
  p95_ms: 100,
  cost_usd: 5,
  ...over,
});

const types = (issues) => issues.map((i) => i.type);

test('normalises service names', () => {
  assert.equal(normaliseServiceName(' Payments-API '), 'payments-api');
  assert.equal(normaliseServiceName('web gateway'), 'web-gateway');
  assert.equal(normaliseServiceName('media_resize'), 'media-resize');
});

test('validates calendar dates', () => {
  assert.ok(isValidDate('2026-10-31'));
  assert.ok(!isValidDate('2026-02-30'));
  assert.ok(!isValidDate('10/01/2026'));
  assert.ok(!isValidDate(null));
});

test('rejects input that is not an array', () => {
  assert.throws(() => cleanUsage({ rows: [] }), TypeError);
});

test('keeps clean rows untouched', () => {
  const { rows, issues } = cleanUsage([row()]);
  assert.deepEqual(rows, [row()]);
  assert.deepEqual(issues, []);
});

test('blanks a negative cost instead of subtracting it', () => {
  const { rows, issues } = cleanUsage([row({ cost_usd: -130.28 })]);
  assert.equal(rows[0].cost_usd, null);
  assert.equal(rows[0].requests, 1000);
  assert.deepEqual(types(issues), ['negative_cost']);
});

test('blanks a missing p95 instead of treating it as zero', () => {
  const { rows, issues } = cleanUsage([row({ p95_ms: null })]);
  assert.equal(rows[0].p95_ms, null);
  assert.deepEqual(types(issues), ['missing_p95']);
});

test('drops rows it cannot use', () => {
  const { rows, issues } = cleanUsage([
    row({ date: 'yesterday' }),
    row({ service: '' }),
    row({ requests: -1 }),
    row({ errors: 1.5 }),
    row({ errors: 2000 }),
    'not a row',
  ]);
  assert.equal(rows.length, 0);
  assert.deepEqual(types(issues), [
    'bad_date',
    'missing_service',
    'bad_counts',
    'bad_counts',
    'errors_exceed_requests',
    'not_an_object',
  ]);
});

test('counts an exact duplicate once', () => {
  const { rows, issues } = cleanUsage([row(), row()]);
  assert.equal(rows.length, 1);
  assert.deepEqual(types(issues), ['duplicate']);
});

test('on a conflict keeps the canonically named row and flags the likely owner', () => {
  const data = [
    row({ date: '2026-10-01', service: 'payments-api', requests: 90000 }),
    row({ date: '2026-10-01', service: 'web-gateway', requests: 600000 }),
    row({ date: '2026-10-02', service: 'payments-api', requests: 91000 }),
    row({ date: '2026-10-02', service: 'Payments-API', requests: 590000 }),
  ];
  const { rows, issues } = cleanUsage(data);
  const kept = rows.find((r) => r.date === '2026-10-02' && r.service === 'payments-api');
  assert.equal(kept.requests, 91000);
  const conflict = issues.find((i) => i.type === 'conflict');
  assert.equal(conflict.likelyService, 'web-gateway');
  assert.ok(issues.some((i) => i.type === 'gap' && i.service === 'web-gateway' && i.date === '2026-10-02'));
});

test('sorts rows that arrive out of order', () => {
  const { rows, issues } = cleanUsage([row({ date: '2026-10-02' }), row({ date: '2026-10-01' })]);
  assert.deepEqual(rows.map((r) => r.date), ['2026-10-01', '2026-10-02']);
  assert.ok(types(issues).includes('out_of_order'));
});

test('finds the known problems in the real dataset', () => {
  const raw = JSON.parse(readFileSync(new URL('../data/service-usage.json', import.meta.url), 'utf8'));
  const { rows, issues, services, dates } = cleanUsage(raw);

  assert.equal(services.length, 8);
  assert.equal(dates.length, 30);
  assert.equal(rows.length, 8 * 30 - 1); // web-gateway 2026-10-19 is missing
  assert.ok(!services.includes('Payments-API'));

  const find = (type) => issues.filter((i) => i.type === type);
  assert.deepEqual(find('negative_cost').map((i) => `${i.date} ${i.service}`), ['2026-10-09 search']);
  assert.deepEqual(find('missing_p95').map((i) => `${i.date} ${i.service}`), ['2026-10-05 media-resize', '2026-10-15 auth-api']);
  assert.deepEqual(find('duplicate').map((i) => `${i.date} ${i.service}`), ['2026-10-12 payments-api']);
  assert.deepEqual(find('conflict').map((i) => i.likelyService), ['web-gateway']);
  assert.equal(find('out_of_order').length, 1);
});
