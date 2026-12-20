# Service health: morning view

The page an operations lead opens first: thirty days of usage for eight services,
boiled down to **what got worse, how much it costs, and whether the data can be trusted**.

## Run it

Needs Node 20 or newer. There are no dependencies to install.

```sh
npm start        # http://localhost:3000
npm test         # 28 tests: data cleaning, analytics, API
```

`PORT` and `DATA_FILE` can be set to serve another port or another export of the same shape.

**Deploying to Vercel:** import the repo with no extra settings; `vercel.json` covers it.
The page in `public/` is served as static files, and each API route is a small function in
`api/` that wraps the same handler `npm start` uses.

## What the page answers

| On screen | The decision it supports |
|---|---|
| **Look at first** | Which service to open a ticket for today. A service is listed as *Act now* when its error rate rose by ≥ 50% (and ≥ 0.2 points) or its p95 by ≥ 25% (and ≥ 20 ms) versus the week before, and as *Watch* for smaller rises or ≥ 20% more daily spend. Each entry says why, in numbers. On this data: **search**, with error rate 0.84% → 2.70% and p95 264 → 1,102 ms, worsening since about 21 Oct. |
| **Error rate · last 7 days** | Is the platform healthier or sicker than last week. |
| **Spend per day** (+ 30-day run rate) | Is spend drifting, and what a month costs at this rate. |
| **Requests per day** | Whether a change is just traffic. Shown neutral, not good or bad. |
| **Services needing action** / **p95** | With one service selected, its typical p95 takes this slot. |
| Charts | Daily error rate, plus spend (all services) or p95 (one service). The shaded band is the period the tiles describe. Hover for the day's values. |
| Service table | Every service with week-over-week change and a 30-day error-rate sparkline. Click a row (or an attention item) to focus the page on it. |
| Data quality | Everything the cleaning step changed, in plain sentences. |

**Why 7-day windows:** traffic drops about 40% at weekends. Comparing whole weeks keeps
weekdays aligned, so weekends don't look like incidents. If the date range is shorter than
14 days, the window shrinks, and the page warns that the comparison mixes weekdays and weekends.

Filters: service, date range (*All*, *Last 14 days* or custom), and a search box for the table.
The search ignores case, spaces, hyphens and underscores. The view is kept in the URL, so it can be shared.

## Rough edges in the data, and what was done

Nothing is silently "fixed". Each change is listed on the page and at `/api/quality`.

| Found | Handling |
|---|---|
| `search` 2026-10-09 has **cost −130.28** | Cost blanked; the row's traffic and errors are kept. Averages skip it rather than subtracting it or counting it as $0. |
| `p95_ms: null` for media-resize 10-05 and auth-api 10-15 | Blanked, never treated as 0 ms. Shown as a gap in charts. |
| **Exact duplicate** payments-api row on 10-12 | Counted once. |
| A **`Payments-API`** row on 10-19, beside the normal payments-api row, with ~588k requests and 46 ms p95 | Names are normalised, so it collides with payments-api's real row for that day. The values differ, so this is a conflict, not a duplicate: the canonically named row is kept and the other is dropped. Its numbers match **web-gateway**, which has no row that day, so the page says it is probably mislabelled. It is *not* reassigned automatically, because that would be a guess. |
| web-gateway has **no row on 10-19** | Reported as a gap. Total daily spend for that day is blanked, not shown as a $147 dip. |
| A ledger row for 10-25 sits **out of date order** | Rows are sorted. |
| Generic checks | Bad dates, missing service names, negative or fractional counts, and errors > requests are dropped and reported. |

## API

All `GET`, JSON. `service`, `from` and `to` (YYYY-MM-DD) are optional and validated; bad values return a `400` with a reason.

- `/api/meta`: services, regions and the date range
- `/api/usage?service=&from=&to=`: cleaned rows
- `/api/summary?service=&from=&to=`: KPIs, per-service comparison, the attention list and daily series
- `/api/quality`: every issue found while cleaning

## Layout

```
src/clean.js       raw JSON -> trusted rows + list of issues
src/analytics.js   windows, KPIs, "getting worse" rules, daily series
src/app.js         HTTP routes + static files (node:http, no framework)
src/server.js      entry point (npm start)
public/            the page: plain HTML, CSS and JS; SVG charts drawn by hand
tests/             node:test suites for all of the above
```

Stack choice: no dependencies, so `npm start` works on a fresh clone with nothing to install,
and the interesting code is the data handling rather than the framework setup.

## With more time

- Alert on *duration* as well as size, e.g. "error rate above baseline for 3 days running".
- Per-region breakdowns once a service runs in more than one region. Today each runs in one.
- Let a person confirm the suspected mislabel, and remember that decision.
- Cost per 1,000 requests per service, to spot services getting less efficient rather than just busier.
