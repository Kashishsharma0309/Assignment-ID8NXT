// Turns clean rows into the few numbers the morning page needs.
//
// The main comparison is the latest window (7 days by default) against the
// window just before it. Seven days keeps weekdays aligned: traffic roughly
// halves at weekends, so comparing, say, Mon–Wed with Sat–Mon would invent
// trends that are only the calendar.

export const THRESHOLDS = Object.freeze({
  errorRateRatio: 1.5, // error rate up by half...
  errorRateAbs: 0.002, // ...and by at least 0.2 percentage points
  p95Ratio: 1.25, // p95 up by a quarter...
  p95Abs: 20, // ...and by at least 20 ms
  costRatio: 1.2, // average daily spend up by a fifth
  watchErrorRatio: 1.2,
  watchP95Ratio: 1.15, // reports' p95 swings ~10% day to day on its own
});

const DAY_MS = 86_400_000;

export function addDays(date, n) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

export function daysBetween(from, to) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS) + 1;
}

function median(values) {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

const mean = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);

export function filterRows(rows, { service, from, to } = {}) {
  return rows.filter(
    (r) => (!service || r.service === service) && (!from || r.date >= from) && (!to || r.date <= to),
  );
}

/**
 * Totals for a set of rows. Spend is the sum over services of each service's
 * average known daily cost, so a blanked cost lowers the sample, not the total.
 */
export function stats(rows) {
  const requests = rows.reduce((a, r) => a + r.requests, 0);
  const errors = rows.reduce((a, r) => a + r.errors, 0);
  const services = [...new Set(rows.map((r) => r.service))];

  let avgDailyCost = null;
  for (const s of services) {
    const m = mean(rows.filter((r) => r.service === s && r.cost_usd != null).map((r) => r.cost_usd));
    if (m != null) avgDailyCost = (avgDailyCost ?? 0) + m;
  }

  const days = new Set(rows.map((r) => r.date)).size;
  return {
    days,
    requests,
    errors,
    errorRate: requests ? errors / requests : null,
    avgDailyRequests: days ? requests / days : null,
    // p95 values of different services cannot be combined meaningfully.
    p95Median: services.length === 1 ? median(rows.filter((r) => r.p95_ms != null).map((r) => r.p95_ms)) : null,
    avgDailyCost,
  };
}

export function dailySeries(rows) {
  const byDate = new Map();
  for (const r of rows) {
    const d = byDate.get(r.date) ?? { date: r.date, requests: 0, errors: 0, cost: 0, costKnown: true, p95: [] };
    d.requests += r.requests;
    d.errors += r.errors;
    if (r.cost_usd == null) d.costKnown = false;
    else d.cost += r.cost_usd;
    if (r.p95_ms != null) d.p95.push(r.p95_ms);
    byDate.set(r.date, d);
  }
  const all = [...new Set(rows.map((r) => r.service))];
  const single = all.length === 1;
  const seen = new Map();
  for (const r of rows) seen.set(r.date, (seen.get(r.date) ?? new Set()).add(r.service));
  return [...byDate.values()]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((d) => {
      // A day missing a service would show a fake dip in total spend.
      const missing = all.filter((s) => !seen.get(d.date).has(s));
      return {
        date: d.date,
        requests: d.requests,
        errors: d.errors,
        errorRate: d.requests ? d.errors / d.requests : null,
        cost: d.costKnown && missing.length === 0 ? d.cost : null,
        p95: single && d.p95.length ? d.p95[0] : null,
        missing,
      };
    });
}

const ratio = (cur, prev) => (cur != null && prev != null && prev > 0 ? cur / prev : null);

const pct = (v) => `${(v * 100).toFixed(2)}%`;
const ms = (v) => `${Math.round(v).toLocaleString('en-US')} ms`;
const usd = (v) => `$${v.toFixed(2)}`;

