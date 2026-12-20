import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { createHandler, loadDataset } from '../src/app.js';

let server;
let base;

before(async () => {
  const dataset = await loadDataset(fileURLToPath(new URL('../data/service-usage.json', import.meta.url)));
  server = createServer(createHandler(dataset));
  await new Promise((r) => server.listen(0, r));
  base = `http://localhost:${server.address().port}`;
});

after(() => server.close());

const get = async (path) => {
  const res = await fetch(base + path);
  return { status: res.status, body: res.headers.get('content-type').includes('json') ? await res.json() : await res.text() };
};

test('meta lists the eight clean service names and the date range', async () => {
  const { status, body } = await get('/api/meta');
  assert.equal(status, 200);
  assert.equal(body.services.length, 8);
  assert.equal(body.firstDate, '2026-10-01');
  assert.equal(body.lastDate, '2026-10-30');
});

test('usage filters by service and date, case-insensitively', async () => {
  const { body } = await get('/api/usage?service=Search&from=2026-10-20&to=2026-10-22');
  assert.equal(body.rows.length, 3);
  assert.ok(body.rows.every((r) => r.service === 'search'));
});

test('summary returns KPIs and the attention list', async () => {
  const { status, body } = await get('/api/summary');
  assert.equal(status, 200);
  assert.ok(body.totals.current.errorRate > 0);
  assert.equal(body.attention[0].service, 'search');
});

test('quality reports what was changed in the data', async () => {
  const { body } = await get('/api/quality');
  assert.ok(body.counts.dropped >= 2);
  assert.ok(body.issues.some((i) => i.type === 'negative_cost'));
});

test('bad filters are a 400 with a reason', async () => {
  for (const q of ['service=nope', 'from=yesterday', 'from=2026-10-10&to=2026-10-01']) {
    const { status, body } = await get(`/api/summary?${q}`);
    assert.equal(status, 400, q);
    assert.ok(body.error);
  }
});

test('unknown API routes are 404 and the page is served at /', async () => {
  assert.equal((await get('/api/nope')).status, 404);
  assert.equal((await get('/../package.json')).status, 404);
  const page = await get('/');
  assert.equal(page.status, 200);
  assert.match(page.body, /<html/i);
});
