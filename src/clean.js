// Turns the raw usage export into rows the dashboard can trust, and records
// every change it makes so the page can say what it did to the data.
//
// Rules, in order:
//  1. A row with no usable date, service, requests or errors is dropped:
//     there is nothing to plot for it.
//  2. Service names are normalised (trim, lower case, spaces/underscores to
//     hyphens), so "Payments-API" and "payments-api" are the same key.
//  3. A negative cost or a missing / non-positive p95 is blanked (null) but
//     the row is kept: its requests and errors are still good.
//  4. Two rows for the same date and service:
//       - identical values  -> the later one is a duplicate and is dropped;
//       - different values  -> a conflict. We keep the row whose name was
//         already written canonically (or the first one) and drop the other,
//         instead of guessing how to merge them.
//  5. Rows are sorted by date, then service.
//  6. Any (date, service) pair with no row is reported as a gap.

export const SEVERITY = Object.freeze({
  DROPPED: 'dropped', // the row is not used at all
  FIXED: 'fixed', // the row is used, with one field blanked or rewritten
  NOTICE: 'notice', // nothing changed, but worth knowing
});

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function normaliseServiceName(name) {
  return String(name).trim().toLowerCase().replace(/[\s_]+/g, '-');
}

export function isValidDate(value) {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

const isCount = (v) => Number.isInteger(v) && v >= 0;
const isFiniteNumber = (v) => typeof v === 'number' && Number.isFinite(v);

function describe(row) {
  return `${row.date ?? '?'} ${row.service ?? '?'}`;
}

function sameValues(a, b) {
  return (
    a.region === b.region &&
    a.requests === b.requests &&
    a.errors === b.errors &&
    a.p95_ms === b.p95_ms &&
    a.cost_usd === b.cost_usd
  );
}

function median(values) {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/**
 * @param {unknown} raw parsed JSON from the usage export
 * @returns {{ rows: object[], issues: object[], services: string[], dates: string[] }}
 */
export function cleanUsage(raw) {
  if (!Array.isArray(raw)) {
    throw new TypeError('Usage data must be a JSON array of rows.');
  }

  const issues = [];
  const add = (issue) => issues.push(issue);
  const candidates = [];

  raw.forEach((item, index) => {
    const at = { index };

    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      add({ ...at, severity: SEVERITY.DROPPED, type: 'not_an_object', message: `Row ${index + 1} is not an object.` });
      return;
    }

    const { date, service, region, requests, errors, p95_ms, cost_usd } = item;
    const label = describe(item);

    if (!isValidDate(date)) {
      add({ ...at, severity: SEVERITY.DROPPED, type: 'bad_date', message: `Row ${index + 1} has no valid date (${JSON.stringify(date)}).` });
      return;
    }
    if (typeof service !== 'string' || service.trim() === '') {
      add({ ...at, date, severity: SEVERITY.DROPPED, type: 'missing_service', message: `Row ${index + 1} on ${date} has no service name.` });
      return;
    }
    if (!isCount(requests) || !isCount(errors)) {
      add({ ...at, date, service, severity: SEVERITY.DROPPED, type: 'bad_counts', message: `${label}: requests and errors must be whole numbers ≥ 0.` });
      return;
    }
    if (errors > requests) {
      add({ ...at, date, service, severity: SEVERITY.DROPPED, type: 'errors_exceed_requests', message: `${label}: ${errors} errors but only ${requests} requests.` });
      return;
    }

    const key = normaliseServiceName(service);
    const row = {
      date,
      service: key,
      region: typeof region === 'string' && region.trim() ? region.trim() : null,
      requests,
      errors,
      p95_ms: null,
      cost_usd: null,
    };

    if (key !== service) {
      add({ ...at, date, service: key, severity: SEVERITY.NOTICE, type: 'renamed', message: `${date}: service "${service}" read as "${key}".` });
    }

    if (isFiniteNumber(p95_ms) && p95_ms > 0) {
      row.p95_ms = p95_ms;
    } else {
      add({ ...at, date, service: key, field: 'p95_ms', severity: SEVERITY.FIXED, type: 'missing_p95', message: `${date} ${key}: p95 latency is ${p95_ms == null ? 'missing' : `invalid (${p95_ms})`}; left blank, not counted as 0.` });
    }

    if (isFiniteNumber(cost_usd) && cost_usd >= 0) {
      row.cost_usd = cost_usd;
    } else if (isFiniteNumber(cost_usd) && cost_usd < 0) {
      add({ ...at, date, service: key, field: 'cost_usd', severity: SEVERITY.FIXED, type: 'negative_cost', message: `${date} ${key}: cost is negative ($${cost_usd}); left blank, so spend for that day is excluded rather than subtracted.` });
    } else {
      add({ ...at, date, service: key, field: 'cost_usd', severity: SEVERITY.FIXED, type: 'missing_cost', message: `${date} ${key}: cost is missing; left blank.` });
    }

    candidates.push({ row, index, canonical: key === service });
  });

  // Duplicates and conflicts on (date, service).
  const byKey = new Map();
  const conflicts = [];
  for (const c of candidates) {
    const k = `${c.row.date}|${c.row.service}`;
    const kept = byKey.get(k);
    if (!kept) {
      byKey.set(k, c);
      continue;
    }
    if (sameValues(kept.row, c.row)) {
      add({ index: c.index, date: c.row.date, service: c.row.service, severity: SEVERITY.DROPPED, type: 'duplicate', message: `${c.row.date} ${c.row.service}: exact duplicate of row ${kept.index + 1}; counted once.` });
      continue;
    }
    // Prefer the row whose name was already canonical; otherwise keep the first.
    const [winner, loser] = !kept.canonical && c.canonical ? [c, kept] : [kept, c];
    byKey.set(k, winner);
    conflicts.push(loser);
  }

  const rows = [...byKey.values()]
    .map((c) => c.row)
    .sort((a, b) => (a.date === b.date ? a.service.localeCompare(b.service) : a.date.localeCompare(b.date)));

  const isSorted = candidates.every((c, i) => i === 0 || candidates[i - 1].row.date <= c.row.date);
  if (!isSorted) {
    add({ severity: SEVERITY.NOTICE, type: 'out_of_order', message: 'Some rows were out of date order; they were sorted.' });
  }

  const services = [...new Set(rows.map((r) => r.service))].sort();
  const dates = [...new Set(rows.map((r) => r.date))].sort();

  // Gaps: a service with no row on a day where others have one.
  const present = new Set(rows.map((r) => `${r.date}|${r.service}`));
  const gaps = [];
  for (const date of dates) {
    for (const service of services) {
      if (!present.has(`${date}|${service}`)) gaps.push({ date, service });
    }
  }

  // Conflicting rows: say what they most likely were, without using the guess.
  const medianRequests = new Map(
    services.map((s) => [s, median(rows.filter((r) => r.service === s).map((r) => r.requests))]),
  );
  for (const loser of conflicts) {
    const { row } = loser;
    const suspects = gaps
      .filter((g) => g.date === row.date)
      .filter((g) => {
        const m = medianRequests.get(g.service);
        return m && row.requests > m * 0.5 && row.requests < m * 1.5;
      })
      .map((g) => g.service);
    const hint = suspects.length === 1 ? ` Its volume looks like ${suspects[0]}, which has no row that day, so it is probably mislabelled.` : '';
    add({
      index: loser.index,
      date: row.date,
      service: row.service,
      severity: SEVERITY.DROPPED,
      type: 'conflict',
      likelyService: suspects.length === 1 ? suspects[0] : undefined,
      message: `${row.date} ${row.service}: a second, different row for the same day (${row.requests.toLocaleString('en-US')} requests); kept the other one.${hint}`,
    });
  }

  for (const g of gaps) {
    add({ date: g.date, service: g.service, severity: SEVERITY.NOTICE, type: 'gap', message: `${g.date} ${g.service}: no usable row; that day is left out of its figures.` });
  }

  return { rows, issues, services, dates };
}
