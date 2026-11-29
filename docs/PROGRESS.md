# TriggerX — Progress Tracker

Live status of the 12-phase plan. Full criteria wording is in `docs/PROJECT_ROADMAP.md` (source of truth); this file tracks the same IDs. Update it at the start and end of every phase, whenever a criterion is verified, and whenever a blocker appears.

**Status legend:** ⬜ Not started · 🟨 In progress · ✅ Complete (verified) · ⛔ Blocked · ⏸ Awaiting approval

---

## Current status

| | |
|---|---|
| **Current phase** | Phase 9: Browser Automation |
| **State** | Phases 1–8 ✅ complete (2026-11-29; Atlas live checks pending D2). Phase 9 in progress. |
| **Next action** | Build Phase 9, then continue automatically through Phase 12. |
| **Last updated** | 2026-11-29 |

## Phase summary

| # | Phase | Status | Started | Completed | Criteria met |
|---|---|---|---|---|---|
| 1 | Project Foundation | ✅ | 2026-11-28 | 2026-11-28 | 16 / 16 (Atlas live checks pending D2) |
| 2 | Dashboard UI | ✅ | 2026-11-28 | 2026-11-28 | 11 / 11 |
| 3 | Backend & Authentication | ✅ | 2026-11-28 | 2026-11-28 | 15 / 15 |
| 4 | AI Provider Connections | ✅ | 2026-11-28 | 2026-11-28 | 12 / 12 |
| 5 | Prompt Management | ✅ | 2026-11-28 | 2026-11-29 | 12 / 12 |
| 6 | Trigger Management | ✅ | 2026-11-29 | 2026-11-29 | 12 / 12 |
| 7 | Scheduling Engine | ✅ | 2026-11-29 | 2026-11-29 | 13 / 13 |
| 8 | 24/7 Execution Engine | ✅ | 2026-11-29 | 2026-11-29 | 18 / 18 |
| 9 | Browser Automation | 🟨 | 2026-11-29 | — | 0 / 12 |
| 10 | Workflow Automation | ⬜ | — | — | 0 / 12 |
| 11 | Monitoring & Security | ⬜ | — | — | 0 / 13 |
| 12 | Deployment & Final QA | ⬜ | — | — | 0 / 14 |
| | **Total** | | | | **109 / 160** |

## Blockers & pending approvals

| Date | Phase | Item | Options / recommendation | Resolution |
|---|---|---|---|---|
| 2026-11-28 | 0 | Review of the corrected architecture (revision 2) | — | ✅ Approved 2026-11-28 (all 160 criteria) |
| 2026-11-28 | 1 | **D1: test database** | `mongodb-memory-server` replica set, binaries cached in `.cache/mongodb-binaries`, test-only | ✅ Approved 2026-11-28 |
| 2026-11-28 | 1+ | **D2: Atlas development database.** Live Atlas checks (P1-06 `db:ping` against Atlas, P1-15 fresh-clone against Atlas) need a `MONGODB_URI` from the user. | Deferred by the user. Atlas connection/config is implemented and verified against a local replica set; **live Atlas checks are marked "pending Atlas"** until the user adds the URI to `apps/api/.env` and `apps/worker/.env`. | ⏸ Deferred (not blocking) |
| 2026-11-28 | 12 | **D3: load/soak against Atlas** | Deferred until Phase 12. No paid infrastructure or purchases without approval. | ⏸ Deferred to Phase 12 |
| 2026-11-28 | 4 | **D4: extra providers** | Include Mock and OpenAI-compatible alongside OpenAI, Anthropic, Gemini and OpenRouter | ✅ Approved 2026-11-28 |
| 2026-11-28 | 1+ | **D5: upgrade system Node.js 24.15.0 → 24.22.x.** Node 24.15 crashes natively (`0xC0000409`) on Windows under concurrent test load. Parallel DB-backed suites: 3/25 runs crashed on 24.15.0 vs 0/25 on a project-local 24.22.3 (ADR-012). Also 2/20 crashed when run one package at a time on 24.15, vs 0/20 on 24.22.3. | **Recommended:** install Node 24.22.3 (or the latest 24.x) system-wide — a system install, so it needs your approval. **Interim (ADR-013):** project scripts automatically run on a checksum-verified Node 24.22.3 in `.cache/node` (project-local, nothing installed system-wide). | ⏸ Awaiting approval (not blocking) |

## Known environment facts (checked 2026-11-28)

- Windows 11, PowerShell 5.1 and Git Bash, Node.js v24.15.0, pnpm 10.34.9, git 2.51.0, Python 3.12.3.
- **Not installed:** Docker, MongoDB server, Redis. None are needed for development: the application database is MongoDB Atlas (remote), tests use the in-memory replica set (decision D1), and the queue is MongoDB-based. Docker only matters for verifying Phase 12 container builds, which requires approval to install.
- `D:\Projects\TriggerX` contained only the planning documents; it is not yet a git repository (Phase 1 initializes it).

## Approved decisions

| Date | Decision |
|---|---|
| 2026-11-28 | MongoDB Atlas is the primary and only application database, accessed through Mongoose. PostgreSQL, embedded-postgres and Drizzle are removed. |
| 2026-11-28 | The backend uses Node.js + TypeScript + Express 5 (not Fastify). |
| 2026-11-28 | Jobs run on a persistent MongoDB-backed queue behind a modular `JobQueue` interface. No Redis or Docker in development; BullMQ is possible later, only if genuinely needed. |
| 2026-11-28 | Reliability: at-least-once delivery with idempotency and duplicate protection; job delivery guarantees are kept distinct from external action guarantees; no "exactly-once" claims. |
| 2026-11-28 | Kept: React 19 + Vite + TS, Tailwind CSS + shadcn/ui, Playwright, the OpenAI/Anthropic/Gemini/OpenRouter providers, pnpm workspaces + Turborepo, Docker preparation in Phase 12. |
| 2026-11-28 | One shared workspace with admin/editor/viewer roles in v1; the data model is workspace-ready for future multi-workspace support. |
| 2026-11-28 | A local git commit after each completed phase is approved. Never push to GitHub without approval. |

---

## Phase 1 — Project Foundation · ✅ (2026-11-28)

