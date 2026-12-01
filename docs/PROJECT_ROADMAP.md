# Aivanta — Project Roadmap

> Aivanta was built under the name TriggerX; the phases and acceptance criteria below are unchanged by the rename (2026-12-01, [REBRAND.md](REBRAND.md)).

This document is the **source of truth for scope**. Each phase lists its goal, what is in and out of scope, deliverables, and numbered acceptance criteria (`P<phase>-<nn>`). `docs/PROGRESS.md` tracks the same criterion IDs. Development rules, the architecture, the delivery guarantees and approval boundaries are in `CLAUDE.md`.

**Revision 2 (2026-11-28):** architecture corrected by the user. MongoDB Atlas + Mongoose replace PostgreSQL/Drizzle; Express 5 replaces Fastify; a modular MongoDB-backed job queue is added; Turborepo is added; the reliability model is at-least-once with deduplication and idempotency (never "exactly-once"); the data model is workspace-ready. Criteria affected by these corrections were rewritten, and P3-15, P8-17 and P8-18 were added. All other criteria are unchanged.

## Overview

```
 Foundation ─► Dashboard UI ─► Backend & Auth ─► AI Providers ─► Prompts ─► Triggers
     1              2                3                4             5           6
                                                                                │
 Deploy & QA ◄─ Monitoring & ◄─ Workflows ◄─ Browser ◄─ 24/7 Execution ◄─ Scheduling
     12          Security 11        10      Automation 9     Engine 8        Engine 7
```

| # | Phase | Depends on | Criteria |
|---|---|---|---|
| 1 | Project Foundation | — | 16 |
| 2 | Dashboard UI | 1 | 11 |
| 3 | Backend & Authentication | 2 | 15 |
| 4 | AI Provider Connections | 3 | 12 |
| 5 | Prompt Management | 4 | 12 |
| 6 | Trigger Management | 5 | 12 |
| 7 | Scheduling Engine | 6 | 13 |
| 8 | 24/7 Execution Engine | 7 | 18 |
| 9 | Browser Automation | 8 | 12 |
| 10 | Workflow Automation | 9 | 12 |
| 11 | Monitoring & Security | 10 | 13 |
| 12 | Deployment & Final QA | 11 | 14 |
| | **Total** | | **160** |

### Phase gate (applies to every phase)

A phase is **Complete** only when **all** of the following hold:

1. Every acceptance criterion has been verified, with evidence recorded in `docs/PROGRESS.md`.
2. `pnpm verify` passes: boundary check, lint (zero warnings), typecheck, unit and integration tests, build.
3. E2E tests pass (Phase 2 onward), and all earlier phases' tests still pass.
4. UI work has been checked in a real browser at 1280 px and 375 px widths.
5. No unlisted TODOs or stubs remain; README, `.env.example` files and the commands are current.
6. The phase is committed locally as `phase N: <name> complete` (approved; never pushed).

Development then continues automatically into the next phase (see `CLAUDE.md` §3.1–3.2).

---

## Phase 1 — Project Foundation

**Goal:** a working, verifiable monorepo skeleton in which web, api and worker boot independently, connect to MongoDB through one connection manager, and pass one quality gate command.

**In scope:** repository setup, workspace and Turborepo tooling, the MongoDB Atlas connection manager, Mongoose setup, index and migration tooling, the in-memory replica set for tests, env validation, minimal booting apps with health checks, test harness, `pnpm verify`, README quick start, ADR log.

**Out of scope:** UI design system (Phase 2), domain collections (Phase 3+), authentication (Phase 3), the job queue (Phase 8).

**Prerequisite from the user:** a MongoDB Atlas development database URI (see "Blockers & pending approvals" in PROGRESS.md). Everything except the Atlas connectivity checks can be built and tested without it.

**Deliverables:** root config files and `turbo.json`; `apps/web`, `apps/api`, `apps/worker`; `packages/shared`, `packages/db`, `packages/core`, `packages/config` (plus an empty `packages/queue` scaffold); `scripts/`; `README.md`; `docs/DECISIONS.md`.

### Acceptance criteria

