// HTTP layer: a JSON API over the cleaned dataset, plus the static page.
// No framework: the API is four GET routes.

import { readFile } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanUsage, isValidDate, normaliseServiceName } from './clean.js';
import { buildSummary, filterRows } from './analytics.js';

const PUBLIC_DIR = resolve(fileURLToPath(new URL('../public/', import.meta.url)));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

export async function loadDataset(file) {
  const raw = JSON.parse(await readFile(file, 'utf8'));
  return cleanUsage(raw);
}

class BadRequest extends Error {}

function readFilters(params, dataset) {
  const out = {};
  const service = params.get('service');
  if (service) {
    const key = normaliseServiceName(service);
    if (!dataset.services.includes(key)) {
      throw new BadRequest(`Unknown service "${service}". Known: ${dataset.services.join(', ')}.`);
    }
    out.service = key;
  }
  for (const name of ['from', 'to']) {
    const v = params.get(name);
    if (v) {
      if (!isValidDate(v)) throw new BadRequest(`"${name}" must be a date like 2026-10-01.`);
      out[name] = v;
    }
  }
  if (out.from && out.to && out.from > out.to) {
    throw new BadRequest('"from" must be on or before "to".');
  }
  return out;
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function sendStatic(res, pathname) {
  const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
  const file = normalize(join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR)) return sendJson(res, 404, { error: 'Not found' });
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    sendJson(res, 404, { error: 'Not found' });
  }
}

/** Returns a (req, res) handler serving the given cleaned dataset. */
export function createHandler(dataset) {
  const { rows, issues, services, dates } = dataset;

  const routes = {
    '/api/meta': () => ({
      services,
      regions: Object.fromEntries(services.map((s) => [s, rows.find((r) => r.service === s)?.region ?? null])),
      firstDate: dates[0] ?? null,
      lastDate: dates.at(-1) ?? null,
      rowCount: rows.length,
    }),
    '/api/usage': (params) => {
      const filters = readFilters(params, dataset);
      return { filters, rows: filterRows(rows, filters) };
    },
    '/api/summary': (params) => {
      const filters = readFilters(params, dataset);
      return { filters, ...buildSummary(rows, filters) };
    },
    '/api/quality': () => {
      const counts = {};
      for (const i of issues) counts[i.severity] = (counts[i.severity] ?? 0) + 1;
      return { counts, issues };
    },
  };

  return async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return sendJson(res, 405, { error: 'Only GET is supported.' });
      }
      const route = routes[url.pathname];
      if (route) return sendJson(res, 200, route(url.searchParams));
      if (url.pathname.startsWith('/api/')) return sendJson(res, 404, { error: 'Unknown endpoint.' });
      return await sendStatic(res, url.pathname);
    } catch (err) {
      if (err instanceof BadRequest) return sendJson(res, 400, { error: err.message });
      console.error(err);
      return sendJson(res, 500, { error: 'Something went wrong.' });
    }
  };
}
