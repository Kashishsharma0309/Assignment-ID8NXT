// The morning page. Reads filters from the URL so a view can be shared,
// fetches /api/summary for that view, and draws it. No framework.

const $ = (id) => document.getElementById(id);

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// ---------- formatting (fixed locale so numbers read the same everywhere) ----------
const nf = (d) => new Intl.NumberFormat('en-US', { maximumFractionDigits: d, minimumFractionDigits: d });
const fmt = {
  pct: (v) => (v == null ? '—' : `${nf(2).format(v * 100)}%`),
  ms: (v) => (v == null ? '—' : `${nf(0).format(v)} ms`),
  usd: (v) => (v == null ? '—' : `$${nf(2).format(v)}`),
  usd0: (v) => (v == null ? '—' : `$${nf(0).format(v)}`),
  count: (v) =>
    v == null ? '—' : new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(v),
};
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const parts = (d) => ({ y: +d.slice(0, 4), m: +d.slice(5, 7) - 1, day: +d.slice(8, 10) });
const shortDate = (d) => `${parts(d).day} ${MONTHS[parts(d).m]}`;
const longDate = (d) => `${WEEKDAYS[new Date(`${d}T00:00:00Z`).getUTCDay()]} ${shortDate(d)}`;
const span = (a, b) => {
  if (a === b) return shortDate(a);
  const pa = parts(a);
  const pb = parts(b);
  return pa.m === pb.m ? `${pa.day}–${pb.day} ${MONTHS[pb.m]}` : `${shortDate(a)} – ${shortDate(b)}`;
};
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const looseKey = (s) => s.toLowerCase().replace(/[\s_-]+/g, '');

/** "▲ 221% vs 17–23 Oct", coloured by whether the move is bad for an operator. */
// Moves under 10% are shown but not coloured: day-to-day noise is about that size.
function delta(cur, prev, prevLabel, { higherIsWorse = true, neutral = false } = {}) {
  if (cur == null || prev == null || prev === 0) return `<span class="flat">no earlier data</span>`;
  const r = cur / prev;
  if (Math.abs(r - 1) < 0.02) return `<span class="flat">≈ same${prevLabel ? ` as ${esc(prevLabel)}` : ''}</span>`;
  const up = r > 1;
  const cls = neutral || Math.abs(r - 1) < 0.1 ? 'flat' : up === higherIsWorse ? 'worse' : 'better';
  const size = r >= 2 ? `${nf(1).format(r)}×` : `${nf(0).format(Math.abs(r - 1) * 100)}%`;
  return `<span class="${cls}">${up ? '▲' : '▼'} ${size}${prevLabel ? ` vs ${esc(prevLabel)}` : ''}</span>`;
}

// ---------- state <-> URL ----------
const state = { service: '', from: '', to: '', q: '' };
let meta = null;
let lastSummary = null;

function readUrl() {
  const p = new URLSearchParams(location.search);
  for (const k of Object.keys(state)) state[k] = p.get(k) ?? '';
}
function writeUrl() {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(state)) if (v) p.set(k, v);
  const qs = p.toString();
  history.replaceState(null, '', qs ? `?${qs}` : location.pathname);
}

async function getJson(path) {
  const res = await fetch(path);
  const body = await res.json();
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body;
}

// ---------- charts ----------
const tooltip = $('tooltip');

function niceMax(v) {
  if (!v || v <= 0) return 1;
  const exp = 10 ** Math.floor(Math.log10(v));
  const f = v / exp;
  const step = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return step * exp;
}

const charts = new Map();
const resizer = new ResizeObserver((entries) => {
  for (const e of entries) {
    const args = charts.get(e.target);
    if (args) drawLine(e.target, args);
  }
});

function lineChart(el, args) {
  charts.set(el, args);
  resizer.observe(el);
  drawLine(el, args);
}

