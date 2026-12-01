# TriggerX v1.0.0 — QA report

> The product was renamed **Aivanta** on 2026-12-01 after this report was written. The findings
> below apply unchanged; the rename was re-verified separately ([REBRAND.md](../REBRAND.md),
> PROGRESS.md → "Rebrand").

- **Date:** 2026-11-30
- **Scope:** the whole product as built in Phases 1–12 (web dashboard, API, worker, MongoDB-backed
  queue, providers, prompts, triggers, scheduler, execution engine, browser automation, workflows,
  monitoring and security), on the release builds.
- **Environment:** Windows 11 laptop (12 logical CPUs, 8 GB RAM), Node.js 24.22.3 (project-local),
  MongoDB 8.0.34 in-memory replica sets for every automated test. No real AI provider, third-party
  website, email or webhook receiver was contacted; the Mock provider and a local fixture website
  stand in for them.
- **Verdict:** release-ready for self-hosting. Nothing has been deployed.

## 1. Results at a glance

| Area | Result | Evidence |
|---|---|---|
| Phase gate (`pnpm verify`) | ✅ boundaries, secret scan, formatting, lint (0 warnings), typecheck, tests, build (incl. bundle check and server-bundle startup check), E2E | `pnpm verify` passed in 835 s |
| Unit and integration tests | ✅ 703 passed (core 114, shared 22, config 5, queue 13, db 83, providers 115, api 154, web 109, worker 88) | in-memory replica set; multi-process crash tests included |
| Line coverage | ✅ core 95.8 %, shared 83.7 %, providers 99.6 %, db 85.0 %, queue 95.7 %, api 88.4 %, worker engine/scheduler/workflows 87.2 % (targets 80 % / API 70 %) | `pnpm coverage` |
| E2E, Chromium (desktop 1280 px + mobile 375 px + live stack) | ✅ 420 passed | mock-mode UI suite and 28 live journeys on the real API, worker and database |
| Core user journeys (CLAUDE.md §1) | ✅ all 7 covered end to end | live journeys (provider, prompt + playground, schedule, signed webhook + POST, browser task, workflow, monitoring/alerts/security) and keyboard journeys |
| Cross-browser (Chromium, Firefox, WebKit) | ✅ 957 passed; 1 Firefox content-process crash inside the axe scan (see §4) | `pnpm test:e2e:cross-browser` |
| Keyboard-only journeys | ✅ all 7 core journeys on Chromium and Firefox; WebKit except the 2 link-based steps | `specs/keyboard-journeys.spec.ts` |
| Accessibility (axe, WCAG 2.1 A/AA) | ✅ 0 serious/critical issues on all 38 routes, light and dark (Chromium; WebKit too) | `specs/a11y.spec.ts` |
| Final soak, 4 h, production builds | ✅ all 11 checks | [final-soak.md](final-soak.md) |
| Performance | ✅ API worst p95 24.6 ms at 50 users with ~1 s think time (D6); dashboard LCP median < 0.4 s; initial JS 221 KB gz | [performance.md](performance.md) |
| Dependency audit | ✅ `pnpm audit --audit-level high`: no known vulnerabilities | 2026-11-30 |
| Repository secret scan | ✅ no secrets, no committed `.env` files | `pnpm secrets:scan` |
| Security controls | ✅ re-verified (§3) | Phase 11 tests in the gate |

## 2. Reliability: final soak

Four hours on the production bundles (`NODE_ENV=production`):
- **Setup:** the API and three workers.
- **Load:** schedules every 10–15 s; webhooks every 3 s, every 10th repeated with the same
  `Idempotency-Key`; event chains; retryable failures; timeouts; a browser task every 30 s against
  the local fixture shop; a workflow every 20 s.
- **Faults:** a worker hard-killed (SIGKILL) every 7 minutes — 32 kills in total.

| Check | Result |
|---|---|
| Runs | 18,792 |
| Lost runs | 0 |
| Stuck runs after draining | 0 |
| Duplicate runs per idempotency key | 0 (471 of 471 repeated webhooks returned the existing run) |
| One run per schedule slot | ✅ for every schedule trigger |
| Every execution recorded as an attempt | ✅ 19,773 attempts |
| Re-executions explained | 35 lost attempts, all from killed workers, each followed by a recovered attempt |
| Worker memory after warm-up | 110 MB → 106 MB (−3.6 %) |
| Browser task runs | 481 of 481 succeeded |
| Workflow runs | 721 of 721 succeeded |