| ID | Criterion |
|---|---|
| P1-01 | A git repository is initialized with `.gitignore` (node_modules, `.data`, `.cache`, `.pnpm-store`, `.turbo`, `.env*` except `.env.example`, `dist`, coverage, test results), `.gitattributes` (`eol=lf`), `.editorconfig` and `.nvmrc` (Node 24). |
| P1-02 | A pnpm workspace with Turborepo contains `apps/web`, `apps/api`, `apps/worker`, `packages/shared`, `packages/db`, `packages/queue`, `packages/core`, `packages/config`. The root `package.json` pins `packageManager` and sets `engines.node >= 24`. `turbo.json` defines the `build`, `lint`, `typecheck`, `test` and `dev` pipelines with correct dependencies, telemetry is disabled, and no remote cache is configured. |
| P1-03 | All tooling stays inside the project: `.npmrc` sets `store-dir=.pnpm-store`; `PLAYWRIGHT_BROWSERS_PATH` and `MONGOMS_DOWNLOAD_DIR` point into `.cache/`; the Turborepo cache lives in `.turbo/`; no global installs are needed for setup. |
| P1-04 | A shared TypeScript config (`strict`, `noUncheckedIndexedAccess`), ESLint flat config and Prettier are in place. `pnpm lint` and `pnpm typecheck` pass with zero warnings. |
| P1-05 | An automated boundary check fails when an app imports another app or a package imports an app. It runs in `pnpm verify`, and a test proves it catches a deliberate violation. |
| P1-06 | The MongoDB connection manager in `packages/db` connects using `MONGODB_URI` + `MONGODB_DB_NAME` passed in as config: one shared connection per process, configurable pool size and timeouts, `retryWrites`/`retryReads`, startup retry with bounded backoff, logged connection events, graceful close, and the URI redacted in every log and error (verified by test). `pnpm db:ping` confirms connectivity to the configured Atlas database. |
| P1-07 | `packages/db` configures Mongoose with `strict`, `strictQuery`, `sanitizeFilter`, `runValidators` on updates and `autoIndex` off outside tests. `pnpm db:indexes` syncs declared indexes. A versioned data-migration runner (`pnpm db:migrate`) records applied migrations in a `migrations` collection, and an initial migration is applied. |
| P1-08 | Each app validates its env with zod at startup. Missing or invalid values make the process exit with a readable message naming each bad key. Each app has a `.env.example`. *(Owner decision 2026-12-01, ADR-031: one root `.env.example` documents every app's settings; each app still validates its own.)* |
| P1-09 | `apps/api` runs **Express 5** with pino-http logging, a request ID on every response, the JSON error middleware, `GET /health` returning `{ status, version, db }` from a live DB check, and graceful shutdown that drains requests before closing the DB connection. |
| P1-10 | `apps/worker` boots, connects to the DB, logs a heartbeat on an interval, serves `GET /health` on `127.0.0.1:4100`, and shuts down gracefully on SIGINT/SIGTERM or an IPC `shutdown` message. |
| P1-11 | `apps/web` (React 19 + Vite + TS) renders a placeholder page showing the app name and the live API health status fetched from the configured API URL. |
| P1-12 | `pnpm dev` starts web, api and worker together through Turborepo with prefixed logs. `pnpm dev:web`, `dev:api` and `dev:worker` each start one app alone. |
| P1-13 | Vitest is configured in every workspace with at least one meaningful test each, including a DB integration test against `mongodb-memory-server` running as a **replica set** (transactions and change streams available). `pnpm test` runs them all, and no test touches Atlas. |
| P1-14 | `pnpm verify` runs the boundary check plus Turborepo lint, typecheck, test and build, and exits 0. |
| P1-15 | Fresh-clone check: after deleting `node_modules`, `.cache`, `.turbo` and build output, the README quick-start steps (including adding the Atlas URI to `.env`) bring the full stack up against the Atlas dev database with no manual fixes. |
| P1-16 | `docs/DECISIONS.md` exists with ADRs for the stack (Express 5, Mongoose, Turborepo), MongoDB Atlas as the only application database, the in-memory replica set for tests, the modular MongoDB job queue, the delivery guarantees, the workspace-ready data model and the independence rules. |

---

## Phase 2 — Dashboard UI

**Goal:** the complete visual product, with every page, a coherent design system and responsive layouts, running on realistic mock data behind a typed API client. Later phases swap the mocks for the live API without redesigning anything.

**In scope:** design tokens and themes, app shell, routing, reusable component library, every page in mock mode, the typed client and MSW mocks, a11y and responsive checks, component tests and E2E smoke tests.

**Out of scope:** real backend calls, authentication logic (Phase 3), the workflow canvas editor (Phase 10 — Phase 2 provides only the page shell and list).

**Deliverables:** `apps/web` UI, contracts for all entities in `packages/shared` (first version, refined later), MSW handlers and fixtures, screenshots in `docs/screenshots/phase-2/`.

### Acceptance criteria

| ID | Criterion |
|---|---|
| P2-01 | Design system: Tailwind CSS v4 tokens (color, spacing, radius, typography), **shadcn/ui** components (Radix-based), lucide icons, light and dark themes, and a theme toggle that persists the choice and defaults to the system setting. |
| P2-02 | App shell: collapsible sidebar (Dashboard, Runs, Triggers, Prompts, Workflows, Browser Tasks, Providers, Monitoring, Settings), top bar with user menu, breadcrumbs, React Router routing and a 404 page. |
| P2-03 | Responsive layout with no horizontal page scroll and usable navigation at 360, 768, 1280 and 1920 px widths. |
| P2-04 | Reusable components: DataTable (sort, filter, pagination, empty/loading/error states), form fields with react-hook-form + zod, Dialog, ConfirmDialog, Drawer, Tabs, Toasts, StatusBadge, CodeEditor (CodeMirror), JSON viewer, log viewer, StatCard, chart wrapper (Recharts). |
| P2-05 | A typed API client (TanStack Query) uses `packages/shared` contracts. MSW mock mode has realistic fixtures and is selected by `VITE_API_MODE=mock\|live`. |
| P2-06 | Pages built against mock data: Login, Register, Dashboard overview, Runs list + Run detail, Triggers list + editor, Prompts list + editor, Workflows list + builder shell, Browser Tasks list + editor, Providers list + connect form, Monitoring, Settings (Profile, Users, Security, Appearance), Not Found. |
| P2-07 | Every list page has search/filter, an empty state with a call to action, loading skeletons, and an error state with a retry button. |
| P2-08 | Accessibility: every interactive element is keyboard-reachable with a visible focus ring and every form field is labeled. An automated axe scan of every page reports zero serious or critical violations. |
| P2-09 | Component tests cover DataTable, form validation, ConfirmDialog and the theme toggle. A Playwright smoke test visits every route in mock mode with zero console errors. |
| P2-10 | Screenshots of every page at desktop and mobile widths, in light and dark themes, are reviewed and saved in `docs/screenshots/phase-2/`. |
| P2-11 | In the production build, routes are code-split and the initial JS bundle is ≤ 300 KB gzipped. |

---

## Phase 3 — Backend & Authentication

**Goal:** a secure, well-structured multi-user Express 5 API, on a workspace-ready data model, that the UI uses for real sign-in and user management.

**In scope:** API architecture, OpenAPI, the tenancy and identity collections, workspace-scoped repositories, authentication, sessions, CSRF, brute-force protection, RBAC, user management, audit events for identity actions, wiring the web app to the live API.

**Out of scope:** API tokens, 2FA and session-list UI (Phase 11); multi-workspace UI (post-v1); domain features (Phase 4+).

**Deliverables:** `apps/api` modules (auth, users, settings, audit), Mongoose models and indexes, workspace-scoped repository base, contracts, live login/users UI, integration and E2E tests.

### Acceptance criteria

| ID | Criterion |
|---|---|
| P3-01 | The Express 5 API is layered (routers → services → repositories). Every endpoint validates input and output with shared zod contracts through middleware, uses the uniform error envelope from the single error middleware, and returns a request ID. |
| P3-02 | An OpenAPI spec is generated from the zod schemas (`zod-to-openapi`) and served with Swagger UI at `/docs` in development only. |
| P3-03 | Mongoose models with validation and declared indexes exist for `workspaces`, `memberships`, `users`, `sessions` (TTL index on expiry), `auditEvents` and `settings`, with a unique email index on `users` and a unique `{workspaceId, userId}` index on `memberships`. |
| P3-04 | Bootstrap: the first registered user creates the default workspace and becomes its `admin`. After that, open registration is off by default (admin toggle), and admins create users directly. |
| P3-05 | Passwords are hashed with argon2id under a minimum-length policy (≥ 12 characters). Hashes and passwords are never returned in responses or written to logs (verified by test). |
| P3-06 | Login and logout use server-side sessions stored in MongoDB (opaque token stored hashed). The cookie is httpOnly, SameSite=Lax and Secure in production, with sliding expiry and an absolute maximum lifetime. Logout invalidates the session server-side. |
| P3-07 | CSRF protection covers every state-changing request. Tests prove that cross-origin and token-less requests are rejected. |
| P3-08 | Brute-force protection: login is rate-limited per IP and per account (MongoDB-backed rate-limit store, so limits hold across multiple API instances), an account is temporarily locked after 5 consecutive failures, and error messages are generic (no user enumeration). |
| P3-09 | RBAC with roles `admin`, `editor` and `viewer` (resolved from the membership in the active workspace) is enforced by route guards. An authorization-matrix test covers every endpoint × role × unauthenticated. |
| P3-10 | Admins can list, create, change the role of, disable and reset the password of users. Every user can update their own profile (name, timezone) and password. |
| P3-11 | Audit events (with `workspaceId`) are recorded for login success and failure, logout, user create/update/disable, role change and password change/reset. |
| P3-12 | CORS is restricted to the configured web origins; body size limits and security headers (`helmet`) are applied. |
| P3-13 | The web app uses the live API by default: real login, register and logout; protected routes redirect to login; session expiry is handled gracefully (redirect plus message); Profile and Users settings are wired up. |
| P3-14 | API integration tests cover every auth flow, including negative cases. E2E: register the first admin → log in → create an editor → log in as the editor → confirm admin-only pages are denied. |
| P3-15 | Workspace-ready data access: every workspace-owned model requires an indexed `workspaceId` that leads its compound and unique indexes. Repositories throw when a query lacks workspace context, and an isolation test with two workspaces proves no cross-workspace reads or writes. |

---

## Phase 4 — AI Provider Connections

**Goal:** secure, normalized access to multiple AI providers that later phases call through one interface.

**In scope:** the `packages/providers` adapter library, encrypted credentials, connection CRUD, test connection, model listing, usage and cost estimation, the Providers UI.

**Out of scope:** prompt templates (Phase 5); background execution and retries (Phase 8).

**Deliverables:** `packages/providers`, encryption utilities in `packages/core`, `providerConnections` model, API endpoints, Providers UI, adapter test suites.

### Acceptance criteria

| ID | Criterion |
|---|---|
| P4-01 | An adapter interface (`generate`, `listModels`, `testConnection`) defines a normalized request (system, messages, temperature, maxTokens, responseFormat text/JSON + JSON Schema, stop, timeout, AbortSignal) and a normalized response (text, finishReason, input/output tokens, latency, resolved model ID). |
| P4-02 | Adapters exist for OpenAI, Anthropic, Google Gemini, OpenRouter, OpenAI-compatible endpoints (custom base URL: Ollama, LM Studio, Groq, etc.) and Mock (deterministic, configurable latency and failures). |
| P4-03 | A normalized error taxonomy (`auth`, `permission`, `rate_limited` + `retryAfter`, `quota_exceeded`, `invalid_request`, `content_filtered`, `timeout`, `provider_unavailable`, `network`, `unknown`) carries a `retryable` flag, and every adapter maps its provider's errors onto it. |
| P4-04 | Credentials are encrypted with AES-256-GCM under `TRIGGERX_MASTER_KEY`, with a per-record IV and key version. Keys are never returned by the API (masked, e.g. `sk-…abcd`) and never logged. A rotation command re-encrypts all secrets. |
| P4-05 | The workspace-scoped `providerConnections` collection supports CRUD: name, type, base URL, encrypted key, default model, default parameters, enabled flag. Only admins and editors can modify connections. |
| P4-06 | A test-connection endpoint makes a minimal call (an interactive exception, 30 s timeout) and returns success with latency, or a normalized error. |
| P4-07 | Models are listed from each provider's API where it is supported, cached for 1 h, with manual model-ID entry as a fallback. |
| P4-08 | Token usage is normalized. Cost is estimated from an editable pricing table (Settings → Pricing), stored as integer micro-USD and labeled "estimate". When pricing is unknown, cost is `null`, not `0`. |
| P4-09 | Base URLs must be http(s). Private or loopback addresses are allowed only for the OpenAI-compatible type, behind an explicit admin setting (for local models such as Ollama). |
| P4-10 | The Providers UI is live: add, edit, disable and delete connections; provider-specific forms; test connection with a clear result; a model picker. |
| P4-11 | Each adapter is tested against mocked HTTP for success, structured JSON output, each error class, timeout and abort. A network guard proves that the suite makes zero real network calls. |
| P4-12 | An opt-in live smoke script (`pnpm providers:live-smoke`) exists. It requires an explicit flag and user-provided keys, and is **never run without user approval**. |

---

## Phase 5 — Prompt Management

**Goal:** reusable, versioned, safely rendered prompt templates that users can try interactively.

**In scope:** prompt and version model, safe template engine, typed variables, model and output settings, render preview, playground, JSON output validation, list management, import/export, the editor UI.

**Out of scope:** running prompts from triggers (Phases 6–8).

**Deliverables:** template engine in `packages/core`, prompt models, API, prompt editor UI, tests.

### Acceptance criteria

| ID | Criterion |
|---|---|
| P5-01 | Workspace-scoped `prompts` and immutable `promptVersions` collections (with tags and indexes for name, tags and update time) exist; prompts are archived (soft delete) rather than removed. |
| P5-02 | A safe template engine supports `{{variable}}` interpolation, dotted paths, defaults and a fixed set of filters (`upper`, `lower`, `trim`, `json`, `default`). It cannot execute code or reach prototype properties, and unknown variables are validation errors. |
| P5-03 | Variable definitions (name, type string/number/boolean/json/enum, required, default, description) are auto-detected from the template, with warnings for mismatches. |
| P5-04 | Per-prompt model settings: connection, model, temperature, max tokens, top-p, system prompt, and output format (text, markdown, or JSON with a JSON Schema). |
| P5-05 | Every save creates an immutable version with author and change note. Users can list versions, diff any two, and restore one (restoring creates a new version). |
| P5-06 | A render-preview endpoint returns the final prompt for sample variables without calling AI. |
| P5-07 | The playground runs a rendered prompt on the selected connection (interactive exception, 60 s timeout) and shows output, tokens, cost estimate and latency. The last 20 playground runs per prompt are kept. |
| P5-08 | JSON output is validated against the declared schema, and the validation result is shown. |
| P5-09 | The prompt list supports search, tag filter and sort, plus duplicate, archive/restore, and JSON import/export (single or bulk, with a schema version). |
| P5-10 | The editor UI has a highlighted template editor, variable panel, settings panel, version history with diff, a playground panel and an unsaved-changes guard. |
| P5-11 | Viewers have read-only access. Audit events are recorded for create, update, archive and restore. |
| P5-12 | Tests: template engine unit tests (including injection and prototype-pollution attempts), versioning integration tests, playground with the Mock provider. E2E: create prompt → playground run (Mock) → save version → diff → restore. |

---

## Phase 6 — Trigger Management

**Goal:** users define **when** something runs and **what** runs, with validated inputs and policies. Every firing is recorded as a deduplicated queued run.

**In scope:** trigger model and types, targets, input mapping, schedule configuration and preview, the webhook endpoint, event chaining, the manual run, run-record creation, output action configuration, the trigger UI.

**Out of scope:** the automatic schedule firing loop (Phase 7); the job queue, executing runs and delivering outputs (Phase 8). Until Phase 8, runs stay in `queued`; the Phase 8 reconciler then picks them up.

**Deliverables:** `triggers` and `runs` models with indexes, cron and validation utilities in `packages/core`, the webhook receiver, the trigger wizard UI.

### Acceptance criteria

| ID | Criterion |
|---|---|
| P6-01 | Workspace-scoped models exist for `triggers` (name, description, enabled, type, target type/id/version policy, input mapping, retry policy, timeout, concurrency policy, output actions, tags) and `runs` (status lifecycle, attempt count, idempotency key, chain depth, input snapshot, timing fields), with indexes for list, filter and dedupe queries. |
| P6-02 | Trigger types: manual; schedule (cron, fixed interval or one-time, with timezone, start/end dates and max runs); webhook; event (on success, failure or completion of another trigger). |
| P6-03 | Prompt targets are enabled with version pinning ("pinned version" or "latest"). Browser-task and workflow targets exist in the schema but are rejected by validation until Phases 9 and 10. |
| P6-04 | Cron expressions are validated, shown with a human-readable description and a preview of the next 10 fire times in the chosen timezone. Intervals below the configurable minimum (default 30 s) and one-time dates in the past are rejected. |
| P6-05 | Input mapping combines static values with templated values from the firing context (`{{payload.*}}`, `{{trigger.*}}`, `{{upstream.output}}`), validated against the target prompt's variable definitions at save time. |
| P6-06 | Webhook triggers get a unique, unguessable URL and secret, optional HMAC-SHA256 signature verification, a payload limit (default 256 KB), rate limiting and secret regeneration. They respond `202` with the run ID. |
| P6-07 | Event triggers support chaining. Cycle detection rejects configurations that would loop, and a maximum chain depth is stored on runs for runtime enforcement. |
| P6-08 | Manual "Run now" accepts optional input overrides from the UI and the API. |
| P6-09 | Every firing creates a `queued` run with a full input snapshot and an idempotency key enforced by a unique index. Duplicate deliveries with the same key (e.g. a webhook `Idempotency-Key` header) return the existing run instead of creating a second one. |
| P6-10 | Output actions (store; outbound webhook with URL, headers and body template; chain) are configured and validated. Delivery happens in Phase 8. |
| P6-11 | Trigger UI: a creation wizard (type → target → inputs → policies → review), enable/disable toggle, duplicate, delete with confirmation (history kept), a runs tab, and the webhook URL with a copyable example `curl`. |
| P6-12 | RBAC and audit events apply to all trigger actions. Tests cover cron, mapping and cycle validation (unit); webhook auth, HMAC, size limits, rate limits and idempotency (integration); and creating every trigger type (E2E). |

---

## Phase 7 — Scheduling Engine

**Goal:** schedules fire at the right moment in the right timezone with **no duplicate runs per scheduled slot**, even with several workers running and after downtime. Firing is at-least-once; deduplication makes the outcome single.

**In scope:** the scheduler module in the worker, leader election, idempotent run creation and compare-and-set advance, slot deduplication, DST handling, misfire policies, jitter, pause/resume, scheduler health, the upcoming-fires UI.

**Out of scope:** executing the created runs (Phase 8).

**Deliverables:** `apps/worker` scheduler, `locks` and `schedulerState` models, schedule math in `packages/core`, scheduler tests with a fake clock, upcoming-fires UI.

### Acceptance criteria

| ID | Criterion |
|---|---|
| P7-01 | The scheduler runs in the worker with a single active leader, elected through a lease document in the `locks` collection (atomic `findOneAndUpdate`, expiry, fencing token). A standby takes over within 15 s of leader loss, and a deposed leader's writes are rejected. |
| P7-02 | Each schedule trigger stores `nextFireAt`. On each tick (default 1 s) the scheduler finds due triggers through an index-backed query (no `COLLSCAN`, verified by `explain()`), creates the run idempotently, and advances `nextFireAt` with a compare-and-set on its previous value. A transaction is used where available, and the result stays correct without one. |
| P7-03 | No duplicate runs per slot: a unique index on `{workspaceId, triggerId, scheduledFor}` deduplicates every fire attempt. Proven by a test with 3 concurrent scheduler instances **and** injected crashes between run creation and the `nextFireAt` advance: every slot gets exactly one run and none are skipped. |
| P7-04 | Timezone and DST are handled correctly. Tests cover spring-forward (non-existent time) and fall-back (repeated time) in at least two timezones. The behavior is documented: a skipped time fires once at the next valid instant, and a repeated time fires once. |
| P7-05 | Each trigger has a misfire policy for missed fires after downtime: `skip`, `fire_once` (default) or `catch_up` (capped, default 10). Misfires are recorded. |
| P7-06 | Supports cron (5 fields, plus an optional seconds field), fixed interval and one-time schedules, with start date, end date and max runs. Exhausted schedules are completed or disabled automatically. |
| P7-07 | Optional per-trigger jitter (0–N s) spreads load, and is deterministic under test (injected clock and RNG). |
| P7-08 | Pausing stops firing immediately. Resuming recalculates `nextFireAt` from now, with no backlog burst unless the misfire policy calls for one. |
| P7-09 | Editing a schedule recalculates `nextFireAt` atomically. Disabling or deleting a trigger prevents any further fires. |
| P7-10 | Accuracy: in an integration test of ≥ 100 fires under normal load, every run is created within 2 s of its scheduled time. |
| P7-11 | Scheduler health (leader ID, last tick, lag) is exposed through the worker `/health` endpoint and the `schedulerState` collection, for display in the UI. |
| P7-12 | UI: an upcoming-fires view for the next 7 days across all triggers, per-trigger schedule state (next fire, last fire, misfires) and pause/resume controls. |
| P7-13 | Tests: fake-clock unit tests, plus integration tests for concurrent schedulers, crash-between-steps, restart/misfire behavior and leader failover. |

---

## Phase 8 — 24/7 Execution Engine

**Goal:** queued runs execute reliably and continuously with **at-least-once** delivery, idempotency, retries, timeouts, limits, crash recovery and live visibility, through a modular queue that could later be backed by Redis/BullMQ.

**In scope:** the `JobQueue` interface and MongoDB implementation, the job consumer, run state machine, executor interface and prompt executor, retries, timeouts and cancellation, concurrency and rate limits, leases and recovery, the run/job reconciler, graceful shutdown, the supervisor, outbound webhooks and chaining, live updates over change streams and SSE, the run detail UI, retention, concurrency/crash/soak tests, `docs/RELIABILITY.md`.

**Out of scope:** browser and workflow executors (Phases 9–10, which plug into the same interface); a Redis/BullMQ implementation (approval required, only if a real need appears); OS service installation (approval required, Phase 12 documentation only).

**Deliverables:** `packages/queue` (interface, MongoDB implementation, contract test suite), `apps/worker` consumer and executors, `runAttempts` / `runLogs` / `deliveries` / `workers` models, SSE endpoints in `apps/api`, `scripts/supervise`, `scripts/soak`, `docs/RELIABILITY.md`, `docs/reports/phase-8-soak.md`.

### Acceptance criteria

| ID | Criterion |
|---|---|
| P8-01 | The MongoDB job queue claims jobs atomically with `findOneAndUpdate` (filter on status and `availableAt`, sorted by priority then `availableAt`), using an index-backed claim query (no `COLLSCAN`, verified by `explain()`). Wake-ups come from change streams with a polling fallback, and the fallback alone is tested to be sufficient. |
| P8-02 | The run state machine is `queued → running → succeeded \| failed \| timed_out \| cancelled`, with `retry_scheduled → queued`. Invalid transitions are rejected (unit tested). |
| P8-03 | A pluggable executor interface exists per target type. The prompt executor resolves the version, renders inputs, calls the provider, validates output, and stores the result, usage and cost. |
| P8-04 | Retries follow a per-trigger policy (max attempts, exponential backoff with jitter, max delay), honor provider `retryAfter`, and fail non-retryable errors immediately. Every attempt is recorded, and exhausted jobs move to a dead-letter state visible in the UI. |
| P8-05 | Per-run timeouts are enforced with AbortController. Cancelling from the UI stops a running run within 5 s; a queued run is cancelled immediately. |
| P8-06 | Concurrency controls work across multiple workers: a worker-wide maximum, per-provider-connection limits (requests/min and concurrent requests), and a per-trigger policy (`allow`, `skip_if_running`, `queue`). |
| P8-07 | Each claimed job carries a lease (expiry plus a unique lease token) renewed by heartbeat, and workers register in a `workers` collection. Completion and heartbeats must present the current lease token, so a stale worker's late result is rejected. A job whose lease expires (crashed or stalled worker) is recovered within 60 s: retried if attempts remain, otherwise failed with reason `worker_lost`. |
| P8-08 | Graceful shutdown on SIGINT, SIGTERM or IPC stop: the worker stops claiming, finishes in-flight runs within the grace period (default 30 s), then releases leases. |
| P8-09 | `pnpm worker:supervise` restarts the worker after a crash (with backoff), recycles it when memory passes a threshold, and logs restart reasons. It installs no OS service. |
| P8-10 | Post-run actions: outbound webhook delivery with retries, the SSRF guard and a stable `Idempotency-Key` header per run and action, plus event-trigger chaining with depth enforcement and deduplicated chained-run creation. Every delivery attempt is recorded. |
| P8-11 | Live updates: the API watches run changes through MongoDB change streams (with a polling fallback), streams them over SSE (run list and single run), and the UI updates both without a page refresh. |
| P8-12 | The run detail UI shows the status timeline, attempts (including re-executions after recovery), rendered input, output (text/JSON), logs, tokens, cost, duration, and the error with its category. Actions: cancel and re-run. |
| P8-13 | Retention: run logs and payloads older than a configured age (default 30 days) are removed with TTL indexes or batched cleanup, keeping run summary documents, without blocking the database. |
| P8-14 | Concurrent workers: with ≥ 3 worker processes over ≥ 500 runs, no job is ever held by two valid leases at once, every run reaches a terminal state, no run is created twice for the same idempotency key, and any run that executed more than once is recorded as additional attempts (integration test). |
| P8-15 | Crash recovery: hard-killing a worker mid-job leads to lease-expiry recovery per policy. No run stays stuck in `running`, the re-execution is recorded as a new attempt, and the stale worker cannot overwrite the result (automated test). |
| P8-16 | Soak test: ≥ 60 minutes of continuous operation against the in-memory replica set with the Mock provider (mixed schedules, webhooks, failures, timeouts and periodic injected worker kills), ≥ 3,000 runs. Results: zero lost runs, zero stuck runs, zero duplicate runs per idempotency key, every re-execution accounted for as an attempt and linked to an injected fault, and worker RSS growth < 20 % after warm-up. The report is saved to `docs/reports/phase-8-soak.md`. |
| P8-17 | Modular queue: `packages/queue` exports a backend-agnostic `JobQueue` interface (enqueue with idempotency key and delay, claim, extend lease, complete, fail/retry, cancel, recover expired, stats). The MongoDB implementation passes a reusable contract test suite, and no code outside the package touches the `jobs` collection (enforced by the boundary check). An ADR describes how a BullMQ implementation would plug in. |
| P8-18 | `docs/RELIABILITY.md` documents the delivery guarantees from `CLAUDE.md` §2.6 for users: deduplicated run creation, at-least-once job execution, and no exactly-once guarantee for external actions (AI calls, webhooks, HTTP, email, browser). UI copy (help text and run detail) matches it and nowhere claims "exactly-once". |

---

## Phase 9 — Browser Automation

**Goal:** users define browser tasks that run headless on any trigger, extract data (optionally with AI), and leave inspectable artifacts.

**In scope:** project-local Playwright, the task model and versions, step types, the browser executor and pool, artifacts, session profiles, the secrets vault, network safety, test runs, the task editor UI, fixture-site tests.

**Out of scope:** multi-step orchestration across tasks (Phase 10); running against real third-party sites (approval required).

**Deliverables:** browser executor in `apps/worker`, `browserTasks` / `browserTaskVersions` / `browserSessions` / `secrets` / `artifacts` models, storage abstraction, editor UI, the fixture website in `tests/e2e/fixtures/`.

### Acceptance criteria

| ID | Criterion |
|---|---|
| P9-01 | Playwright Chromium installs to `.cache/ms-playwright` with a project install script; nothing is written to the user profile. |
| P9-02 | Workspace-scoped `browserTasks` and immutable versions store the start URL, steps, variables, viewport, timeouts, allowed domains and an optional session profile. |
| P9-03 | Step types: `goto`, `click`, `fill`, `select`, `check`, `press`, `hover`, `wait_for` (selector/URL/time/network idle), `scroll`, `extract` (text/attribute/HTML/table → rows/list), `screenshot` (page/element), `assert`, `set_variable`, bounded `for_each_element`, and `ai_extract` (page content → prompt → validated JSON). |
| P9-04 | Selectors can be CSS, text or role-based, with a per-step timeout and optional retry. A failure reports the step index, selector, error and a screenshot. |
| P9-05 | Browser runs use a dedicated queue lane with its own concurrency (default 2) and an isolated context per run. Browser processes are pooled and recycled after N runs or past a memory threshold, and a hard timeout kills a stuck context. |
| P9-06 | Artifacts (screenshots, optional HTML snapshots, extracted data) go through a storage abstraction (local `.data/artifacts` now, S3-ready interface; metadata in the `artifacts` collection), are served only through authenticated API endpoints, and are covered by retention. |
| P9-07 | Session profiles store browser state (cookies, localStorage) encrypted at rest and reusable across runs. They are created by importing state or by a local headed "capture login" flow in which the user signs in manually. |
| P9-08 | A secrets vault lets steps reference `{{secrets.NAME}}`. Values are encrypted at rest and masked in logs and step records. |
| P9-09 | Network safety: the SSRF guard blocks private, loopback, link-local and metadata addresses (unless an admin allowlists them), per-task domain allowlists apply to navigation and requests, and downloads are blocked by default. |
| P9-10 | A test run from the UI (the whole task or up to step N) shows step-by-step results with screenshots. |
| P9-11 | The UI has a task editor (step list with drag reorder, per-step forms, variables) and a run view with a step timeline and screenshot gallery. Triggers can now target browser tasks. |
| P9-12 | E2E tests run against the local fixture site (forms, login, tables, pagination, dynamic and slow content, failure cases), alongside SSRF tests. No external sites are used. |

---

## Phase 10 — Workflow Automation

**Goal:** users visually compose multi-step automations that combine AI, browser, HTTP and logic, and that survive crashes.

**In scope:** the workflow model and versions, node types, data passing, graph validation, the checkpointed engine, error handling, long delays, the React Flow builder, live run overlay, templates, trigger integration.

**Out of scope:** alerting on workflow health (Phase 11).

**Deliverables:** workflow engine in `apps/worker`, `workflows` / `workflowVersions` / `runSteps` models, expression and template utilities in `packages/core`, builder UI, starter templates.

### Acceptance criteria

| ID | Criterion |
|---|---|
| P10-01 | Workspace-scoped `workflows` and immutable `workflowVersions` store the graph (nodes, edges, settings). Workflow runs are `runs` with per-node `runSteps`. |
| P10-02 | Node types: start (trigger input), prompt, browser task, HTTP request, transform (safe expression/template), condition (if/else), switch, for-each (bounded), parallel split + join (all/any), delay, set variable, notify (outbound webhook; email through user-configured SMTP), end/output. |
| P10-03 | Data passing: node outputs are addressable as `{{steps.<id>.output…}}`, alongside `{{input…}}` and `{{vars…}}`. References are validated at save time. |
| P10-04 | Graph validation requires a single start node, no cycles except through loop nodes, reachable nodes, required configuration and resolvable references. Errors are shown on the canvas. |
| P10-05 | Checkpointed execution: each completed step's result is persisted before the workflow advances. After a worker crash, the workflow resumes from the last checkpoint and completed steps are not re-run. The step that was in progress may run again (at-least-once), so side-effecting steps send stable idempotency keys and are flagged in the UI. |
| P10-06 | Per-node retry policy, timeout, continue-on-error and an `on_error` branch are available. A workflow-level timeout and cancellation stop in-flight steps. |
| P10-07 | Long delays (minutes to days) do not hold a worker slot: the workflow parks with `resumeAt` and is re-enqueued as a delayed job. |
| P10-08 | The visual builder (React Flow) supports add, drag, connect and delete nodes; a config side panel; auto-layout; zoom and minimap; undo/redo; copy/paste; keyboard shortcuts; and an unsaved-changes guard. |
| P10-09 | A test run from the builder takes sample input. The run view overlays per-node status, duration, inputs and outputs on the graph, updated live over SSE. |
| P10-10 | Versioning, duplicate and JSON import/export are supported, with ≥ 3 starter templates (e.g. scheduled browser scrape → AI summary → webhook; webhook → AI classify → branch → notify; list → for-each → AI enrich → HTTP POST). |
| P10-11 | Triggers can target workflows. HTTP and notify nodes use the SSRF guard, and RBAC and audit events apply. |
| P10-12 | Engine tests cover every node type, branching, loop limits, parallel joins, error branches, cancellation and crash-resume (including a crash mid-step with ≥ 2 concurrent workers). E2E: build a workflow in the UI, run it, and verify its outputs. |

---

## Phase 11 — Monitoring & Security

**Goal:** operators can see system health at a glance and are alerted to problems, and the platform is hardened against common attacks.

**In scope:** metrics dashboard, Prometheus metrics, alerting and channels, audit log UI, API tokens, session management and TOTP, hardening, secret redaction, authorization matrix, dependency and code security, backup and restore, health and readiness checks, `docs/SECURITY.md`.

**Out of scope:** external APM/SaaS monitoring integrations (possible later, with approval).

**Deliverables:** monitoring UI, alert evaluator in the worker, `alertRules` / `notificationChannels` / `notifications` / `apiTokens` models, security tests, backup scripts, `docs/SECURITY.md`.

### Acceptance criteria

| ID | Criterion |
|---|---|
| P11-01 | The monitoring dashboard shows runs over time by status, success rate, p50/p95 duration, tokens and cost by provider/model/trigger, top failing triggers, queue depth and age, re-execution count, worker fleet status and scheduler lag, all with a time-range filter. |
| P11-02 | The API and worker expose Prometheus-format `/metrics`, bound to localhost or protected by a token. |
| P11-03 | The worker evaluates alert rules: consecutive trigger failures ≥ N, failure rate over a window, worker offline, scheduler lag, queue backlog, dead-lettered jobs, provider auth errors and daily cost over budget. Alerts are deduplicated and send recovery notices. |
| P11-04 | Notification channels: an in-app notification center, outbound webhooks (Slack/Discord-compatible payloads) and email via user-configured SMTP. External test sends happen only when the user acts. |
| P11-05 | The audit log UI filters by actor, action, resource and date and exports CSV. Auditing covers auth, user, definition, run, secret and setting actions. |
| P11-06 | Personal API tokens are scoped, stored hashed, expiring and revocable, and documented for programmatic use. |
| P11-07 | Users can list and revoke their active sessions. Optional TOTP 2FA comes with recovery codes, and admins can require 2FA. |
| P11-08 | Hardening: CSP for the web app, security headers on every response, rate limits on all auth and public endpoints, request size limits everywhere, NoSQL-injection tests (`$`-operator payloads in bodies, queries and webhook payloads), and one SSRF guard on every outbound call. The guard is tested against bypass attempts (DNS rebinding, IPv6, decimal/octal IPs, redirects). |
| P11-09 | Secret values and known patterns (including MongoDB URIs) are redacted from logs, run logs and errors. Master-key rotation is tested, and an automated scan confirms that no API response contains secret material. |
| P11-10 | The authorization-matrix test is generated from the Express route registry, so it covers every endpoint × role × unauthenticated and no new route can be missed. |
| P11-11 | `pnpm audit` reports no high or critical issues (or documents each exception), a repository secret scan is clean, and `docs/SECURITY.md` contains the threat model, controls and secure-configuration guide (including Atlas network access, database-user least privilege and TLS). |
| P11-12 | Backup and restore: a driver-based export/import script (EJSON per collection, preserving indexes) plus artifact backup, tested by restoring into a fresh in-memory database and comparing document counts and checksums. Atlas-native backup options are documented. |
| P11-13 | The API and worker serve `/health` (liveness) and `/ready` (readiness: MongoDB connection state, migrations current, indexes in sync, worker heartbeat freshness). |

---

## Phase 12 — Deployment & Final QA

**Goal:** a release-ready, documented, fully tested v1.0.0 that can be deployed with confidence. **Actual deployment happens only after the user approves the target, provider and costs**; until then this phase ends at "deployment-ready".

**In scope:** production builds and configuration, container and non-container packaging, migration, index and bootstrap commands, the CI definition, complete documentation, full regression, cross-browser, soak, performance, accessibility and security QA, the QA report, a local release tag.

**Out of scope without approval:** deploying, buying hosting, domains or Atlas tiers, pushing to remotes, installing Docker or system services.

**Deliverables:** Dockerfiles + `docker-compose.yml`, PM2 / Windows-service guide, `.github/workflows/ci.yml` (local only), `docs/USER_GUIDE.md`, `docs/DEPLOYMENT.md`, `docs/OPERATIONS.md`, OpenAPI export, `docs/reports/final-soak.md`, `docs/reports/QA_REPORT.md`, git tag `v1.0.0`.

### Acceptance criteria

| ID | Criterion |
|---|---|
| P12-01 | Every app has a production build and start command. Production env templates document every setting, and startup config validation fails fast. |
| P12-02 | Dockerfiles exist for the api, the worker (Playwright-ready base) and the web app (static server), plus a `docker-compose.yml` with healthchecks and volumes that connects to MongoDB Atlas through env (no database container). They are built and tested locally if Docker is available; installing Docker requires user approval, so otherwise this is recorded as pending verification. |
| P12-03 | A non-container deployment guide covers PM2 and a Windows service. The guide is written, but nothing is installed. |
| P12-04 | Separate, idempotent `db:migrate` and `db:indexes` commands are safe to run on every deploy, and an admin bootstrap command creates the default workspace and first user. |
| P12-05 | A CI pipeline definition (install → verify → E2E, using the in-memory replica set) is committed locally and not pushed. |
| P12-06 | Documentation: README quick start, `USER_GUIDE.md`, `DEPLOYMENT.md` (single VPS with Docker Compose, Windows host, MongoDB Atlas production setup: cluster, users, network access, backups), `OPERATIONS.md` (backup/restore, upgrades, key rotation, scaling workers, troubleshooting, delivery guarantees) and an exported OpenAPI reference. |
| P12-07 | Full regression on the production build: `pnpm verify` and the full E2E suite pass, and E2E covers all 7 core user journeys from `CLAUDE.md`. |
| P12-08 | The UI E2E suite passes on Chromium, Firefox and WebKit. |
| P12-09 | Final soak: ≥ 4 hours on the production build with every trigger type plus browser and workflow runs and injected worker crashes, with zero lost runs, zero stuck runs, zero duplicate runs per idempotency key, every re-execution accounted for as an attempt, and stable memory. The report is saved to `docs/reports/final-soak.md`. Which database it runs against is decided before Phase 12 (see open decisions). |
| P12-10 | Performance budgets: API p95 < 150 ms for CRUD/list endpoints at 50 concurrent virtual users (each pausing about 1 s between requests, the usual load-test model; decided by the owner 2026-11-30, D6 — the no-pause saturation throughput is reported as capacity data), measured against a local replica set to isolate application performance, with p95 against the Atlas dev database also recorded for reference; dashboard LCP < 2.5 s on the production build; initial JS ≤ 300 KB gzipped. |
| P12-11 | Final accessibility audit: axe reports zero serious or critical issues on every page, and every core journey is completed by keyboard only. |
| P12-12 | Final security review: every Phase 11 control is re-verified, no P0/P1 bugs remain open, and known issues are listed. |
| P12-13 | `docs/reports/QA_REPORT.md` summarizes results, metrics and known limitations, and the release is tagged `v1.0.0` locally. |
| P12-14 | A deployment handoff checklist (target options, costs, required accounts, Atlas production configuration, step-by-step plan) is presented to the user. **Deployment is executed only after explicit user approval.** |