| ID | Criterion (short) | Status | Evidence |
|---|---|---|---|
| P1-01 | Git repo + .gitignore/.gitattributes/.editorconfig/.nvmrc | ✅ | `git init -b main`; all four files at repo root; `.gitignore` covers node_modules, `.data`, `.cache`, `.pnpm-store`, `.turbo`, `.env*` (except `.env.example`), dist, coverage, test results |
| P1-02 | pnpm workspace + Turborepo pipelines, engines, packageManager | ✅ | 8 workspaces (`apps/{web,api,worker}`, `packages/{shared,db,queue,core,config}`); `packageManager: pnpm@10.34.9`, `engines.node >=24`; `turbo.json` build/lint/typecheck/test/dev; `scripts/turbo.mjs` sets `TURBO_TELEMETRY_DISABLED=1`, `DO_NOT_TRACK=1`; output shows "Remote caching disabled" |
| P1-03 | Tooling stays in project (pnpm store, browsers, Mongo test binaries, turbo cache) | ✅ | `.npmrc` store/cache/state dirs → `.pnpm-store/`, `.cache/pnpm*`; observed populated: `.cache/mongodb-binaries`, `.cache/mongodb-data`, `.cache/ms-playwright`, `.turbo/`; no `mongo*` dirs created in the user TEMP folder; no global installs |
| P1-04 | Strict TS, ESLint, Prettier — zero warnings | ✅ | `pnpm verify`: Formatting ✔, Lint 8/8 (`--max-warnings 0`), Typecheck 8/8 (`strict`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`) |
| P1-05 | Automated app-boundary check (+ violation test) | ✅ | `pnpm check:boundaries` → "8 workspaces, 76 source files, 0 violations" (first verify step); `packages/config/boundaries/check.test.ts` (5 tests) proves 7 deliberate violations are caught (app→app import/dep, relative cross-workspace, package→app, `jobs` collection outside queue) |
| P1-06 | MongoDB connection manager (pool, retry, redaction) + `db:ping` to Atlas | ✅ local · ⏸ Atlas | `packages/db/src/connection.ts`; `connection.test.ts` (7 tests: connect/ping/version, isolated Mongoose settings, `$ne` injection neutralised, validators on update, transactions, retry ×2 then redacted `DatabaseConnectionError` with no password in error or logs, idempotent disconnect). `pnpm db:ping` → "✔ Connected to 127.0.0.1:… — ping 3.29 ms, MongoDB 8.0.34"; without URI → Atlas setup help, exit 1. **Live Atlas ping pending (D2).** |
| P1-07 | Mongoose config, `db:indexes`, migration runner + initial migration | ✅ | `strict`/`strictQuery`/`sanitizeFilter`/`runValidators`/`autoIndex:false` asserted in tests; `pnpm db:migrate` → "1 applied" then "0 applied, 1 already applied"; `pnpm db:indexes` → "Indexes synced"; `indexes.test.ts` (create idempotently, report extraneous, prune only with flag); `runner.test.ts` (concurrent runners apply once, failed→retry, stuck `running` blocks, ordering) |
| P1-08 | Zod env validation per app + `.env.example` | ✅ | `parseEnv` (core, 5 tests) reports every bad key; process tests: api and worker exit 1 listing each invalid key; web validated in `vite.config.ts` + runtime (2 tests); `.env.example` in all three apps |
| P1-09 | API: Express 5, pino-http, request IDs, error middleware, `/health` | ✅ | `app.test.ts` (11): /health 200 + live DB check + shared contract, 503 when DB down/ping fails, request-id generate/reuse/reject, 404/400/413 envelopes, no internals leaked in production (sync + async), CORS allowlist. `server.test.ts` (2): in-flight request finishes during graceful shutdown; port-in-use error. `main.process.test.ts` (3): real process boots, 1 MB body → 413, IPC shutdown exit 0, unreachable DB → exit 1 with no credentials |
| P1-10 | Worker: boot, heartbeat log, `/health`, graceful shutdown | ✅ | `worker.test.ts` (4): `/health` on 127.0.0.1, ≥3 heartbeats, degraded/503 when DB down, idempotent stop; `main.process.test.ts` (2): real process heartbeats, IPC `shutdown` → "worker stopped", "shutdown complete", exit 0; invalid env → exit 1 |
| P1-11 | Web: placeholder page showing live API health | ✅ | `App.test.tsx` (6): operational / degraded (503) / unreachable / contract mismatch; real Chromium screenshots against the running stack: `docs/screenshots/phase-1/web-desktop.png`, `web-mobile.png` (375 px), `web-desktop-dark.png` — "Operational · Database Connected · 0.1.0" |
| P1-12 | `pnpm dev` via Turborepo + per-app dev scripts | ✅ | `pnpm dev` started all three with `@triggerx/<app>:dev:` prefixes; probes: api `/health` 200 `db:up` with `x-request-id`, worker `/health` ok on 4100 with heartbeats, Vite on 5173, CORS for `http://localhost:5173`. Run against a local replica set as Atlas stand-in (D2). `dev:web`/`dev:api`/`dev:worker` scripts present |
| P1-13 | Vitest everywhere, DB test on in-memory replica set | ✅ | 74 tests in 8 workspaces (config 5, shared 4, core 12, queue 3, db 20, api 18, worker 6, web 6); DB tests on `mongodb-memory-server` replica set 8.0.34 (transaction test passes); no test touches Atlas |
| P1-14 | `pnpm verify` exits 0 | ✅ | "✔ verify passed" in PowerShell (24.6 s, from a clean `.cache/node`) and Git Bash (15.6 s) — boundary, formatting, lint, typecheck, tests (74), build (api, worker, web). Stability: 20/20 forced full parallel test runs through `scripts/turbo.mjs` passed on this Windows host (system Node 24.15 → pinned 24.22.3, ADR-013) |
| P1-15 | Fresh-clone setup works from the README (with Atlas URI) | ✅ local · ⏸ Atlas | Deleted every `node_modules`, `.pnpm-store`, `.cache`, `.turbo`, `dist` → `pnpm install` (11.4 s) → `pnpm verify`. This surfaced and fixed: (1) concurrent test-binary download race (cross-process lock, `ensureMongoBinary`); (2) intermittent native test-runner crash + sleep-based tests (ADR-012). Dev stack verified with local replica set. **Atlas step pending (D2).** |
| P1-16 | `docs/DECISIONS.md` with initial ADRs | ✅ | ADR-001…ADR-013 (stack, TS 6.0, Express 5, MongoDB/Mongoose, test replica set, modular queue, delivery guarantees, workspace-ready model, boundary checker, indexes/migrations, env/logging, test stability, pinned project-local Node on affected Windows hosts) |

**Notes / known issues:**
- **Atlas (D2):** live `db:ping` and fresh-clone-against-Atlas checks run as soon as `MONGODB_URI` is added to `apps/api/.env` and `apps/worker/.env`.
- **Node 24.15 native crash (D5):** see Blockers. Tasks run on the pinned project-local Node 24.22.3 on affected Windows hosts (ADR-013) until the system Node is upgraded.
- `packages/queue` contains only the job-status model; the `JobQueue` interface and MongoDB implementation are Phase 8 work (placeholder by design).
- Phase 1 screenshots used `pnpm dlx playwright@1.65.1` with browsers in `.cache/ms-playwright`; the Playwright E2E harness is set up in Phase 2.

## Phase 2 — Dashboard UI · ✅ (2026-11-28)

| ID | Criterion (short) | Status | Evidence |
|---|---|---|---|
| P2-01 | Tailwind tokens, shadcn/ui, light/dark theme toggle | ✅ | Tailwind CSS 4.3 + shadcn/ui (Radix, "radix-nova" preset, 29 components) with CSS-variable tokens in `src/index.css`; light-theme `--muted-foreground` darkened to 0.5 for AA contrast. `next-themes` toggle (Light/Dark/System, default System) persisted under `triggerx-theme`; `theme-toggle.test.tsx` (2) proves persistence and restore |
| P2-02 | App shell, sidebar, top bar, breadcrumbs, routing, 404 | ✅ | `components/layout/*`: collapsible shadcn sidebar (9 sections in 3 groups, `aria-current`), top bar (sidebar toggle, breadcrumbs from route `handle`, theme toggle, user menu), skip link, React Router 8 data router; unknown paths → "Page not found". E2E: desktop nav through all 9 sections, mobile drawer, breadcrumbs back-link |
| P2-03 | Responsive at 360/768/1280/1920 px | ✅ | `responsive.spec.ts`: 23 routes × 4 widths — no horizontal page scroll **and** no table wider than its container (regression guard added after review found hidden mobile columns); navigation usable at every width (drawer < 768 px) — 96/96 passed |
| P2-04 | Reusable component library | ✅ | DataTable (search, sort with `aria-sort`, pagination + page size, empty/no-results/loading/error), form fields (react-hook-form + zod + shadcn Field), Dialog, ConfirmDialog, Sheet drawer (run quick view), Tabs, Sonner toasts, StatusBadge, CodeEditor (lazy CodeMirror 6), JsonViewer, LogViewer, StatCard, chart (shadcn chart + Recharts) |
| P2-05 | Typed API client + MSW mock mode toggle | ✅ | `lib/api/client.ts` validates every response with the `packages/shared` zod contracts and maps the error envelope to `ApiRequestError`; TanStack Query hooks in `lib/api/hooks.ts`; `VITE_API_MODE=mock\|live` (validated). Mock mode = MSW handlers resolved in-page for the API origin (ADR-014). `client.test.ts` (5), `handlers.test.ts` (3: fixtures satisfy every contract, deterministic, validation errors) |
| P2-06 | All pages built against mock data | ✅ | Login, Register, Dashboard, Runs + Run detail, Triggers + editor (new/edit), Prompts + editor, Workflows + builder shell, Browser Tasks + editor, Providers + connect dialog, Monitoring, Settings (Profile, Users, Security, Appearance), Not Found — 23 routes, all in `smoke.spec.ts` |
| P2-07 | Search/filter, empty, loading, error states on lists | ✅ | `states.spec.ts` for all 7 list pages: search → "No results", empty state with call to action, loading skeleton (`slow` scenario), error alert with request ID + Retry that recovers; plus error/retry on Dashboard and Monitoring |
| P2-08 | Keyboard a11y + axe zero serious/critical | ✅ | `a11y.spec.ts`: axe (WCAG 2.0/2.1 A+AA) on 23 routes × light/dark = 46 scans, zero serious/critical after fixing contrast tokens; `keyboard.spec.ts`: every Tab stop has a visible focus indicator on 6 pages (chart focus ring added), skip link, dialog open/Escape/focus return |
| P2-09 | Component tests + E2E route smoke (no console errors) | ✅ | Vitest (26): DataTable (5), ConfirmDialog (3), ThemeToggle (2), login form validation (3 + schema), API client (5), mock handlers (3), formatters (4). Playwright: every route on desktop + mobile with an auto-fixture that fails on any console error or page error |
| P2-10 | Screenshots reviewed (desktop/mobile × light/dark) | ✅ | 92 screenshots in `docs/screenshots/phase-2/` (`pnpm screenshots`). Review found and fixed: hidden table columns on mobile (Runs actions, Triggers state, Providers status), nowrap cells widening tables |
| P2-11 | Code-split, initial JS ≤ 300 KB gz | ✅ | Every route lazy-loaded (own chunk, skeleton while loading); CodeMirror, Recharts and the mock API in separate lazy chunks. `scripts/check-bundle.mjs` runs on every build: "initial JS 204.7 KB gzipped (budget 300 KB)" |

**Notes / known issues:**
- Saving in the trigger, prompt and browser-task editors, cancel/re-run on run detail, and the password form are UI-only in Phase 2 (toast confirmation). They are wired to the live API in Phases 3–8 together with their backends.
- The workflow page is a read-only "builder shell"; the visual editor is Phase 10.
- Mock data uses illustrative model names; real model lists come from providers in Phase 4.
- E2E runs only Chromium for now; Firefox and WebKit are added in Phase 12 (P12-08).

## Phase 3 — Backend & Authentication · ✅ (2026-11-28)

| ID | Criterion (short) | Status | Evidence |
|---|---|---|---|
| P3-01 | Layered Express 5 API, shared contracts, error envelope, request IDs | ✅ | Routers (route registry `http/route.ts`) → services (`modules/*/…service.ts`) → repositories (`packages/db/src/repositories`). Every route validates params/query/body with shared zod contracts and parses its response through the contract (unknown fields stripped); one error middleware; request id on every response (`app.test.ts`, 13 tests) |
| P3-02 | OpenAPI (zod-to-openapi) + Swagger UI at `/docs` (dev only) | ✅ | `http/openapi.ts` builds OpenAPI 3.1 from the route registry; `app.test.ts` "serves OpenAPI docs only in development": `/openapi.json` 404 outside dev, 200 with `/api/users/{id}` in dev, `/docs/` 200 |
| P3-03 | workspaces/memberships/users/sessions/auditEvents/settings models + indexes | ✅ | `packages/db/src/models/{identity,operations}.ts`: unique `users.email`, unique `{workspaceId,userId}` memberships, unique `sessions.tokenHash` + TTL on `expiresAt`, audit/settings indexes led by `workspaceId`, counters TTL; verified in `repositories.test.ts` (TTL + uniqueness tests) |
| P3-04 | First user creates default workspace as admin; registration closed | ✅ | `auth.test.ts`: first sign-up → role admin, "My workspace", registration status flips to closed, second sign-up 403; admin toggle opens sign-up (viewer role); raced bootstrap leaves exactly one workspace (`repositories.test.ts`) |
| P3-05 | argon2id, password policy, no hash/password leakage | ✅ | argon2id OWASP baseline (19 MiB, t=2, p=1), min 12 chars (400 with field details); `passwordHash` is `select: false`; test scans every response body **and** trace-level logs: no password, no `$argon2id$`, no `passwordHash` |
| P3-06 | MongoDB sessions, secure cookie, expiry, logout | ✅ | Cookie `tx_session` httpOnly + SameSite=Lax + Path=/; `__Host-tx_session` + Secure when `COOKIE_SECURE`; only SHA-256 of the token stored; fake-clock test: activity every 20 min keeps a 30-min-idle session alive until the 2-h absolute limit, idle 31 min → 401; logout deletes the session (replayed cookie → 401) |
| P3-07 | CSRF protection (tested) | ✅ | `csrf.test.ts` (5): missing/wrong `X-CSRF-Token` → 403; foreign Origin → 403 even with a valid token; `Sec-Fetch-Site: cross-site` without Origin → 403; cross-origin sign-up (login CSRF) → 403; GET needs no token |
| P3-08 | Rate limit (Mongo store), lockout, no user enumeration | ✅ | `auth.test.ts`: identical "Invalid email or password" for unknown email / wrong password / disabled account; 5 consecutive failures → 429 lockout for 15 min (also for unknown emails), right password refused while locked, allowed after 16 min; success resets the count; per-IP auth limit → 429 with RateLimit headers; counters are atomic under 20 concurrent hits (`repositories.test.ts`) |
| P3-09 | RBAC via memberships + authz matrix test | ✅ | `authz-matrix.test.ts` generated from the route registry: 13 routes × {anonymous, viewer, editor, admin} → 401/403/allowed exactly as declared; role changes apply on the next request (`users.test.ts`) |
| P3-10 | User management + own profile/password | ✅ | `users.test.ts` (7): list/create (409 on duplicate)/rename/role change; disable signs the member out everywhere; reset password revokes sessions; last active admin protected (409) and no self-disable; unknown or malformed ids → 404. Profile update + invalid timezone 400; password change keeps the current session and revokes the others |
| P3-11 | Audit events for identity actions | ✅ | Recorded with `workspaceId`, actor, IP, UA: `workspace.bootstrap`, `user.register`, `user.login` (success/failure + reason), `user.lockout`, `user.logout`, `user.create`, `user.update`, `user.role_change` (from/to), `user.disable`/`enable`, `user.password_change` (success/failure), `user.password_reset`, `settings.update` — asserted across `auth.test.ts` and `users.test.ts` |
| P3-12 | CORS restriction, body limits, helmet headers | ✅ | `app.test.ts`: CORS only for configured origins; 1 MB JSON limit (413, real process in `main.process.test.ts`); helmet: `default-src 'none'`, nosniff, frame options, HSTS, no-referrer; `x-powered-by` removed |
| P3-13 | Web wired to live auth + users | ✅ | Live mode default; `RequireAuth` guard with `returnTo` (open-redirect safe); any 401 after sign-in → "Your session has ended" sign-in with return; CSRF header on every write; Register (first-run admin / closed), Profile, Security (password) and Users (add member, role, disable/enable, reset password, open-registration toggle) use the live API. Web tests 31 (incl. `require-auth.test.tsx` 5) |
| P3-14 | Auth integration tests + multi-role E2E | ✅ | API: 49 integration tests. Live E2E (`specs/live/auth-journey.spec.ts`, renamed `journey.spec.ts` in Phase 4, real API + replica set + live build): anonymous → sign-in with returnTo; first admin registration; registration closed; sign out/in; admin adds an editor; editor sees "Only admins can manage members" and the API answers 403 for `/api/users` and `/api/settings/workspace`; ended session → notice and return to the page — 6/6 |
| P3-15 | Workspace-scoped repositories + isolation test | ✅ | `workspaceScoped` Mongoose plugin: `workspaceId` required/indexed, every query and aggregate without it throws `WorkspaceScopeError` unless `{ crossWorkspace: true }`; `repositories.test.ts`: two workspaces — reads, settings, audit and role writes never cross; compound indexes lead with `workspaceId` |

**Notes / known issues:**
- Live-mode pages whose APIs arrive in later phases (dashboard, runs, triggers, prompts, workflows, browser tasks, providers, monitoring) show their error state ("Route … not found") until those phases.
- Atlas live checks are still pending (D2); all tests run against the in-memory replica set.
- Session list/revocation UI, API tokens and TOTP are Phase 11.

## Phase 4 — AI Provider Connections · ✅ (2026-11-28)

| ID | Criterion (short) | Status | Evidence |
|---|---|---|---|
| P4-01 | Normalized adapter interface (request/response) | ✅ | `packages/providers/src/types.ts`: `ProviderAdapter { generate, listModels, testConnection }`; request = system, messages, temperature, maxTokens, topP, stop, `responseFormat` text / JSON (+ JSON Schema), timeout, AbortSignal; result = text, finishReason, input/output tokens, latency, resolved model, provider request ID. Shared suite asserts the mapping for every HTTP adapter (`src/testing/adapter-suite.ts`) |
| P4-02 | OpenAI, Anthropic, Gemini, OpenRouter, OpenAI-compatible, Mock | ✅ | `src/adapters/{openai,anthropic,gemini,mock}.ts` + `createProvider` factory; OpenRouter and OpenAI-compatible use the OpenAI SDK with a base URL (`max_tokens` instead of `max_completion_tokens`, keyless allowed). Mock: deterministic echo / JSON-from-schema, configurable latency, deterministic failure rate and `mock-error-<category>` models (`mock.test.ts`, 9 tests). SDK retries off; explicit key/base URL so host env vars are never used (ADR-017) |
| P4-03 | Normalized error taxonomy with `retryable` | ✅ | `src/errors.ts`: 10 categories, `retryable`, `retryAfterMs` from `Retry-After`, `retry-after-ms` or Gemini `RetryInfo`; key-like strings masked. Suite per adapter: 401→auth, 403→permission, 429+quota→quota_exceeded, 429→rate_limited (7000 ms), 400/404→invalid_request, 500/503→provider_unavailable, connection failure→network, deadline→timeout, caller abort→passed through; content filter per provider (OpenAI content_policy, Anthropic refusal, Gemini blockReason/SAFETY) |
| P4-04 | AES-256-GCM credentials, masking, key rotation | ✅ | `packages/core/src/crypto.ts` Keyring: per-record IV, key ID in payload, AAD bound to workspace + connection (`crypto.test.ts`: tamper, wrong record, unknown key, rotation). `encryptedApiKey` is `select: false`; API returns `sk-…abcd` only. `providers.test.ts`: key absent from create/list/get responses, audit events **and** trace-level logs (checked after every test); DB holds `v1.test.…` decryptable only with the record's AAD. `pnpm secrets:rotate` → `rotateSecrets` (`providers.test.ts` in db: 2 workspaces rotated, idempotent re-run, undecryptable records reported untouched). `TRIGGERX_MASTER_KEY` required in production; missing in dev → 503 on key storage (ADR-018) |
| P4-05 | providerConnections CRUD with RBAC | ✅ | Workspace-scoped model (unique case-insensitive name per workspace, validated default params). API: list/get for all members; create/update/delete/test/models for admin + editor (authz matrix now 22 routes × 4 callers; `providers.test.ts` viewer 403s, editor allowed); duplicate name 409; key replace/keep/remove rules; audit `provider.create/update/enable/disable/delete/test` |
| P4-06 | Test-connection endpoint (30 s timeout) | ✅ | `POST /api/providers/:id/test` lists models with a 30 s hard timeout and returns `{ ok, latencyMs, modelCount, error: { category, message, retryable } }` (HTTP 200 either way), updating status/lastTestedAt/lastError. Tests against a local OpenAI-compatible server: success sends the decrypted key and reports 2 models; 401 → auth; non-answering server with a 150 ms limit → timeout; per-IP rate limit → 429 on the 3rd call at limit 2 |
| P4-07 | Model listing + cache + manual fallback | ✅ | `GET /api/providers/:id/models` (cached on the connection for 1 h, `?refresh=true`): test with a fake clock — cached within TTL (no upstream hit), refresh re-fetches, after TTL a provider 503 returns the cached list plus the error. UI model picker suggests listed models and always accepts a typed ID |
| P4-08 | Usage normalization + editable pricing / cost estimate (micro-USD) | ✅ | Every adapter returns input/output tokens (null when unknown). `pricing.ts`: USD per 1M tokens → integer micro-USD, exact match beats longest `prefix*`, `null` (not 0) when price or usage unknown (`pricing.test.ts`). Settings → Pricing (`GET` all members, `PUT` admin; duplicate / negative / bad pattern → 400), copy labels costs as estimates; `formatMicroUsd` shows "≈ $…" or "unknown" |
| P4-09 | Base-URL validation; private addresses only via admin toggle | ✅ | `packages/core/src/net-guard.ts` (`net-guard.test.ts`): http(s) only, no credentials, every resolved address checked; loopback/private allowed only with the admin setting; link-local/metadata always blocked (also via IPv4-mapped IPv6). API: base URL only for OpenAI-compatible; `127.0.0.1`, `[::1]`, a host resolving to 10.x → 400 until `allowPrivateNetworkProviders`; 169.254.169.254 and a host resolving to it → 400 even then; re-checked at call time (setting turned off → test fails with no upstream request) |
| P4-10 | Providers UI live | ✅ | Providers page: connect (provider-specific form: base URL only for OpenAI-compatible, optional key for keyless types, model picker, default parameters), edit (leave key blank to keep, remove key for keyless, enable/disable), delete with confirmation, test from the row (toast with category) or inside the edit dialog (inline result); admin-only private-network switch; viewers read-only. Settings → Pricing editor. Web tests 40 (+9: `providers-page.test.tsx` 6, `pricing-page.test.tsx` 3). Live E2E (`specs/live/journey.spec.ts`, real stack, Mock provider only): connect → test "Connection works" → edit (5 models listed) → save → inline test; OpenAI key never shown in the page or API; private URL rejected for the editor; admin allows private endpoints and saves pricing (persisted after reload). Screenshots `docs/screenshots/phase-4/` (104: every route + provider dialogs, 1280/375 px, light/dark; reviewed) |
| P4-11 | Mocked-HTTP adapter tests + network guard | ✅ | `msw/node` with `onUnhandledFrame: 'error'` plus a recorder that fails any test making an unmocked request (`src/testing/network-guard.ts`); `network-guard.test.ts` proves an unmocked OpenAI call is blocked and recorded. 114 provider tests: 5 HTTP adapters × success, request mapping, JSON Schema output, 7 status classes, rate limit, network, timeout, abort, model listing, test connection |
| P4-12 | Opt-in live smoke script (never run without approval) | ✅ | `pnpm providers:live-smoke` (`src/cli/live-smoke.ts`) refuses unless `--i-understand-this-calls-real-providers` is passed **and** `SMOKE_*` keys are set (only those, never the usual provider env vars); `live-smoke-plan.test.ts` (4). Refusal path checked manually (exit 1, no network). **Not run against real providers** — requires user approval |

**Notes / known issues:**
- **DNS rebinding window:** the base URL is checked at save time and before every call, but the SDK resolves the host again when connecting. Pinning connections to the checked address is part of the Phase 11 SSRF hardening (ADR-019).
- Real provider prices are not shipped (only the Mock provider has a default price); admins enter prices in Settings → Pricing.
- The worker gets `TRIGGERX_MASTER_KEY` in Phase 8, when it starts calling providers.
- Live-mode pages whose APIs arrive in later phases still show their error state (unchanged from Phase 3).

## Phase 5 — Prompt Management · ✅ (2026-11-29)

| ID | Criterion (short) | Status | Evidence |
|---|---|---|---|
| P5-01 | Workspace-scoped `prompts` + immutable `promptVersions`, indexes, archive | ✅ | `packages/db/src/models/prompts.ts`: unique `{workspaceId, nameKey}`, `{workspaceId, archivedAt, updatedAt}`, `{workspaceId, archivedAt, nameKey}`, `{workspaceId, tags, updatedAt}`; versions unique `{workspaceId, promptId, version}`. `prompts.test.ts` (db, 10): no `COLLSCAN` for the three list queries; archive (`archivedAt`) instead of delete, archived prompts read-only; workspace isolation; compound indexes lead with `workspaceId` (`repositories.test.ts`) |
| P5-02 | Safe template engine: paths, defaults, fixed filters, no code/prototype access, unknown vars are errors | ✅ | `packages/core/src/template/*`: `{{ path \| filter }}`, dotted paths and `[i]`, filters `upper/lower/trim/json/default(...)`, `\{{` escape. `template.test.ts` (16): syntax errors with line/column; `__proto__`/`prototype`/`constructor` rejected at parse time; inherited, class-instance, getter, function and Date properties never read; `__proto__`/`constructor` payloads do not pollute; code-like input rendered as text; size limits. Unknown variables are errors in rendering and block saves (API `prompts.test.ts`: `{{ stranger }}` → 400, `{{ text.__proto__ }}` → 400) |
| P5-03 | Typed variable definitions, auto-detected, mismatch warnings | ✅ | `analyzeVariables`: type inferred from usage (dotted path/`json` → json, numeric/boolean default → number/boolean), existing definitions kept, warnings for unused, object use of non-json, enum without options, bad defaults (`template.test.ts`); editor syncs definitions while typing (`prompt-editor-page.test.tsx` "detects variables…": `customer` → json, `max` → number) and lists warnings; preview endpoint returns them |
| P5-04 | Model settings: connection, model, temperature, max tokens, top-p, system prompt, output format + JSON Schema | ✅ | `promptSettingsSchema` + Mongoose sub-schema with ranges; connection must belong to the workspace (400 otherwise); JSON Schema only for JSON output and compiled with Ajv at save (invalid → 400). Settings panel: connection, model picker (listed models or typed ID), parameters, output format, JSON Schema editor |
| P5-05 | Immutable versions with author + note; list, diff any two, restore → new version | ✅ | Save = transaction with compare-and-set on `latestVersion` (stale `baseVersion` → 409); 3 concurrent saves from one base → exactly one wins (db test); update/findOneAndUpdate/save on a version → `ImmutableDocumentError`. API: `GET …/versions/:v`, `POST …/versions/:v/restore` → new version with `restoredFrom`, old versions unchanged; audit `prompt.version_restore`. UI: history, field-by-field line diff (`diffLines`, `diff.test.ts`), restore with confirmation |
| P5-06 | Render-preview endpoint (no AI call) | ✅ | `POST /api/prompts/preview` (all members): renders system + user prompt from sample values, returns errors (unknown variable, missing required) and warnings; no provider involved (`prompts.test.ts` "render preview"). Playground "Preview" button shows it |
| P5-07 | Playground: selected connection, 60 s timeout, output/tokens/cost/latency, last 20 runs kept | ✅ | `POST /api/prompts/:id/playground` (editors, provider-call rate limit, `playgroundTimeoutMs` 60 s): Mock provider run returns output, tokens, cost (= in + 2×out micro-USD from the pricing table), latency; provider error and timeout (mock-slow vs a 1 s test limit) recorded as results; 22 runs → 20 kept, newest first (API + db tests). UI shows output, tokens, cost estimate, latency, model and recent runs |
| P5-08 | JSON output validated against the schema; result shown | ✅ | `packages/core/src/json-schema.ts` (Ajv 8.20.0): parse (code fences accepted) + validate with paths (`json-schema.test.ts`); playground result carries `jsonValidation` — Mock `mock-json` output valid; a fake adapter returning `{"town":"Paris"}` → missing `city` + unexpected `town` (API test). UI shows a pass/fail panel with each problem |
| P5-09 | List: search, tag filter, sort; duplicate, archive/restore, JSON import/export with schema version | ✅ | `GET /api/prompts?search&tag&archived&sort` (literal search, not regex), `GET /api/prompts/tags`; duplicate → "Copy of …" v1; archive/unarchive. Export (`?ids=` or all active) → `{format: "triggerx.prompts", schemaVersion: 1}`, connections by name+type, attachment header; import validates every prompt first (one bad → 400, nothing created), renames clashes ("(2)"), reports unmatched connections; wrong format/version → 400. UI: tag + Active/Archived/All filters, client search + column sort, row export/duplicate/archive, Import, Export all |
| P5-10 | Editor UI: highlighted template, variables, settings, history + diff, playground, unsaved-changes guard | ✅ | `pages/prompts/prompt-editor-page.tsx` + `editor/*`: CodeMirror with `{{ }}` highlighting and inline syntax errors; variables, details and model panels; Playground and Versions tabs; save dialog with change note; `UnsavedChangesGuard` (router blocker dialog + beforeunload). Web tests 47 (+7 `prompt-editor-page.test.tsx`, incl. regression "opens a saved prompt without unsaved changes…"). Screenshots `docs/screenshots/phase-5/` (112: every route + playground and versions tabs, 1280/375 px, light/dark; reviewed) |
| P5-11 | Viewers read-only; audit create/update/archive/restore | ✅ | Routes: reads + preview for all members, writes/playground for admin + editor (authz matrix now 37 routes × 4 callers; `prompts.test.ts` viewer gets 403 on create/save/archive/restore/duplicate/playground). Audit: `prompt.create`, `prompt.update`, `prompt.archive`, `prompt.unarchive`, `prompt.version_restore`, `prompt.import`. UI hides edit controls for viewers and archived prompts |
| P5-12 | Engine, versioning and playground tests; E2E create → playground → save → diff → restore | ✅ | Core 42, db 48, API 73 tests (above). Live E2E `specs/live/journey.spec.ts` "prompt management (P5-12)" on the real stack: create with the Mock connection → playground preview + run (tokens, "≈ $" cost, history) → save version 2 → diff v1→v2 (Description) → restore v1 as v3 ("Restored from v1"). `pnpm verify`: 352 unit/integration + 284 E2E passed |

**Notes / known issues:**
- Typing a placeholder character by character (CodeMirror auto-closes `{{`) infers its type when it first appears; later filters don't change a definition the user may have edited. The type can be changed in the variables panel.
- New in this phase: `pnpm coverage` (lines: core 97.6 %, shared 83.5 %, providers 99.6 %, db 93.1 %, queue 100 %, api 87.8 % — all above the §3.4 targets). It had not been measured in earlier phases.
- The Testing Library async timeout was raised to 5 s in web test setup: two editor tests timed out at the 1 s default under full-gate parallel load (lazy CodeMirror chunk, session query). Two further full parallel runs passed.

## Phase 6 — Trigger Management · ✅ (2026-11-29)

| ID | Criterion (short) | Status | Evidence |
|---|---|---|---|
| P6-01 | triggers + runs models with indexes | ✅ | `packages/db/src/models/triggers.ts` (name, description, enabled, type, schedule/event/webhook, target type/id/version policy, input mapping, retry, timeout, concurrency, output actions, tags, soft delete) and `models/runs.ts` (status, attempt/maxAttempts, idempotency key, chain depth, parent run, input snapshot, scheduledFor, timing/usage fields). Indexes lead with `workspaceId`: trigger list/filter, event source, target, chain target, unique partial `webhook.tokenHash`; runs unique `{workspaceId, idempotencyKey}`, `{createdAt,_id}`, `{status, createdAt}`, `{triggerId, createdAt}`. `repositories/triggers.test.ts` (db, 7): no `COLLSCAN` for trigger and run list queries, workspace isolation |
| P6-02 | Manual / schedule / webhook / event types | ✅ | Contract: `triggerInputSchema` + `scheduleConfigSchema` union `cron \| interval \| once` with timezone, start/end, max runs; type-specific settings required/refused (`shared/src/contracts/triggers.test.ts`, 8). API `triggers.test.ts` "creates manual, schedule, webhook and event triggers"; live E2E creates all four through the wizard |
| P6-03 | Prompt targets + version pinning; others gated | ✅ | `latest` or `pinned` + version (contract refine); pinned version must exist, archived prompts refused, browser-task and workflow targets → 400 "become available in a later version" (API "validates targets, pinned versions and mappings…"); db "pinned versions" firing test resolves the pinned snapshot. Wizard step "What" offers both policies |
| P6-04 | Cron validation, description, next-10 preview | ✅ | `core/src/triggers/schedule.ts` (Luxon, cron-parser 5, cronstrue): 5-field + aliases, DST-correct (New York 09:00 = 14:00 UTC before / 13:00 UTC after 14 Mar 2027), min interval (default 30 s, `SCHEDULE_MIN_INTERVAL_SECONDS`), past one-time dates rejected (`triggers.test.ts` core, 15). `POST /api/triggers/schedule-preview` → description + 10 times + issues (API test). Wizard live preview (web test: "At 09:00, Monday through Friday (Europe/Berlin)" with 10 items; server issues block "Continue"); live E2E in America/New_York |
| P6-05 | Input mapping validated against prompt variables | ✅ | `core/src/triggers/input-mapping.ts`: static or template values over `payload`/`trigger`/`upstream`, roots allowed per type, unknown variables, wrong static types, template syntax, unfilled required variables (manual exempt) — core tests; API 400 with `body.inputMapping.<var>` paths; wizard checks rows before leaving the Inputs step (web test "converts input rows…") |
| P6-06 | Webhook URL, secret, HMAC, size + rate limits, 202 | ✅ | 256-bit token (looked up by SHA-256 hash) and secret, both encrypted with record-bound AAD; `webhooks.test.ts` (API, 7): 202 + run, HMAC required/wrong/stale (401), 413 over `WEBHOOK_MAX_BODY_KB`, bad JSON 400, 415 form data, text bodies, per-URL rate limit (429), unknown/disabled/rotated URLs (404/409), secret rotation, no session or CSRF needed. Live E2E signs a request with the secret shown in the UI → 202 |
| P6-07 | Event chaining + cycle detection + depth limit | ✅ | `findChainCycle` (core) over event sources + chain actions; API "rejects configurations that would loop" → 400 "…in a loop: B → C → A → B"; runs carry `chainDepth`, `DEFAULT_MAX_CHAIN_DEPTH` = 5 stored for Phase 8 enforcement; deleting a trigger others depend on → 409 (API + live E2E) |
| P6-08 | Manual "Run now" with overrides | ✅ | `POST /api/triggers/:id/run {input, idempotencyKey?}` (API "runs a trigger by hand with overrides…", "reports missing input…" 422). UI dialog with per-variable overrides (web test + live E2E "a manual trigger runs now with input overrides") |
| P6-09 | Queued run creation deduplicated by unique idempotency key | ✅ | `fireTrigger` + `runs.createQueued`: unique `{workspaceId, idempotencyKey}`, duplicate insert returns the existing run (`duplicate: true`); db test fires the same key concurrently ×10 → 1 run; webhook `Idempotency-Key` → same `runId` (API + live E2E); run stores the full input snapshot and stays `queued` |
| P6-10 | Output actions configured + validated | ✅ | store / outbound webhook (URL through the SSRF guard, private addresses refused, reserved headers blocked, body template roots `output/run/trigger`) / chain (must exist, cycle-checked) — API "validates outbound webhooks"; wizard "After a run" with an at-least-once warning and Idempotency-Key note |
| P6-11 | Trigger wizard UI, toggle, duplicate, delete, runs tab | ✅ | `pages/triggers/wizard/*` (When → What → Inputs → Policies → Review, numbered stepper, per-step validation, live schedule preview), detail page (on/off switch, Run now, Edit, Duplicate, Delete with confirmation — history kept), Runs tab (refreshes while open), Webhook tab (URL, copyable curl incl. signed variant, secret on request, replace URL/secret), list with on/off switch + Run now. Web tests 58 (+11 `trigger-wizard.test.tsx`). Screenshots `docs/screenshots/phase-6/` (144: every route + the five wizard steps, webhook and runs tabs; 1280/375 px, light/dark; reviewed) |
| P6-12 | RBAC + audit; unit/integration/E2E tests | ✅ | Reads for all members, writes/run/rotate for admin + editor (authz matrix covers every route; API "lets viewers read and nothing else"); audit `trigger.create/update/enable/disable/duplicate/delete/run/webhook_rotate`. Tests: core 57, shared 22, db 55, API 91, web 58 (all suites: 411 unit/integration). E2E: live `specs/live/journey.spec.ts` "trigger management (P6-12)" creates schedule, webhook (signed + idempotent), manual (Run now) and event triggers, toggles and blocked delete. `pnpm verify` ✔ (297 E2E passed); `pnpm coverage` ✔ (core 96.5 %, shared 85.1 %, providers 99.6 %, db 92.6 %, queue 100 %, api 89.9 %) |

**Notes / known issues:**
- Runs stay `queued`: schedule firing starts in Phase 7, event firing, execution, output delivery and chain-depth enforcement in Phase 8 (roadmap scope). The run page's placeholder "Cancel run"/"Re-run" buttons (Phase 2 mock UI, toast only) were removed; they return with the execution engine in Phase 8.
- Outbound-webhook destinations on private or loopback addresses are refused; an admin setting like the provider one can be added with delivery in Phase 8.
- The trigger Runs tab refreshes every 10 s while open; live updates over SSE arrive in Phase 8.
- Fixed during the phase: radio cards hid their input, so pointer clicks hit the label (input now covers the card and draws its own focus ring); the `datetime-local` calendar button had no visible focus ring (`focus-within` styles on `Input`, caught by the keyboard E2E).
- New helpers in core: `wallTimeToUtc` / `utcToWallTime` (date pickers in the schedule's timezone).

## Phase 7 — Scheduling Engine · ✅ (2026-11-29)

| ID | Criterion (short) | Status | Evidence |
|---|---|---|---|
| P7-01 | Single leader via lease in `locks`, fencing token, takeover ≤ 15 s, deposed writes rejected | ✅ | `apps/worker/src/scheduler/scheduler.ts` + `packages/db/src/repositories/scheduler.ts` (atomic `findOneAndUpdate` renew/take-over with `$inc token`). `scheduler.test.ts` "one leader at a time; a standby takes over within 15 s" (fake clock: ≤ 11 s), "a graceful stop hands leadership over immediately", "rejects a deposed leader's writes" (a stalled leader's advance loses to the new leader's fence 2; stale token fails `advance`, `holds` and the in-transaction `fence`) |
| P7-02 | `nextFireAt`, 1 s tick, index-backed due query, CAS advance, transaction where available | ✅ | Due scan on `nextDueAt` (single-field index; `explain()` IXSCAN, no COLLSCAN — "finds due triggers through the nextDueAt index"); compare-and-set on previous `nextDueAt` + `schedulerFence`; `SCHEDULER_TRANSACTIONS=auto` detects replica sets. "creates a queued run for the slot and advances nextFireAt" |
| P7-03 | Unique `{workspaceId, triggerId, scheduledFor}`; 3 concurrent schedulers + crashes → exactly one run per slot, none skipped | ✅ | Unique partial index on runs. "3 concurrent schedulers with crashes between run creation and advance" run **with and without transactions**: 4 triggers × 15 slots, leases lapsing every step so all three race, injected crashes after the run insert and before the advance → every slot exactly one run, `firedCount` = 15; "the unique slot index rejects a second run for the same slot". Stable across 3 consecutive runs |
| P7-04 | DST spring-forward/fall-back in ≥ 2 timezones, documented | ✅ | `scheduler-plan.test.ts`: New York and Berlin — skipped 02:30 fires once at 03:30; repeated time fires once (next run 25 h later); hourly keeps real time through the repeated hour. Documented in ADR-023 and README |
| P7-05 | Misfire policies skip / fire_once (default) / catch_up (capped, default 10), recorded | ✅ | `planSlots` (core) + worker tests "skip records them…" (5 misfires), "fire_once runs the latest missed slot once", "catch_up replays up to the limit"; `misfireCount`/`lastMisfireAt` on the trigger, totals in `schedulerState`; wizard setting "If runs are missed", trigger page note |
| P7-06 | Cron (5 fields + optional seconds), interval, one-time; start/end/max runs; exhausted schedules complete | ✅ | `checkCron` accepts 6 fields, frequency below `SCHEDULE_MIN_INTERVAL_SECONDS` rejected (core + API tests); "completes a one-time schedule and turns it off", "stops after max runs", end-date completion (core) |
| P7-07 | Optional jitter, deterministic under test | ✅ | `dueAtFor` with injected RNG (core test); worker "applies jitter to the due time, never to the slot"; API stores `nextDueAt` = slot + jitter with injected random |
| P7-08 | Pause stops immediately; resume from now, no burst unless policy | ✅ | API `scheduling.test.ts` "pausing clears the due time; resuming continues from now", "with catch-up, resuming replays the slots missed while paused"; worker "never fires a paused trigger"; UI Pause/Resume (web test) |
| P7-09 | Edit recalculates atomically; disable/delete prevent further fires | ✅ | Edit writes `nextFireAt`+`nextDueAt` in the same update → scheduler CAS fails ("ignores a trigger changed since it was read"); "editing recalculates the next fire time; deleting stops it" — **found and fixed a Phase 6 bug** where an edit kept the old schedule's next fire time (regression test) |
| P7-10 | ≥ 100 fires within 2 s | ✅ | "creates 100 runs within 2 s of their scheduled time, on the real clock" (max delay asserted ≤ 2,000 ms) |
| P7-11 | Health: leader, last tick, lag via worker `/health` and `schedulerState` | ✅ | `workerHealthSchema.scheduler` (role, token, last tick, lag); process test boots the real worker → `role: leader`, lease released on shutdown; `GET /api/scheduler/status` (healthy = ticked within 15 s, API test) |
| P7-12 | UI: upcoming fires (7 days), per-trigger state, pause/resume | ✅ | `/triggers/upcoming` (grouped by day, scheduler health pill, warning when not running), trigger page next run / paused / completed / missed runs / last error, Pause and Resume. Web tests `upcoming-page.test.tsx` (5); live E2E "the scheduler fires a schedule, lists it as upcoming, and stops when paused" (real worker in the live stack, `*/5 * * * * *`). Screenshots `docs/screenshots/phase-7/` (148, 1280/375 px, light/dark; reviewed) |
| P7-13 | Fake-clock unit tests; concurrent, crash, restart/misfire and failover integration tests | ✅ | Core 76 tests (planner 19); worker scheduler 17; API 99; web 63; all suites 450 unit/integration. `pnpm verify` ✔ (306 E2E); `pnpm coverage` ✔ (core 96.9 %, shared 85.5 %, providers 99.6 %, db 88.4 %, queue 100 %, api 90.2 %, **worker scheduler 91.7 %** — newly measured) |

**Notes / known issues:**
- Created runs stay `queued` until the Phase 8 executor and reconciler pick them up.
- The due-scan index on `nextDueAt` is single-field (not workspace-first) on purpose: one scheduler serves all workspaces (ADR-023).
- The live E2E stack now starts a real worker and allows a 5 s minimum interval so a schedule fires during the test.

## Phase 8 — 24/7 Execution Engine · ✅ (2026-11-29)

| ID | Criterion (short) | Status | Evidence |
|---|---|---|---|
| P8-01 | Atomic index-backed claim; change streams + polling fallback | ✅ | `packages/queue/src/mongo-queue.ts`: one `findOneAndUpdate` on `{status, availableAt}` sorted by priority then `availableAt`. `mongo-queue.test.ts` "claims through an index (no COLLSCAN)" (`explain()` IXSCAN), "wakes listeners through change streams when a job is enqueued", "works by polling alone (no change streams)"; contract "never gives one job to two concurrent claimers". API "Run now and inbound webhooks enqueue a job per run (ID = run ID)" |
| P8-02 | Run state machine (invalid transitions rejected) | ✅ | `packages/core/src/runs/state.ts`; `state.test.ts` "allows the documented transitions", "rejects everything else"; repository transitions are compare-and-set on the allowed source states |
| P8-03 | Executor interface + prompt executor | ✅ | `apps/worker/src/engine/executor.ts` (one executor per target type), `prompt-executor.ts`; engine tests "runs a prompt and records output, usage, cost, attempt, logs and timeline", "validates JSON output against the prompt schema" |
| P8-04 | Retries, backoff + jitter, retryAfter, attempts, dead-letter | ✅ | `retryDelayMs` tests "doubles from the initial delay up to the maximum", "adds ±20 % jitter and honours the provider's retry-after"; engine "retries retryable errors with backoff, then dead-letters", "fails non-retryable errors at once"; dead-letter filter + badge in the UI (web "marks dead letters", API "…filters dead letters") |
| P8-05 | Timeouts + cancel within 5 s | ✅ | AbortController per run; engine "times out a run that takes too long", "cancels a running run within 5 s, and a queued run at once" (asserted < 5 s); API "cancels a queued run at once, together with its job", "asks a running run to stop" |
| P8-06 | Worker / provider / trigger concurrency controls | ✅ | Worker-wide `WORKER_CONCURRENCY`; shared `limiters` slots and per-minute counters across workers. Engine "skips a trigger's run while its previous run is still going (skip_if_running)", "runs one at a time per trigger with the queue policy, and per connection limit", "enforces requests per minute"; connection limits in the provider form |
| P8-07 | Fenced leases, heartbeats, `workers`, recovery ≤ 60 s | ✅ | Lease token on every heartbeat/complete/fail; worker heartbeats in `workers` (TTL). Engine "recovers a job whose worker stopped renewing its lease, recording the re-execution" (stale `complete`/`finish` rejected), "fails a lost run with worker_lost when no attempts are left", "the reconciler gives a queued run without a job its job"; default recovery interval 5 s + lease 30 s ⇒ < 60 s |
| P8-08 | Graceful shutdown with grace period | ✅ | `engine.stop(graceMs)` (default 30 s via `SHUTDOWN_GRACE_MS`), SIGINT/SIGTERM/IPC `shutdown`. Engine "finishes in-flight runs within the grace period and stops claiming", "hands unfinished runs back when the grace period ends" |
| P8-09 | Supervisor: crash restart + memory recycle | ✅ | `pnpm worker:supervise` (`scripts/supervise.mjs`, no OS service). `supervisor.process.test.ts` "restarts a crashed worker with backoff and logs why", "recycles the worker when its memory passes the limit" |
| P8-10 | Outbound webhooks (SSRF guard, Idempotency-Key) + chaining | ✅ | `post-run.ts`: `deliveries` + `delivery` jobs. Engine "delivers outbound webhooks with a stable Idempotency-Key, retrying failures" (every try recorded), "refuses private delivery targets (SSRF guard)", "starts event triggers once per parent run, and stops at the maximum chain depth" |
| P8-11 | Change streams → SSE → live UI | ✅ | `apps/api/src/modules/triggers/run-events.ts`; API "streams run changes for the list and for one run" (change stream **and** polling fallback). Live E2E "a run executes on the worker and its page updates without a reload" |
| P8-12 | Run detail UI (incl. re-executions) + cancel / re-run | ✅ | `run-detail-page.tsx` + `run-sections.tsx` (timeline, attempts with recovery marker and at-least-once note, rendered prompt, output, logs, tokens, cost, duration, error category, deliveries). Web tests (4) "shows the timeline, attempts…", "shows deliveries with every try", "marks dead letters", "cancels a running run and re-runs a finished one"; API "re-runs with the same input as a new, enqueued run"; screenshots `docs/screenshots/phase-8/` (160, 1280/375 px, light/dark; reviewed) |
| P8-13 | Retention (TTL / batched cleanup) | ✅ | `runLogs`/`deliveries` TTL; payload purge in batches of 200 (`RETENTION_DAYS`, default 30) keeping the summary. Engine "removes payloads of old runs and keeps the summary", "scans stale, unprocessed and purgeable runs without a COLLSCAN" |
| P8-14 | ≥ 3 workers, ≥ 500 runs | ✅ | `processes.test.ts` "3 workers, 500 runs, one worker killed and restarted: every run ends once, every execution is an attempt" (real worker processes; no duplicate idempotency keys, no job running at the end, attempts contiguous and non-overlapping) |
| P8-15 | Hard-kill crash test | ✅ | `processes.test.ts` "a worker killed mid-job: lease expiry → re-execution as a new attempt; no run stays running" (SIGKILL during a slow run; stale lease token rejected) |
| P8-16 | ≥ 60 min soak, ≥ 3,000 runs, report saved | ✅ | `pnpm soak` → `docs/reports/phase-8-soak.md`: 60 min, API + 3 workers, 4,398 runs, 8 SIGKILLs each timed while the victim was executing a run, 8 lost attempts all belonging to the killed workers and re-executed as recorded attempts, 0 lost / 0 stuck / 0 duplicate runs, 118/118 repeated webhooks deduplicated, worker RSS after warm-up did not grow (119 → 85 MB) |
| P8-17 | Modular `JobQueue` + contract tests + BullMQ ADR | ✅ | `packages/queue/src/types.ts` (backend-agnostic interface), `contract.ts` (`describeJobQueueContract`, 10 cases) run against the MongoDB implementation; boundary rule `jobs-collection-outside-queue` (also caught and fixed four tests that touched `jobs` directly); ADR-024 describes the BullMQ plug-in |
| P8-18 | RELIABILITY.md + UI copy match delivery guarantees | ✅ | `docs/RELIABILITY.md`; run detail says a provider call or webhook can happen more than once (web test), delivery copy mentions the stable Idempotency-Key; `grep -ri "exactly-once"` finds the phrase only in "no exactly-once" statements |

**Gate:** `pnpm verify` ✔ (boundaries, format, lint, typecheck, 564 unit/integration tests — core 81, shared 22, config 5, queue 13, db 66, providers 115, api 106, worker 46, web 69 — build, 307 E2E); `pnpm coverage` ✔ (core 97.0 %, shared 84.9 %, providers 99.6 %, db 89.7 %, queue 96.1 %, api 89.8 %, worker engine + scheduler 86.3 %).

**Notes / known issues:**
- Soak kill timing: the first 60-minute run (also passing) happened to kill workers between runs, so it recorded no re-executions. The runner now waits until the victim is executing a run before killing it; the re-run (report above) recorded 8 lost attempts, all recovered.
- `playwright` is already a worker dependency and `pnpm browsers:install` exists; both are used from Phase 9.
- Bug found by the live E2E and fixed: a run that changed before its page's SSE stream connected (a fast re-run) stayed on its old status. The hook now refetches whenever the stream opens (regression test `run-hooks.test.tsx`).
- Flaky tests fixed during the gate: two engine tests raced with jobs left by earlier tests in the shared collection and with an enqueue during shutdown (`claimRunJob` helper; stop is requested before the late enqueue).
- `packages/db` coverage fell to 77.6 % with the new execution repository (exercised only from the worker); `repositories/execution.test.ts` (11 tests) brings it to 89.7 %.

## Phase 9 — Browser Automation · 🟨 In progress (started 2026-11-29)

| ID | Criterion (short) | Status | Evidence |
|---|---|---|---|
| P9-01 | Project-local Playwright Chromium install | ⬜ | |
| P9-02 | browserTasks + immutable versions | ⬜ | |
| P9-03 | Full step-type set incl. ai_extract | ⬜ | |
| P9-04 | Selector strategies, timeouts, failure diagnostics | ⬜ | |
| P9-05 | Browser queue lane, isolated contexts, pooling/recycling | ⬜ | |
| P9-06 | Artifacts via storage abstraction, authenticated serving | ⬜ | |
| P9-07 | Encrypted session profiles (import / capture login) | ⬜ | |
| P9-08 | Secrets vault + masking | ⬜ | |
| P9-09 | SSRF guard, domain allowlist, downloads blocked | ⬜ | |
| P9-10 | Test run from UI with step results | ⬜ | |
| P9-11 | Task editor + run step timeline UI; trigger target enabled | ⬜ | |
| P9-12 | Fixture-site E2E + SSRF tests, no external sites | ⬜ | |

**Notes / known issues:** —

## Phase 10 — Workflow Automation · ⬜

| ID | Criterion (short) | Status | Evidence |
|---|---|---|---|
| P10-01 | workflows + versions + runSteps | ⬜ | |
| P10-02 | All node types | ⬜ | |
| P10-03 | Step output references validated | ⬜ | |
| P10-04 | Graph validation shown on canvas | ⬜ | |
| P10-05 | Checkpointed crash-resume (in-progress step at-least-once) | ⬜ | |
| P10-06 | Per-node retry/timeout/on_error; workflow cancel | ⬜ | |
| P10-07 | Long delays park as delayed jobs | ⬜ | |
| P10-08 | React Flow builder (full editing UX) | ⬜ | |
| P10-09 | Test run + live per-node overlay | ⬜ | |
| P10-10 | Versioning, import/export, ≥ 3 templates | ⬜ | |
| P10-11 | Trigger target enabled, SSRF guard, RBAC + audit | ⬜ | |
| P10-12 | Engine tests incl. multi-worker crash-resume + E2E | ⬜ | |

**Notes / known issues:** —

## Phase 11 — Monitoring & Security · ⬜

| ID | Criterion (short) | Status | Evidence |
|---|---|---|---|
| P11-01 | Monitoring dashboard (incl. re-executions) | ⬜ | |
| P11-02 | Prometheus `/metrics` (protected) | ⬜ | |
| P11-03 | Alert rules (incl. dead-letter) with dedupe + recovery | ⬜ | |
| P11-04 | In-app / webhook / SMTP channels | ⬜ | |
| P11-05 | Audit log UI + CSV export | ⬜ | |
| P11-06 | Scoped, hashed, expiring API tokens | ⬜ | |
| P11-07 | Session list/revoke + TOTP 2FA | ⬜ | |
| P11-08 | CSP, headers, rate limits, size limits, NoSQL-injection + SSRF tests | ⬜ | |
| P11-09 | Secret/URI redaction, key rotation, response scan | ⬜ | |
| P11-10 | Route-registry-generated authz matrix | ⬜ | |
| P11-11 | Audit clean, secret scan clean, SECURITY.md (incl. Atlas) | ⬜ | |
| P11-12 | EJSON backup + tested restore; Atlas backup docs | ⬜ | |
| P11-13 | `/health` + `/ready` on api and worker | ⬜ | |

**Notes / known issues:** —

## Phase 12 — Deployment & Final QA · ⬜

| ID | Criterion (short) | Status | Evidence |
|---|---|---|---|
| P12-01 | Production builds, env templates, fail-fast config | ⬜ | |
| P12-02 | Dockerfiles + compose with Atlas via env (verified if Docker available) | ⬜ | |
| P12-03 | PM2 / Windows-service guide (nothing installed) | ⬜ | |
| P12-04 | Deploy-safe migrate + indexes + bootstrap commands | ⬜ | |
| P12-05 | CI pipeline definition (local only) | ⬜ | |
| P12-06 | README, User Guide, Deployment (Atlas), Operations, OpenAPI | ⬜ | |
| P12-07 | Full regression incl. all 7 core journeys | ⬜ | |
| P12-08 | Cross-browser E2E (Chromium/Firefox/WebKit) | ⬜ | |
| P12-09 | ≥ 4 h final soak with injected crashes, report saved | ⬜ | |
| P12-10 | Performance budgets met (local replica set; Atlas p95 recorded) | ⬜ | |
| P12-11 | Final a11y audit + keyboard-only journeys | ⬜ | |
| P12-12 | Final security review, no open P0/P1 | ⬜ | |
| P12-13 | QA report + local `v1.0.0` tag | ⬜ | |
| P12-14 | Deployment handoff; deploy only with approval | ⬜ | |

**Notes / known issues:** —

---

## Change log

| Date | Phase | Entry |
|---|---|---|
| 2026-11-28 | 0 | Created `CLAUDE.md`, `docs/PROJECT_ROADMAP.md` and `docs/PROGRESS.md`. Environment checked. Awaiting user review before Phase 1. |
| 2026-11-28 | 0 | **Revision 2** (user corrections): MongoDB Atlas + Mongoose replace PostgreSQL/Drizzle; Express 5 replaces Fastify; modular MongoDB job queue; Turborepo added; at-least-once reliability model with deduplication and idempotency; workspace-ready data model; local phase commits approved. Rewrote the affected criteria and added P3-15, P8-17 and P8-18 (157 → 160 criteria). Logged open decisions D1–D4. |
| 2026-11-28 | 1 | User approved the architecture and all 160 criteria; D1 and D4 approved, D2 and D3 deferred. Phase 1 started. |
| 2026-11-28 | 1 | **Phase 1 complete.** Monorepo (pnpm + Turborepo), Express 5 API, worker, React 19 placeholder, MongoDB/Mongoose connection manager with index and migration tooling, boundary checker, env validation and log redaction; 74 tests. Fresh-clone check found and fixed a concurrent test-binary download race, sleep-based tests and a Node 24.15 native crash (ADR-012/013, D5 logged). Atlas live checks pending D2. Local commit `phase 1: Project Foundation complete`. |
| 2026-11-28 | 2 | **Phase 2 complete.** Tailwind + shadcn/ui design system with light/dark themes, app shell, 23 routes on contract-validated mock data, typed API client, reusable components. Gate: 100 unit/integration tests, initial JS 204.7 KB gz, 265 Playwright E2E tests (routes, states, responsive incl. table-fit guard, axe light/dark, keyboard) — passed twice. Review fixes: AA contrast token, chart focus ring, mobile table columns, route loading skeleton; mock mode moved off the MSW service worker (ADR-014). Local commit `phase 2: Dashboard UI complete`. |
| 2026-11-28 | 3 | **Phase 3 complete.** Express 5 API with declarative route registry (auth, users, settings), workspace-scoped data layer, argon2id, server-side sessions, synchronizer-token CSRF, Mongo-backed rate limits and account lockout, RBAC with generated authz matrix, audit events, OpenAPI; web wired to live auth with session-expiry handling. Gate: 147 unit/integration tests, 271 E2E incl. a 6-step live journey on the real stack. Found and fixed: duplicate Vitest instances breaking type augmentation, TTL-vs-fake-clock test flaw, template-literal  regex bug, Vite 8 preview lock, memory exhaustion at 6 E2E workers (ADR-015/016). Local commit `phase 3: Backend & Authentication complete`. |
| 2026-11-28 | 4 | **Phase 4 complete.** `packages/providers` (OpenAI, Anthropic, Gemini, OpenRouter, OpenAI-compatible, Mock) with a normalized interface and error taxonomy; AES-256-GCM keyring with record-bound AAD and `secrets:rotate`; outbound URL guard; `providerConnections` API with test connection, cached model listing and pricing; live Providers and Settings → Pricing UI; opt-in live smoke script (not run). Gate: 300 unit/integration tests (114 provider tests behind a network guard), 283 E2E incl. a 10-step live journey; 104 screenshots reviewed. Found and fixed: SDKs silently reading host env vars (keys, base URLs), Gemini SDK on `/v1`, Anthropic SDK 1.x bearer auth, Mongoose `new` deprecation, truncated CLI stderr on `process.exit`, mobile price inputs without labels (ADR-017/018/019). Local commit `phase 4: AI Provider Connections complete`. |
| 2026-11-29 | 5 | **Phase 5 complete.** Safe template engine (paths, five filters, no code or prototype access) with typed, auto-detected variables; immutable versions with compare-and-set saves, diff and restore; render preview; playground on the selected connection (60 s, last 20 runs, cost estimate, Ajv JSON validation); list filters, duplicate, archive, JSON import/export; full editor UI with unsaved-changes guard. Gate: 352 unit/integration tests, 284 E2E incl. the P5-12 live journey; new `pnpm coverage` (all targets met). Found and fixed: spurious "Unsaved changes" when stored variable order differed from the template, prompt-list actions off-screen on phones, CodeMirror needing Range layout stubs in jsdom, load-dependent 1 s test waits (ADR-020). Local commit `phase 5: Prompt Management complete`. |
| 2026-11-29 | 6 | **Phase 6 complete.** Manual, schedule (cron/interval/once, timezone, bounds), webhook and event triggers; prompt targets with version pinning; input mapping validated against prompt variables; signed, size- and rate-limited webhooks with replaceable URL and secret; chain cycle detection; Run now with overrides; deduplicated queued runs; validated output actions; five-step wizard with live schedule preview, detail page with runs and webhook tabs (ADR-022). Gate: 411 unit/integration tests, 297 E2E incl. the P6-12 live journey, coverage targets met. Found and fixed: radio cards not clickable by pointer, missing focus ring on the date picker button, stale runs tab, misleading placeholder run actions. Local commit `phase 6: Trigger Management complete`. |
| 2026-11-29 | 7 | **Phase 7 complete.** Worker scheduler with a leased, fenced leader; index-backed due scan; compare-and-set advance (transaction when available); unique slot index; misfire policies; jitter; seconds cron; DST rules; pause/resume/edit semantics; scheduler health; Upcoming runs page (ADR-023). Gate: 450 unit/integration tests, 306 E2E incl. a live schedule fired by a real worker; coverage now also measures the worker scheduler (91.7 %). Found and fixed: edits kept the old next fire time (Phase 6 bug), invalid timezone crashing the new frequency check, partial index unused by the due query. Local commit `phase 7: Scheduling Engine complete`. |
| 2026-11-29 | 8 | **Phase 8 complete.** `packages/queue` (backend-agnostic `JobQueue`, MongoDB implementation, reusable contract suite, boundary rule); run state machine; executor interface + prompt executor; retries with jittered backoff, retry-after and dead letters; timeouts and cancel; worker/connection/trigger concurrency limits; fenced leases, heartbeats, recovery sweeper and reconciler; graceful shutdown; supervisor; outbound webhooks (SSRF guard, stable Idempotency-Key) and chaining; change-stream SSE with polling fallback; run detail timeline/attempts/deliveries with cancel and re-run; retention; 3-process and hard-kill tests; 60-minute soak (4,416 runs, report in `docs/reports/`); RELIABILITY.md; ADR-024. Fixed during the gate: an SSE race that left fast re-runs showing their old status, two racy engine tests, and tests that touched `jobs` directly. Phase 9 started. |
| 2026-11-29 | 8 | Soak re-run with kills timed mid-job: 8 lost attempts, all traced to the injected kills and re-executed as recorded attempts; report replaced. |