/** Decides whether one service needs attention, and says why in words. */
export function assess(current, previous, t = THRESHOLDS) {
  const change = {
    errorRate: ratio(current.errorRate, previous?.errorRate),
    p95: ratio(current.p95Median, previous?.p95Median),
    cost: ratio(current.avgDailyCost, previous?.avgDailyCost),
  };
  const reasons = [];
  let level = 0; // 0 ok, 1 watch, 2 act

  if (previous) {
    const errUp = current.errorRate - previous.errorRate;
    if (change.errorRate >= t.errorRateRatio && errUp >= t.errorRateAbs) {
      level = 2;
      reasons.push(`Error rate ${pct(previous.errorRate)} → ${pct(current.errorRate)}`);
    } else if (change.errorRate >= t.watchErrorRatio && errUp > 0) {
      level = Math.max(level, 1);
      reasons.push(`Error rate creeping up: ${pct(previous.errorRate)} → ${pct(current.errorRate)}`);
    }

    if (change.p95 != null) {
      const p95Up = current.p95Median - previous.p95Median;
      if (change.p95 >= t.p95Ratio && p95Up >= t.p95Abs) {
        level = 2;
        reasons.push(`p95 latency ${ms(previous.p95Median)} → ${ms(current.p95Median)}`);
      } else if (change.p95 >= t.watchP95Ratio && p95Up >= t.p95Abs / 2) {
        level = Math.max(level, 1);
        reasons.push(`p95 latency creeping up: ${ms(previous.p95Median)} → ${ms(current.p95Median)}`);
      }
    }

    if (change.cost != null && change.cost >= t.costRatio) {
      level = Math.max(level, 1);
      reasons.push(`Daily spend ${usd(previous.avgDailyCost)} → ${usd(current.avgDailyCost)}`);
    }
  }

  return { status: ['ok', 'watch', 'act'][level], change, reasons };
}

/**
 * Everything the page shows for one filter selection.
 * @param {object[]} allRows clean rows
 * @param {{ service?: string, from?: string, to?: string, windowDays?: number }} opts
 */
export function buildSummary(allRows, { service, from, to, windowDays = 7 } = {}) {
  const inRange = filterRows(allRows, { from, to });
  const dates = [...new Set(inRange.map((r) => r.date))].sort();
  if (dates.length === 0) {
    return { range: { from: from ?? null, to: to ?? null, days: 0 }, window: null, totals: null, services: [], attention: [], daily: [] };
  }

  const start = from ?? dates[0];
  const end = to ?? dates[dates.length - 1];
  const rangeDays = daysBetween(start, end);

  // Shrink the window if the range is too short for two full windows.
  const w = Math.max(1, Math.min(windowDays, Math.floor(rangeDays / 2)));
  const curFrom = addDays(end, -(w - 1));
  const prevTo = addDays(curFrom, -1);
  const prevFrom = addDays(prevTo, -(w - 1));
  const hasPrevious = prevFrom >= start;

  const window = {
    days: w,
    current: { from: curFrom, to: end },
    previous: hasPrevious ? { from: prevFrom, to: prevTo } : null,
    weekdayAligned: w % 7 === 0,
  };

  const scoped = service ? inRange.filter((r) => r.service === service) : inRange;
  const curRows = filterRows(scoped, { from: curFrom, to: end });
  const prevRows = hasPrevious ? filterRows(scoped, { from: prevFrom, to: prevTo }) : [];

  const totals = {
    current: stats(curRows),
    previous: hasPrevious ? stats(prevRows) : null,
  };

  const serviceNames = [...new Set(inRange.map((r) => r.service))].sort();
  const order = { act: 0, watch: 1, ok: 2 };
  const services = serviceNames
    .map((name) => {
      const own = inRange.filter((r) => r.service === name);
      const current = stats(filterRows(own, { from: curFrom, to: end }));
      const previous = hasPrevious ? stats(filterRows(own, { from: prevFrom, to: prevTo })) : null;
      return {
        service: name,
        region: own.find((r) => r.region)?.region ?? null,
        current,
        previous,
        ...assess(current, previous),
        daily: dailySeries(own),
      };
    })
    .sort((a, b) => order[a.status] - order[b.status] || a.service.localeCompare(b.service));

  const attention = services
    .filter((s) => s.status !== 'ok')
    .map(({ service: name, status, reasons, change }) => ({ service: name, status, reasons, change }));

  return {
    range: { from: start, to: end, days: rangeDays },
    window,
    totals,
    services,
    attention,
    daily: dailySeries(scoped),
  };
}