The 965 failed and 470 timed-out runs are the deliberately failing and slow jobs in the workload.

## 3. Security review

Every Phase 11 control was re-checked by its tests in the gate:
- **Authorization:** the matrix is generated from the route registry (every endpoint × role ×
  anonymous).
- **Sign-in and accounts:** CSRF, rate limits, the 2FA flow, API-token scopes, expiry and
  revocation, and session revocation.
- **Input and network safety:** NoSQL-injection payloads, the SSRF guard (DNS rebinding, IPv6
  forms, decimal/octal IPs, redirects), security headers, size limits and CSP.
- **Secrets:** redaction, master-key rotation over every encrypted field, and the scan of every GET
  response for secret material.
- **Operations:** backup and restore with checksums.

A code sweep found no `eval`/`new Function`, no unguarded outbound requests, and only escaped
user-controlled regular expressions; template paths cannot reach prototypes. No P0 or P1 issue is
open.

Found and fixed in Phase 12:

| Finding | Severity | Fix |
|---|---|---|
| The production API bundle crashed at start: Phase 11's `undici`, a dependency of a shared package, was inlined into the ESM bundle | P0 (release blocker) | Third-party dependencies of shared packages are declared by the apps and stay external; `scripts/check-dist.mjs` now fails any build whose bundle cannot start |
| Firefox reported a CSP violation on every page (zod probing `new Function`) | P2 | zod runs `jitless`; the CSP stays strict |
| The prompt/JSON editor trapped Tab (WCAG 2.1.2) | P1 (accessibility) | Tab no longer indents; regression test |
| Workflow steps could only be connected with a mouse | P1 (accessibility) | "Connections" controls in the step panel |
| A wrong 2FA code (HTTP 401) cleared the web app's CSRF token, breaking the next attempt | P1 | wrong codes answer 400; regression tests (found in Phase 11's live journey) |

## 4. Known limitations

- **API capacity.** The budget is met with the owner's load model (D6: 50 users pausing about 1 s
  between requests, worst p95 24.6 ms). Fired back-to-back, one API process saturates near
  200 requests/s on this laptop (p95 0.4–1 s); three processes reach about 290 requests/s before the
  shared local MongoDB limits them. Heavier loads need more API instances and a dedicated database
  ([performance.md](performance.md)).
- **Docker images are written but not built.** Docker is not installed on the build machine and
  installing it needs the owner's approval. The first `docker compose build` is part of the
  deployment plan.
- **Atlas.** Live checks against an Atlas development database (D2), and any load against Atlas (D3),
  were not run. Everything is verified on local replica sets.
- **Firefox and the axe scanner.** axe-core's scan crashed the content process of Playwright's
  Firefox build in 1 of 12 scans (0 of 12 plain loads). The axe suite therefore runs on Chromium and
  WebKit; every other UI test runs on Firefox.
- **WebKit and links.** WebKit, like Safari by default, does not Tab to links, so two link-based
  keyboard steps are covered by Chromium and Firefox only.
- **Carried over from earlier phases:**
  - Workflow browser-task steps use the general queue lane.
  - A narrow window exists in which a worker that just lost its lease can still write one workflow
    step; the next holder rewrites it.
  - Alerts are evaluated once a minute, and the daily cost budget follows the UTC day.
  - API-token scopes are read/write only.
- **External actions are at-least-once.** AI calls, webhooks, HTTP steps, emails and browser actions
  can repeat after a crash or retry (see [RELIABILITY.md](../RELIABILITY.md)). This is by design and
  documented in the UI.

## 5. Release checklist

- [x] Production builds and start commands; env templates document every setting (tested); startup
  validation fails fast (API and worker refuse production without a master key).
- [x] Dockerfiles, `docker-compose.yml` (Atlas through env, health checks, volumes), PM2 file, Windows
  service and systemd guidance; nothing installed.
- [x] Idempotent `db-tool deploy` / `db:migrate` / `db:indexes`; `admin:bootstrap`.
- [x] CI definition (`.github/workflows/ci.yml`), committed locally, not pushed.
- [x] Documentation: README, USER_GUIDE, DEPLOYMENT, OPERATIONS, SECURITY, RELIABILITY,
  DEPLOYMENT_HANDOFF, OpenAPI reference (`docs/api/openapi.json`, checked by a test).
- [x] Owner decision D6 (API load model: 1 s think time) and the local `v1.0.0` tag.
- [ ] Owner approval of a deployment target ([DEPLOYMENT_HANDOFF.md](../DEPLOYMENT_HANDOFF.md)).
