# Performance (P12-10)

- **Date:** 2026-11-30
- **Builds:** production (`apps/api/dist/main.js` with `NODE_ENV=production`; web production build in
  live mode served by `apps/web/serve.mjs`)
- **Database:** a local in-memory MongoDB replica set on the same machine, so the numbers measure
  the application rather than the network. The machine is a Windows laptop (12 logical CPUs,
  8 GB RAM) that runs the API, MongoDB, the load generator and Chromium together.
- **Data:** 40 prompts, 40 triggers, 5,000 runs. Mix: 50 % list, 30 % detail, 10 % writes,
  plus dashboard summaries and Run now.
- **Harness:** `pnpm perf` (`tests/e2e/perf/run.ts`). Options: `PERF_VUS`, `PERF_SECONDS`,
  `PERF_THINK_MS` (pause between one user's requests) and `PERF_API_INSTANCES`.

## Result

| Budget | Result |
|---|---|
| Dashboard LCP < 2.5 s | ✅ median 328–344 ms, worst 348–376 ms (5 fresh signed-in loads per run) |
| Initial JS ≤ 300 KB gzipped | ✅ 221.1 KB |
| No errors under load | ✅ 0 errors in every scenario |
| API p95 < 150 ms for CRUD/list endpoints at 50 concurrent virtual users, each pausing about 1 s between requests (decision D6) | ✅ worst p95 24.6 ms (scenario A) |

## API latency at 50 virtual users

The owner decided (D6, 2026-11-30) that a virtual user pauses about 1 s between requests, the usual
load-test model; `pnpm perf` now uses that by default. Scenarios B and C fire requests back-to-back
and are kept as **capacity data**: about 200 requests/s per API process on this laptop.

| Scenario | Requests/s | Worst p95 (CRUD/list) | Within 150 ms? |
|---|---|---|---|
| **A.** 50 users, each pausing about 1 s between requests (the P12-10 model, D6), 1 API process | 49 | **24.6 ms** | ✅ |
| **B.** 50 users firing back-to-back with no pause (saturation), 1 API process | 197 | 947 ms (reads 432–569 ms) | ❌ |
| **C.** As B, 3 API processes behind round-robin | 287 | 723 ms | ❌ |
| Reference: 1 user, no pause, 1 API process | 96 | 23 ms | ✅ |

### What limits B and C

- One request costs the API about 4–5 ms of CPU, mostly MongoDB driver and BSON work for the
  request's database operations. A CPU profile showed no single hot spot.
- Every request makes 4 fixed operations: the rate-limit counter, then the session, user and
  membership checks that make revocation and role changes take effect immediately. Each endpoint
  adds its own 2–7 operations on top.
- One API process therefore tops out near 200 requests/s on this laptop. With 50 users waiting on
  each other and no pause, the average wait is about 50 ÷ 200 = 250 ms, whatever the endpoint.
- In C, three API processes raise throughput only to about 290 requests/s: the single local MongoDB
  process (also on this laptop) becomes the limit, and writes queue behind it.
- Changes made during this phase:
  - Run lists now read only summary fields, and trigger names are looked up for the runs on the
    page only, not for every trigger.
  - The workspace "require 2FA" setting is cached for 5 s per API instance.

  They lower the work per request and the size of responses. On this hardware they did not change
  the saturation point of B.

### Scenario A — 1 s pause, 1 process (the P12-10 measurement)

| Endpoint | Kind | Requests | p50 | p95 | p99 |
|---|---|---|---|---|---|
| GET /api/runs (page of 50) | list | 652 | 9.0 ms | 13.8 ms | 179.7 ms |
| GET /api/runs?status=failed | list | 184 | 8.6 ms | 13.6 ms | 190.5 ms |
| GET /api/runs/:id | detail | 455 | 7.7 ms | 12.1 ms | 187.8 ms |
| GET /api/prompts | list | 319 | 8.7 ms | 14.4 ms | 200.6 ms |
| GET /api/prompts/:id | detail | 263 | 7.4 ms | 12.3 ms | 22.9 ms |
| GET /api/triggers | list | 345 | 9.8 ms | 18.7 ms | 245.1 ms |
| GET /api/triggers/:id | detail | 253 | 9.4 ms | 14.8 ms | 20.0 ms |
| GET /api/dashboard/summary | list | 133 | 17.8 ms | 24.1 ms | 194.7 ms |
| POST /api/prompts (create) | write | 128 | 15.9 ms | 24.6 ms | 265.6 ms |
| PUT /api/triggers/:id/enabled | write | 149 | 11.7 ms | 18.1 ms | 264.2 ms |
| POST /api/triggers/:id/run (Run now)* | write | 78 | 18.9 ms | 25.0 ms | 270.0 ms |

### Scenario B — no pause, 1 process (capacity measurement)

| Endpoint | Kind | Requests | p50 | p95 | p99 |
|---|---|---|---|---|---|
| GET /api/runs (page of 50) | list | 2652 | 183.8 ms | 435.7 ms | 691.0 ms |
| GET /api/runs?status=failed | list | 749 | 183.1 ms | 435.0 ms | 885.7 ms |
| GET /api/runs/:id | detail | 1812 | 181.7 ms | 443.4 ms | 702.7 ms |
| GET /api/prompts | list | 1322 | 183.5 ms | 431.8 ms | 613.3 ms |
| GET /api/prompts/:id | detail | 1065 | 207.4 ms | 512.1 ms | 891.4 ms |
| GET /api/triggers | list | 1369 | 216.8 ms | 558.1 ms | 867.4 ms |
| GET /api/triggers/:id | detail | 1064 | 249.9 ms | 568.5 ms | 810.5 ms |
| GET /api/dashboard/summary | list | 492 | 188.6 ms | 495.2 ms | 829.9 ms |
| POST /api/prompts (create) | write | 491 | 355.9 ms | 947.1 ms | 1530.6 ms |
| PUT /api/triggers/:id/enabled | write | 532 | 296.1 ms | 622.2 ms | 958.1 ms |
| POST /api/triggers/:id/run (Run now)* | write | 276 | 407.2 ms | 983.2 ms | 1657.5 ms |

\* Run now creates a run and enqueues its job; it is listed for reference and is not part of the
CRUD/list budget.

## Atlas reference

Not measured. No Atlas development database is configured yet (decision D2), and load tests
against Atlas run only with the owner's approval (decision D3).