function drawLine(el, { points, format, window: win, extra }) {
  const W = el.clientWidth;
  const H = el.clientHeight;
  if (!W) return;
  const m = { top: 14, right: 12, bottom: 24, left: 56 };
  const iw = W - m.left - m.right;
  const ih = H - m.top - m.bottom;
  const ns = 'http://www.w3.org/2000/svg';

  if (points.length === 0 || points.every((p) => p.value == null)) {
    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}"><text class="empty" x="${W / 2}" y="${H / 2}" text-anchor="middle">No data in this range</text></svg>`;
    return;
  }

  const max = niceMax(Math.max(...points.map((p) => p.value ?? 0)) * 1.08);
  const n = points.length;
  const step = n > 1 ? iw / (n - 1) : 0;
  const x = (i) => m.left + (n > 1 ? i * step : iw / 2);
  const y = (v) => m.top + ih - (v / max) * ih;

  let svg = '';
  // Current comparison window, shaded so the KPI period is visible on the chart.
  if (win) {
    const i0 = points.findIndex((p) => p.date >= win.from);
    if (i0 >= 0) {
      const left = Math.max(m.left, x(i0) - step / 2);
      svg += `<rect class="window" x="${left}" y="${m.top}" width="${m.left + iw - left + 4}" height="${ih}" rx="4"/>`;
      svg += `<text class="window-label" x="${m.left + iw}" y="${m.top + 11}" text-anchor="end">last ${win.days} days</text>`;
    }
  }
  // Grid + y ticks (4 steps).
  for (let k = 0; k <= 4; k++) {
    const v = (max / 4) * k;
    const yy = y(v);
    svg += `<line class="${k === 0 ? 'baseline' : 'gridline'}" x1="${m.left}" x2="${m.left + iw}" y1="${yy}" y2="${yy}"/>`;
    svg += `<text class="tick" x="${m.left - 8}" y="${yy + 4}" text-anchor="end">${esc(format(v))}</text>`;
  }
  // X ticks: about six labels.
  const every = Math.max(1, Math.ceil(n / 6));
  points.forEach((p, i) => {
    if (i % every === 0 || i === n - 1) {
      if (i !== n - 1 && n - 1 - i < every / 2) return;
      svg += `<text class="tick" x="${x(i)}" y="${H - 6}" text-anchor="middle">${esc(shortDate(p.date))}</text>`;
    }
  });
  // Line with real gaps where a value is blank.
  let d = '';
  let area = '';
  let run = [];
  const flush = () => {
    if (run.length) {
      d += run.map(([i, v], k) => `${k ? 'L' : 'M'}${x(i)},${y(v)}`).join('');
      area += `M${x(run[0][0])},${y(0)}${run.map(([i, v]) => `L${x(i)},${y(v)}`).join('')}L${x(run.at(-1)[0])},${y(0)}Z`;
    }
    run = [];
  };
  points.forEach((p, i) => (p.value == null ? flush() : run.push([i, p.value])));
  flush();
  svg += `<path class="area" d="${area}"/><path class="line" d="${d}"/>`;
  points.forEach((p, i) => {
    if (p.value == null) svg += `<text class="gap-mark" x="${x(i)}" y="${m.top + ih - 6}" text-anchor="middle">?</text>`;
  });
  svg += `<line class="cursor" x1="0" x2="0" y1="${m.top}" y2="${m.top + ih}" visibility="hidden"/>`;
  svg += `<circle class="dot" r="5" visibility="hidden"/>`;
  svg += `<rect class="hit" x="${m.left - step / 2}" y="0" width="${iw + step}" height="${H}" fill="transparent"/>`;

  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" xmlns="${ns}" role="img">${svg}</svg>`;

  const cursor = el.querySelector('.cursor');
  const dot = el.querySelector('.dot');
  const hit = el.querySelector('.hit');
  const hide = () => {
    cursor.setAttribute('visibility', 'hidden');
    dot.setAttribute('visibility', 'hidden');
    tooltip.hidden = true;
  };
  hit.addEventListener('pointerleave', hide);
  hit.addEventListener('pointermove', (ev) => {
    const r = el.getBoundingClientRect();
    const i = Math.min(n - 1, Math.max(0, Math.round((ev.clientX - r.left - m.left) / (step || 1))));
    const p = points[i];
    cursor.setAttribute('x1', x(i));
    cursor.setAttribute('x2', x(i));
    cursor.setAttribute('visibility', 'visible');
    if (p.value != null) {
      dot.setAttribute('cx', x(i));
      dot.setAttribute('cy', y(p.value));
      dot.setAttribute('visibility', 'visible');
    } else dot.setAttribute('visibility', 'hidden');
    tooltip.innerHTML = `<div class="t-date">${esc(longDate(p.date))}</div>
      <div class="t-value">${p.value == null ? 'No value (blanked in cleaning)' : esc(format(p.value))}</div>
      ${extra ? `<div class="t-extra">${extra(p)}</div>` : ''}`;
    tooltip.hidden = false;
    const tw = tooltip.offsetWidth;
    const left = ev.clientX + 14 + tw > innerWidth ? ev.clientX - tw - 14 : ev.clientX + 14;
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${ev.clientY - tooltip.offsetHeight - 12}px`;
  });
}

function sparkline(daily, win) {
  const W = 128;
  const H = 30;
  const vals = daily.map((d) => d.errorRate);
  const max = Math.max(...vals.filter((v) => v != null), 0) || 1;
  const n = daily.length;
  const x = (i) => (n > 1 ? 2 + (i * (W - 6)) / (n - 1) : W / 2);
  const y = (v) => H - 3 - (v / max) * (H - 6);
  let d = '';
  let pen = false;
  vals.forEach((v, i) => {
    if (v == null) return void (pen = false);
    d += `${pen ? 'L' : 'M'}${x(i)},${y(v)}`;
    pen = true;
  });
  const i0 = win ? daily.findIndex((p) => p.date >= win.from) : -1;
  const shade = i0 >= 0 ? `<rect class="spark-window" x="${x(i0) - 2}" y="0" width="${W - x(i0) + 2}" height="${H}" rx="3"/>` : '';
  const last = vals.at(-1);
  const end = last != null ? `<circle cx="${x(n - 1)}" cy="${y(last)}" r="2.5"/>` : '';
  return `<svg class="spark" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" aria-hidden="true">${shade}<path d="${d}"/>${end}</svg>`;
}

// ---------- render ----------
const STATUS_LABEL = { act: 'Act now', watch: 'Watch', ok: 'OK' };

function renderSubtitle(s) {
  const sub = $('subtitle');
  if (!s.window) {
    sub.textContent = 'No data in the selected range.';
    return;
  }
  const scope = state.service ? state.service : `all ${meta.services.length} services`;
  const cmp = s.window.previous
    ? `last ${s.window.days} days (${span(s.window.current.from, s.window.current.to)}) compared with the ${s.window.days} before (${span(s.window.previous.from, s.window.previous.to)})`
    : `last ${s.window.days} days (${span(s.window.current.from, s.window.current.to)})`;
  sub.textContent = `${scope} · data through ${longDate(s.range.to)} · ${cmp}`;
}

function renderAttention(s) {
  const ul = $('attention');
  if (!s.window) {
    ul.innerHTML = '';
    return;
  }
  if (s.attention.length === 0) {
    ul.innerHTML = `<li class="attention-ok"><span class="status ok">OK</span>&nbsp; Nothing got meaningfully worse in the last ${s.window.days} days.</li>`;
    return;
  }
  ul.innerHTML = s.attention
    .map(
      (a) => `<li><button type="button" class="attention-item ${a.status}" data-service="${esc(a.service)}">
        <span class="status ${a.status}">${STATUS_LABEL[a.status]}</span>
        <span><span class="name">${esc(a.service)}</span>
          <ul class="reasons">${a.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul></span>
        <span class="go">${state.service === a.service ? 'Showing ✓' : 'Show trend →'}</span>
      </button></li>`,
    )
    .join('');
}

function renderKpis(s) {
  const box = $('kpis');
  if (!s.totals) {
    box.innerHTML = '';
    return;
  }
  const cur = s.totals.current;
  const prev = s.totals.previous;
  const prevLabel = s.window.previous ? `prior ${s.window.days} days` : '';
  const tile = (label, value, d, foot = '') =>
    `<div class="card kpi"><div class="label">${label}</div><div class="value">${value}</div><div class="delta">${d}</div>${foot ? `<div class="foot">${foot}</div>` : ''}</div>`;

  const tiles = [
    tile(
      `Error rate · last ${s.window.days} days`,
      fmt.pct(cur.errorRate),
      delta(cur.errorRate, prev?.errorRate, prevLabel),
      `${fmt.count(cur.errors)} errors in ${fmt.count(cur.requests)} requests`,
    ),
  ];
  if (state.service) {
    tiles.push(
      tile(
        'p95 latency · typical day',
        fmt.ms(cur.p95Median),
        delta(cur.p95Median, prev?.p95Median, prevLabel),
        'Median of daily p95 values',
      ),
    );
  }
  tiles.push(
    tile(
      'Spend per day',
      fmt.usd0(cur.avgDailyCost),
      delta(cur.avgDailyCost, prev?.avgDailyCost, prevLabel),
      `≈ ${fmt.usd0(cur.avgDailyCost * 30)} per 30 days at this rate`,
    ),
    tile(
      'Requests per day',
      fmt.count(cur.avgDailyRequests),
      delta(cur.avgDailyRequests, prev?.avgDailyRequests, prevLabel, { neutral: true }),
      'Weekends run about 40% lower',
    ),
  );
  if (!state.service) {
    const act = s.attention.filter((a) => a.status === 'act').length;
    const watch = s.attention.filter((a) => a.status === 'watch').length;
    tiles.push(
      tile(
        'Services needing action',
        `${act} <span class="hint" style="font-size:16px">of ${s.services.length}</span>`,
        watch ? `<span class="flat">${watch} more to watch</span>` : '<span class="flat">none to watch</span>',
        act ? esc(s.attention.filter((a) => a.status === 'act').map((a) => a.service).join(', ')) : '',
      ),
    );
  }
  box.innerHTML = tiles.join('');
}

function renderCharts(s) {
  const win = s.window ? { from: s.window.current.from, days: s.window.days } : null;
  const svc = state.service;
  $('chart1-title').textContent = `Error rate per day · ${svc || 'all services'}`;
  $('chart1-hint').textContent = 'Errors ÷ requests. Shaded: the period the numbers above describe.';
  lineChart($('chart1'), {
    points: s.daily.map((d) => ({ date: d.date, value: d.errorRate, d })),
    format: fmt.pct,
    window: win,
    extra: (p) => `${fmt.count(p.d.errors)} errors · ${fmt.count(p.d.requests)} requests`,
  });

  if (svc) {
    $('chart2-title').textContent = `p95 latency per day · ${svc}`;
    $('chart2-hint').textContent = 'Days with no p95 in the source are left as gaps (?), not zero.';
    lineChart($('chart2'), {
      points: s.daily.map((d) => ({ date: d.date, value: d.p95, d })),
      format: fmt.ms,
      window: win,
    });
  } else {
    $('chart2-title').textContent = 'Spend per day · all services';
    $('chart2-hint').textContent = 'A day with a blanked cost is shown as a gap (?) instead of a dip.';
    lineChart($('chart2'), {
      points: s.daily.map((d) => ({ date: d.date, value: d.cost, d })),
      format: (v) => fmt.usd0(v),
      window: win,
      extra: (p) =>
        p.d.missing?.length
          ? `No row for ${esc(p.d.missing.join(', '))} this day`
          : p.value == null
            ? 'A service had an unusable cost this day'
            : `${fmt.usd(p.value)} exact`,
    });
  }
}

function renderTable(s) {
  const tbody = $('rows');
  const q = looseKey(state.q);
  const list = s.services.filter((x) => !q || looseKey(x.service).includes(q));
  const prevLabel = '';
  $('table-hint').textContent = s.window
    ? `Last ${s.window.days} days, change vs the ${s.window.days} before. Click a row to focus on it.`
    : '';
  $('table-title').textContent = q ? `Services matching “${state.q}”` : 'All services';
  if (list.length === 0) {
    tbody.innerHTML = `<tr class="empty-row"><td colspan="7">No service matches “${esc(state.q)}”.</td></tr>`;
    return;
  }
  const win = s.window ? { from: s.window.current.from } : null;
  tbody.innerHTML = list
    .map((x) => {
      const c = x.current;
      const p = x.previous;
      return `<tr data-service="${esc(x.service)}" class="${state.service === x.service ? 'selected' : ''}" tabindex="0">
        <td><span class="svc">${esc(x.service)}</span><span class="region">${esc(x.region ?? '')}</span></td>
        <td><span class="status ${x.status}">${STATUS_LABEL[x.status]}</span></td>
        <td class="num">${fmt.count(c.avgDailyRequests)}<span class="delta">${delta(c.avgDailyRequests, p?.avgDailyRequests, prevLabel, { neutral: true })}</span></td>
        <td class="num">${fmt.pct(c.errorRate)}<span class="delta">${delta(c.errorRate, p?.errorRate, prevLabel)}</span></td>
        <td class="num">${fmt.ms(c.p95Median)}<span class="delta">${delta(c.p95Median, p?.p95Median, prevLabel)}</span></td>
        <td class="num">${fmt.usd(c.avgDailyCost)}<span class="delta">${delta(c.avgDailyCost, p?.avgDailyCost, prevLabel)}</span></td>
        <td>${sparkline(x.daily, win)}</td>
      </tr>`;
    })
    .join('');
}

function renderQuality(q) {
  const counts = q.counts;
  $('quality-summary').textContent =
    `${counts.dropped ?? 0} rows dropped · ${counts.fixed ?? 0} values blanked · ${counts.notice ?? 0} notes`;
  const group = (sev, title) => {
    const items = q.issues.filter((i) => i.severity === sev);
    if (!items.length) return '';
    return `<h4>${title} (${items.length})</h4><ul>${items.map((i) => `<li>${esc(i.message)}</li>`).join('')}</ul>`;
  };
  $('quality-body').innerHTML =
    group('dropped', 'Rows not used') +
    group('fixed', 'Values blanked, row kept') +
    group('notice', 'Notes') +
    `<p class="policy">Blanked values are left out of averages rather than counted as zero, so they never make a service look cheaper or faster than it was. The raw file is unchanged; see <a href="/api/quality">/api/quality</a>.</p>`;
}

function renderControls() {
  $('service').value = state.service;
  $('from').value = state.from || lastSummary?.range.from || '';
  $('to').value = state.to || lastSummary?.range.to || '';
  if ($('search').value !== state.q) $('search').value = state.q;
  const preset = !state.from && !state.to ? 'all' : state.to === meta.lastDate && state.from === addDays(meta.lastDate, -13) ? '14' : 'custom';
  document.querySelectorAll('[data-preset]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.preset === preset)));
}

function renderAll() {
  const s = lastSummary;
  renderControls();
  renderSubtitle(s);
  renderAttention(s);
  renderKpis(s);
  renderCharts(s);
  renderTable(s);
  const win = s.window;
  const shortWarn = win && !win.weekdayAligned ? ` Comparing ${win.days}-day windows mixes weekdays and weekends, so treat changes with care.` : '';
  $('chart1-hint').textContent += shortWarn;
}

async function refresh() {
  writeUrl();
  const p = new URLSearchParams();
  for (const k of ['service', 'from', 'to']) if (state[k]) p.set(k, state[k]);
  try {
    lastSummary = await getJson(`/api/summary?${p}`);
    $('error').hidden = true;
    renderAll();
  } catch (err) {
    $('error').textContent = err.message;
    $('error').hidden = false;
  }
}

// ---------- wiring ----------
function selectService(name) {
  state.service = state.service === name ? '' : name;
  refresh();
}

function wire() {
  $('service').addEventListener('change', (e) => {
    state.service = e.target.value;
    refresh();
  });
  for (const id of ['from', 'to']) {
    $(id).addEventListener('change', (e) => {
      state[id] = e.target.value;
      refresh();
    });
  }
  document.querySelectorAll('[data-preset]').forEach((b) =>
    b.addEventListener('click', () => {
      const preset = b.dataset.preset;
      if (preset === 'all') {
        state.from = '';
        state.to = '';
      } else if (preset === '14') {
        state.to = meta.lastDate;
        state.from = addDays(meta.lastDate, -13);
      } else {
        $('from').focus();
        $('from').showPicker?.();
        return;
      }
      refresh();
    }),
  );
  let t;
  $('search').addEventListener('input', (e) => {
    state.q = e.target.value.trim();
    clearTimeout(t);
    t = setTimeout(() => {
      writeUrl();
      if (lastSummary) renderTable(lastSummary);
    }, 120);
  });
  $('attention').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-service]');
    if (btn) selectService(btn.dataset.service);
  });
  $('rows').addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-service]');
    if (tr) selectService(tr.dataset.service);
  });
  $('rows').addEventListener('keydown', (e) => {
    const tr = e.target.closest('tr[data-service]');
    if (tr && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      selectService(tr.dataset.service);
    }
  });
}

async function init() {
  readUrl();
  try {
    const [m, q] = await Promise.all([getJson('/api/meta'), getJson('/api/quality')]);
    meta = m;
    $('service').insertAdjacentHTML('beforeend', meta.services.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join(''));
    for (const id of ['from', 'to']) {
      $(id).min = meta.firstDate;
      $(id).max = meta.lastDate;
    }
    if (state.service && !meta.services.includes(state.service)) state.service = '';
    renderQuality(q);
    if (q.counts.dropped) $('quality').open = false;
  } catch (err) {
    $('error').textContent = `Could not load the data: ${err.message}`;
    $('error').hidden = false;
    return;
  }
  wire();
  refresh();
}

init();
