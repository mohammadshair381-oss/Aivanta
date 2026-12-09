# Architecture Decision Records

Format: context → decision → consequences. Newest last. Changing an accepted decision needs user approval (CLAUDE.md §2.1, §3.2).

---

## ADR-001 — Monorepo with pnpm workspaces + Turborepo, everything kept inside the project

**Status:** Accepted (2026-11-28, user-approved stack)

**Context.** Three independent apps (web, api, worker) share contracts and domain logic. The user requires that all work stays inside `D:\Projects\TriggerX`.

**Decision.** pnpm 10 workspaces (`apps/*`, `packages/*`) with Turborepo 2 for task orchestration and local caching. `.npmrc` keeps the pnpm store, cache and state in `.pnpm-store/` and `.cache/`. Turborepo runs through `scripts/turbo.mjs`, which disables telemetry and update checks and points `MONGOMS_DOWNLOAD_DIR` / `PLAYWRIGHT_BROWSERS_PATH` into `.cache/`. No remote cache. The `dev` task passes app variables through (Turborepo's strict env mode otherwise filters them).

**Consequences.** Fresh setup needs only Node 24 + pnpm. Caches are large (MongoDB test binary ~770 MB, Chromium) but stay in gitignored folders.

## ADR-002 — TypeScript 6.0, source-exported internal packages, tsup-bundled apps

**Status:** Accepted (2026-11-28)

**Context.** TypeScript 7 (native compiler) is the newest release, but `typescript-eslint` 8.74 supports TypeScript `>=4.8.4 <6.1.0`.

**Decision.** Pin TypeScript 6.0.3. Workspace packages export their TypeScript source directly (`"exports": "./src/index.ts"`), so there is no package build step; Vite, Vitest and tsx consume the source. The api and worker are bundled with tsup (esbuild) for production, inlining `@triggerx/*` packages and keeping third-party dependencies external. Module resolution is `Bundler`; `strict` + `noUncheckedIndexedAccess` + `verbatimModuleSyntax`.

**Consequences.** Fast iteration, one source of truth per package. Revisit TypeScript 7 once typescript-eslint supports it.

## ADR-003 — Express 5 for the API

**Status:** Accepted (2026-11-28, user decision; replaces the earlier Fastify proposal)

**Decision.** Express 5 with `pino-http` (request IDs via `genReqId`, echoed as `X-Request-Id`), `cors` restricted to configured origins, `express.json` with a 1 MB limit, and one error middleware producing the envelope `{ error: { code, message, details?, requestId } }`. Express 5's native async error propagation is relied on; internal details are exposed only in development. `createApp()` is pure (dependencies injected) so tests use supertest without a network listener.

## ADR-004 — MongoDB Atlas as the only application database, via an isolated Mongoose instance

**Status:** Accepted (2026-11-28, user decision; PostgreSQL/Drizzle removed)

**Decision.** `packages/db` creates a dedicated `new mongoose.Mongoose()` per process (no global-singleton side effects) with `strictQuery`, `sanitizeFilter` (NoSQL operator-injection defense), `runValidators`, `autoCreate: false`, `bufferCommands: false` (fail fast instead of hanging) and `autoIndex` off outside tests. One connection per process with configurable pool/timeouts, `retryWrites`/`retryReads`, bounded startup retry with exponential backoff, logged connection events, and credentials redacted from every log line and error. Config is passed in; packages never read `process.env` (the `db:*` CLI entry points are the only exception).

**Consequences.** The live Atlas checks wait for the user's dev `MONGODB_URI` (decision D2, deferred). Everything else is verified against a real MongoDB 8.0 replica set (ADR-005).

## ADR-005 — Automated tests use mongodb-memory-server as a replica set (MongoDB 8.0.34)

**Status:** Accepted (2026-11-28, user decision D1)

**Decision.** `mongodb-memory-server-core` (no install script) starts a single-node **replica set**, so transactions and change streams behave like Atlas. The version is pinned to 8.0.34 to match Atlas's 8.0 line. Binaries live in `.cache/mongodb-binaries`, data files in `.cache/mongodb-data` (stale folders from killed runs are swept automatically). Each package's Vitest global setup starts one replica set; each test file uses its own uniquely named database. Tests never touch Atlas.

## ADR-006 — Modular MongoDB-backed job queue

**Status:** Accepted (2026-11-28, user decision); implemented in Phase 8

**Decision.** `packages/queue` owns the `jobs` collection behind a backend-agnostic `JobQueue` interface (enqueue with idempotency key, atomic claim, lease extension, complete/fail/retry, cancel, recover). `runs` is the domain record and `jobs` the delivery mechanism; jobs are enqueued idempotently with `jobId = runId`, and a reconciler re-enqueues queued runs with no live job. No other package may touch `jobs` — enforced by the boundary checker (ADR-009). Redis + BullMQ can be added later as another implementation, only with approval and a demonstrated need.

## ADR-007 — Delivery guarantees: deduplicated run creation, at-least-once execution

**Status:** Accepted (2026-11-28, user decision)

**Decision.** Never claim "exactly-once". Run creation is deduplicated by unique indexes on idempotency keys; job execution is at-least-once with fenced leases; external actions (AI calls, webhooks, HTTP, email, browser) have no exactly-once guarantee and are mitigated with idempotency keys and recorded attempts. Full table in CLAUDE.md §2.6; user-facing documentation arrives in Phase 8 (`docs/RELIABILITY.md`).

## ADR-008 — Workspace-ready data model

**Status:** Accepted (2026-11-28, user decision)

**Decision.** v1 ships one shared workspace, but every workspace-owned document carries an indexed `workspaceId` that leads every compound/unique index; roles live in `memberships`; repositories refuse queries without workspace context. Implemented from Phase 3 (P3-15).

## ADR-009 — Independence rules enforced by an automated boundary checker

**Status:** Accepted (2026-11-28)

**Decision.** `packages/config/boundaries` scans every workspace's `package.json` and source imports (static, re-export, dynamic, `require`) and fails `pnpm verify` when an app imports/depends on another app, a package imports an app, a workspace reaches into another via a relative path, or code outside `@triggerx/queue` references the `jobs` collection. Fixture trees prove each rule catches deliberate violations.

## ADR-010 — Explicit index management and claim-based migrations

**Status:** Accepted (2026-11-28)

**Decision.** Indexes are declared on Mongoose schemas and applied with `pnpm db:indexes` (idempotent `createIndexes`); extraneous indexes are reported and dropped only with `--prune` (approval required on Atlas). Data migrations are append-only TypeScript modules applied by `pnpm db:migrate`; each is claimed by inserting a `running` record keyed by its id, so concurrent runners cannot apply the same migration twice. Failed migrations are retried on the next run; a migration stuck in `running` (crashed runner) stops the runner for manual inspection rather than being re-run blindly.

## ADR-011 — Fail-fast env validation and redacted structured logging

**Status:** Accepted (2026-11-28)

**Decision.** Each app validates its env with zod via `parseEnv` (`@triggerx/core`); empty values count as unset, and every bad key is reported in one readable message before the process exits with code 1. The web app validates `VITE_*` variables both in `vite.config.ts` and at runtime. Logging uses pino (`@triggerx/core/logger`) with redaction paths for passwords, tokens, API keys, cookies and URIs, plus a message hook and error serializer that strip credentials from any connection string.

## ADR-012 — DB-backed test suites use Vitest's `threads` pool; tests wait on conditions, not sleeps

**Status:** Accepted (2026-11-28)

**Context.** During the Phase 1 fresh-clone check, running the db, api and worker suites in parallel (as `pnpm verify` does) intermittently crashed a Vitest `forks` worker natively on Windows (exit code `0xC0000409`, no V8 fatal-error report). Bisection showed: (1) streaming a multi-megabyte body into an in-process server that rejects it mid-upload made the crash frequent (~1 in 5 runs); with that test isolated the rate fell to ~1 in 16, now in an unrelated file (`runner.test.ts`). A stress test of the real API process with 1,600 oversized requests from a separate client process never crashed — the product is unaffected; the hazard is the test harness. Separately, several assertions relied on fixed sleeps and failed under heavy parallel load.

**Decision.** `packages/db`, `apps/api` and `apps/worker` run Vitest with `pool: 'threads'` (no per-worker named-pipe IPC). Oversized-payload behaviour is tested in-process with a small configurable limit, and the real 1 MB default is verified against a separate API process. Time-dependent tests wait for conditions (`vi.waitFor`, explicit "request received" signals) instead of fixed sleeps, and concurrency tests assert invariants that hold under every interleaving. Tests that spawn app processes build the child environment with `childProcessEnv()` (`@triggerx/db/testing`): the full parent environment minus TriggerX variables. Inside worker threads `process.env` is a case-sensitive copy, and Git Bash spells `SYSTEMROOT` differently from PowerShell; a child started without it aborts on Windows (exit 134).

**Root cause of the native crash.** Switching to `threads` removed the IPC hypothesis but not the crash (now taking down the Vitest process). On the installed **Node 24.15.0** the crash hit ~10% of runs whether suites ran in parallel (3/25) or one package at a time (2/20). On a checksum-verified **Node 24.22.3** in `.cache/node`: 0/25 parallel and 0/20 serial. Conclusion: a Node 24.15 runtime bug on Windows, fixed in later 24.x releases. Remedy: ADR-013.

**Consequences.** New tests must follow the rules above (CLAUDE.md §3.4: flaky tests are bugs).

## ADR-013 — Pinned project-local Node runtime on affected Windows hosts

**Status:** Accepted (2026-11-28) — interim until the system Node is upgraded (PROGRESS.md D5, needs user approval)

**Context.** ADR-012 showed Node 24.15 crashes natively under the project's test load on Windows, and 24.22.3 does not. Upgrading the system Node is a system-wide install, which requires user approval; the phase gate must be reliable now.

**Decision.** `scripts/turbo.mjs` (used by `dev`, `build`, `lint`, `typecheck`, `test`, and thus `verify`) checks the host: on Windows x64 with Node 24.x older than 24.22 it downloads Node 24.22.3 once into `.cache/node` (SHA-256 pinned in `scripts/node-runtime.mjs`, extracted with Windows' built-in `tar.exe`), prepends it to `PATH` and runs Turborepo and all tasks on it, printing a notice. Other hosts are unaffected. This stays within the approved stack (Node 24 LTS) and inside the project folder, like the MongoDB test binaries and Playwright browsers.

**Consequences.** Reliable gate without system changes. Once the system Node is ≥ 24.22 the pinned runtime is no longer used and `.cache/node` can be deleted. Production deployment (Phase 12) must specify Node ≥ 24.22.


## ADR-014 — Dashboard mock mode: MSW handlers resolved in-page, no service worker

**Status:** Accepted (2026-11-28)

**Context.** Phase 2 builds the whole UI against mock data (`VITE_API_MODE=mock`) using MSW handlers that implement the shared REST contracts. MSW's service worker routes *every* same-origin request (JS chunks, fonts) through a main-thread round trip; E2E traces showed 8–10 s per route chunk under CPU load, leaving pages blank on first visit.

**Decision.** Mock mode wraps `window.fetch`: requests to the API origin are answered by `getResponse(handlers, request)` (MSW's documented utility); everything else goes straight to the network. No service worker is registered, and the mock module is lazy-loaded only in mock mode. The same handlers serve Vitest through `msw/node`. A session flag (`triggerx:mock-scenario` = `error` | `empty` | `slow`) drives the E2E state tests.

**Consequences.** Mock mode is fast and deterministic, and leaves no stale service-worker registrations in developers' browsers. Mocked requests do not appear in the browser's Network panel. From Phase 3 the default is the live API; mock mode stays available for UI work and E2E state tests.

## ADR-015 — Authentication: server-side sessions, synchronizer-token CSRF, Mongo-backed abuse limits

**Status:** Accepted (2026-11-28)

**Decision.**
- **Sessions:** 256-bit random opaque token in an httpOnly, SameSite=Lax cookie (`__Host-` prefixed and Secure when `COOKIE_SECURE`); only its SHA-256 hash is stored. Sliding idle expiry (refreshed at most once a minute) capped by an absolute lifetime; a TTL index removes expired sessions. Every request re-reads the user and membership, so disabling a user or changing a role takes effect immediately.
- **Passwords:** argon2id at the OWASP baseline (19 MiB, t=2, p=1), minimum 12 characters; unknown accounts are checked against a dummy hash so timing does not reveal whether an email exists.
- **CSRF:** state-changing requests must come from an allowed `Origin` (or no cross-site `Sec-Fetch-Site`), and cookie-authenticated ones must echo the session's CSRF token in `X-CSRF-Token`. The token is returned by `/api/auth/me` and sign-in, held in memory by the SPA, and stored in the session document (useless without the hashed session token).
- **Abuse limits:** per-IP limits (`express-rate-limit` with a MongoDB store, so they hold across instances) for all API calls and, more tightly, for sign-in/sign-up/password change. Per-account lockout after 5 consecutive failures for 15 minutes — applied to unknown emails too, with one generic error message, so neither responses nor lockouts reveal which accounts exist.
- **Authorization:** a declarative route registry (`apps/api/src/http/route.ts`) carries each route's access level (`public` / `authenticated` / roles); the same table drives routing, validation, response shaping (responses are parsed by their contract, which strips unknown fields), OpenAPI and a generated authorization-matrix test.
- **Bootstrap:** the first registration creates the default workspace, user and admin membership in one transaction; a unique workspace slug makes concurrent bootstraps safe. Registration is then closed unless an admin opens it (new members join as viewers). The workspace always keeps at least one active admin.

**Consequences.** API tokens, session listing/revocation UI and TOTP arrive in Phase 11 on top of the same session model.

## ADR-016 — E2E runs mock and live projects with bounded parallelism

**Status:** Accepted (2026-11-28)

**Decision.** Playwright has two kinds of projects: `desktop`/`mobile` against a mock-mode production build (every page and state) and `live` against the real stack — in-memory replica set, the real API process and a live-mode build — started by a global setup only when the live project runs. Both `vite preview` servers pass `--bypass-lock` (Vite 8 allows one preview per project by default). Workers are capped at 4 (`PLAYWRIGHT_WORKERS` overrides): with 6 workers free memory on the 8 GB dev machine fell to 0.09 GB and paging stalled a static request for 27 s; with 4 it stays ≥ 0.58 GB.

## ADR-017 — Provider adapters: official SDKs behind one normalized interface, with environment isolation

**Status:** Accepted (2026-11-28)

**Context.** Phase 4 needs OpenAI, Anthropic, Google Gemini, OpenRouter, any OpenAI-compatible endpoint and a deterministic Mock behind one interface that later phases (playground, executor, browser AI steps) call without provider-specific code.

**Decision.**
- `packages/providers` exposes `createProvider(config)` → `ProviderAdapter { generate, listModels, testConnection }` with a normalized request (system, messages, temperature, maxTokens, topP, stop, text/JSON + JSON Schema, timeout, AbortSignal) and response (text, finishReason, input/output tokens, latency, resolved model, provider request ID).
- SDKs: `openai` 7.65.0 (also used for OpenRouter and OpenAI-compatible servers via `baseURL`), `@anthropic-ai/sdk` 1.14.0, `@google/genai` 3.6.1. Structured output: OpenAI `json_schema` response format, Anthropic a forced tool call whose input schema is the JSON Schema, Gemini `responseJsonSchema`.
- **SDK retries are disabled** (`maxRetries: 0`); TriggerX owns timeouts (an AbortSignal deadline per call) and, from Phase 8, the retry policy, so attempts are counted and visible.
- **Environment isolation:** every SDK client gets an explicit API key, base URL (and `vertexai: false` for Gemini); a hosted provider without a key is rejected before the SDK is built. This stops the SDKs from silently using `OPENAI_API_KEY`, `ANTHROPIC_BASE_URL`, credential files and similar settings of the host.
- **Errors** map onto one taxonomy (`auth`, `permission`, `rate_limited` + `retryAfterMs`, `quota_exceeded`, `invalid_request`, `content_filtered`, `timeout`, `provider_unavailable`, `network`, `unknown`) with a `retryable` flag. A caller abort is passed through as a cancellation, not a provider error. Messages are shortened and key-like strings masked.
- **Pricing:** USD per million tokens, so cost in integer micro-USD is `inputTokens × inPrice + outputTokens × outPrice`; unknown price or usage gives `null`, never 0. Only the Mock provider ships with a price; admins enter real prices in Settings → Pricing, because built-in prices go stale.

**Consequences.** Adding a provider means one adapter plus the shared behaviour suite (`src/testing/adapter-suite.ts`). Tests mock HTTP with `msw/node` and a network guard; the SDK versions are pinned, and their wire format is covered by those tests.

## ADR-018 — Secrets at rest: AES-256-GCM keyring with key IDs, record-bound AAD and online rotation

**Status:** Accepted (2026-11-28)

**Decision.** `Keyring` in `packages/core` encrypts with AES-256-GCM, a random 96-bit IV per value, and the payload format `v1.<keyId>.<iv>.<tag>.<ciphertext>`. The additional authenticated data binds each ciphertext to its record (`providerConnections:<workspaceId>:<connectionId>`), so a value copied to another record or workspace fails to decrypt. Keys come from `TRIGGERX_MASTER_KEY` (`<keyId>:<base64 32 bytes>`, required in production) plus `TRIGGERX_MASTER_KEY_PREVIOUS` (decrypt-only). `pnpm secrets:rotate` re-encrypts every record under the current key with compare-and-set updates, skips records already current, reports records no configured key can decrypt (by ID only), and is safe to interrupt and re-run. `pnpm secrets:generate-key` prints a new key. Without a key in development the API still starts but refuses to store API keys (503 with instructions). The encrypted field is `select: false` and never leaves the API; responses carry only a mask (`sk-…abcd`).

**Consequences.** Losing the master key makes stored provider keys unrecoverable (users re-enter them). The worker will need the same key from Phase 8, when it calls providers.

## ADR-019 — Outbound URL guard and provider calls from the API

**Status:** Accepted (2026-11-28)

**Decision.**
- `assertSafeUrl` in `packages/core` allows only http(s) URLs without embedded credentials. It resolves the host and checks **every** returned address. Link-local, unspecified, multicast, documentation and reserved ranges (including cloud metadata `169.254.169.254`) are always blocked. Loopback and private ranges (RFC 1918, CGNAT, ULA, `::1`) are allowed only when the caller says so. IPv4-mapped IPv6 addresses are judged by their IPv4 part.
- Provider base URLs exist only for the OpenAI-compatible type (hosted providers use their official endpoints). Private addresses need the admin-only workspace setting `allowPrivateNetworkProviders` (off by default). The check runs when a URL is saved **and again before every call**.
- Test connection and model listing are the interactive exception to "the API does no background work" (CLAUDE.md §2.3.6): a 30 s hard timeout and a separate per-IP rate limit (`PROVIDER_CALL_RATE_LIMIT_PER_MINUTE`, default 30). A provider failure is returned as a normal result (`{ ok: false, error: { category, message, retryable } }`), not as an HTTP 5xx, so the UI can show it clearly. Model lists are cached on the connection for 1 h; when listing fails the cached list (if any) is returned with the error, and the UI always accepts a typed model ID.
- Provider connections are hard-deleted (with an audit event) so a deleted key does not linger in the database.

**Consequences.** A DNS answer can still change between the check and the SDK's own connection (DNS rebinding). Pinning the connection to the checked address is part of the Phase 11 SSRF hardening; it is listed as a known issue for Phase 4.

## ADR-020 — Prompt templates, versions and the playground

**Status:** Accepted (2026-11-29)

**Context.** Phase 5 needs reusable prompt templates that are safe to render with untrusted input (webhook payloads arrive in Phase 6), immutable history with diff and restore, and an interactive playground.

**Decision.**
- **Own template language, not a general engine.** `packages/core/src/template` implements `{{ path | filter }}` with dotted paths and array indexes, five fixed filters (`upper`, `lower`, `trim`, `json`, `default(literal)`) and `\{{` escaping. There are no expressions, calls or loops. Values are read only through own properties of plain objects and arrays. `__proto__`, `prototype` and `constructor` are rejected at parse time, and input is copied into prototype-free objects. Handlebars/Liquid/Nunjucks were rejected: their helpers, partials and prototype-access options are attack surface this feature does not need. Templates are limited to 50,000 characters and rendered output to 1 MB.
- **Typed variables:** `string | number | boolean | json | enum`, each with required, default (stored as text and parsed by type), description and enum options. Definitions are inferred from usage (dotted path or `json` → json; numeric/boolean `default(…)` → number/boolean) and synced in the editor while typing; definitions the user already has are kept, and mismatches are warnings. A template variable without a definition is a save-time validation error.
- **Versions:** the `prompts` document holds the current definition for listing; every save writes an immutable `promptVersions` snapshot (name, description, tags, content and settings), in one transaction with a compare-and-set on `latestVersion`. A stale `baseVersion` gets 409, so concurrent editors cannot overwrite each other. Version documents reject every update operation. Restoring copies an old snapshot into a new version (`restoredFrom`). Prompts are archived (`archivedAt`), never deleted; archived prompts are read-only.
- **JSON output** is validated with **Ajv 8** (`ajv@8.20.0`, the de facto JSON Schema validator; compiled validators cached by schema text, schemas over 100 KB rejected). Schemas are checked at save time; model output wrapped in a Markdown code fence is accepted.
- **Playground** is the second interactive provider call allowed in the API (CLAUDE.md §2.3.6): editors only, the per-IP provider-call rate limit, a 60 s hard timeout. It runs the editor's current (possibly unsaved) content, stores the last 20 runs per prompt (`playgroundRuns`), and reports provider failures as part of the result. Cost uses the Settings → Pricing table and is labelled an estimate.
- **Import/export** files carry `format: "triggerx.prompts"` and `schemaVersion: 1`. Connections travel by name and type (IDs differ between installations). On import, every prompt is validated before any is created, name clashes get a numeric suffix, and unmatched connections are reported.
- **Diff** is a small line-based LCS in `packages/shared` (no dependency); the web compares two version snapshots field by field.

**Consequences.** The template language can grow (e.g. more filters) without breaking existing templates; anything that would execute code stays out. The editor imports the template engine through `@triggerx/core/template` (pure, no Node built-ins), so mock mode and the API render identically.

## ADR-021 — Claude Code skills and plugins used to build TriggerX

**Status:** Accepted (2026-11-29, at the user's request)

**Context.** The user asked to install five repositories of Claude Code skills/plugins for use while building the project. Skills are instructions (and sometimes scripts) the assistant follows, so each was downloaded into `.cache/skill-sources/` (git-ignored) and read before anything was activated.

**Decision.**

| Source (commit reviewed) | What it is | How it is installed |
|---|---|---|
| `AbdullahHameedKhan/karpathy-ponytail-skills` (`8869387`) | `karpathy-ponytail` skill: think before coding, simplest-solution ladder, surgical changes, goal-driven verification. Instructions only | Project skill: `.claude/skills/karpathy-ponytail/` |
| `heydamir/unslop` (`620163e`, CC BY 4.0) | `unslop` skill: UI polish passes against "AI-looking" design. Optional scripts (`snapshot.mjs`, `story.mjs`) use Playwright/ffmpeg and only run when asked | Project skill: `.claude/skills/unslop/` (with its LICENSE and credits) |
| `google/elephant-goldfish-model` (`4693375`, Apache-2.0) | `egm` plugin: design-doc brainstorm/draft and fresh-context ("goldfish") review agents. No hooks or MCP servers; skills are user-invoked only | Plugin `egm@egm` via project `.claude/settings.json`, marketplace **pinned to the reviewed commit** |
| `anthropics/claude-plugins-official` | Anthropic's official marketplace (317 plugins) | Marketplace registered in project settings; enabled by the user's choice: `frontend-design` (UI guidance) and `claude-security` (threat model, vulnerability scans; its hooks only guard its own agents and suggest a scan after `git push`) |
| `Panniantong/Agent-Reach` (`8d9ecc1`, v1.6.1, MIT) | Read-only CLI for GitHub, YouTube, Reddit, X, Bilibili and other platforms, with a private headless browser; can reuse a site login from Chrome when the OpenCLI extension is connected | **User-level install, approved by the user 2026-11-29:** `uv` via `pip install --user uv` (not the piped install script), then `uv tool install` from the reviewed clone (not an unpinned release). Executable `~/.local/bin/agent-reach.exe` (PATH not modified); data and private tools in `~/.agent-reach`; skill linked to `~/.claude/skills/agent-reach` only — Cursor, Gemini, Copilot and Codex skill folders explicitly excluded. Default channels: web, GitHub, YouTube, Bilibili, V2EX |

Vendored skill files are kept identical to upstream (excluded from Prettier). Using Agent-Reach against real websites remains user-initiated: TriggerX's own tests never call it, and CLAUDE.md's rule against automating third-party sites without approval still applies to project work. Updating a skill means re-downloading, reading the diff, and bumping the commit here.

**Consequences.** Project skills load in every Claude Code session for this repository. The EGM plugin is installed by Claude Code into its own plugin cache when the project is trusted (`/plugin` shows it). Skills never override CLAUDE.md: approval boundaries, phase rules and the locked stack still apply.

## ADR-022 — Triggers: schedules, input mapping, webhooks and deduplicated runs

**Status:** Accepted (2026-11-29)

**Context.** Phase 6 defines *when* something runs and *what* runs. The definitions must stay valid for the Phase 7 scheduler and the Phase 8 executor, and inbound webhooks are the first public, unauthenticated endpoint.

**Decision.**
- **Schedule math in `packages/core/src/triggers/schedule.ts`**, shared by the API preview, the web wizard (mock mode) and, from Phase 7, the scheduler, so the preview shows exactly what will fire. Dependencies: **Luxon 3** (IANA timezones, DST-correct wall-clock conversion), **cron-parser 5** (`CronExpressionParser.parse(expr, { tz, currentDate })`), **cronstrue 3** (human-readable descriptions with a 24-hour clock). All three are pure JavaScript and browser-safe. Cron is the standard 5-field form plus `@daily`-style aliases; seconds fields are rejected. Intervals below `SCHEDULE_MIN_INTERVAL_SECONDS` (default 30) and one-time dates in the past are rejected.
- **Schedules are a discriminated union** (`cron | interval | once`) with timezone, optional start/end and max runs. Interval slots sit on a grid anchored at the start date (or creation time), so they stay stable after restarts.
- **Input mapping** gives each target variable a static value or a template over the firing context (`payload`, `trigger`, `upstream`), rendered with the Phase 5 template engine. The roots allowed depend on the trigger type, for example `payload` only for manual and webhook triggers. A template that is a single expression passes the raw value through (an object stays an object). Mappings are validated against the target prompt's variables at save time. Manual triggers may leave required variables to the "Run now" input.
- **Targets:** prompts only, with `latest` or a pinned version. Browser tasks and workflows are in the schema but rejected until Phases 9 and 10.
- **Chains:** event triggers and `chain` output actions form a graph; a save that would close a cycle is rejected with its path (e.g. "B → C → A → B"). Runs carry `chainDepth`, enforced at runtime (Phase 8) against `DEFAULT_MAX_CHAIN_DEPTH` = 5.
- **Webhooks:** each trigger gets a 256-bit random URL token and signing secret. The token is looked up by its SHA-256 hash, and both values are stored encrypted with the keyring (AAD bound to workspace, trigger and part). Optional HMAC-SHA256 signatures follow the common `sha256=<hex>` scheme over `"<unix timestamp>.<raw body>"`, sent in `X-TriggerX-Signature` and `X-TriggerX-Timestamp` and checked in constant time with a 5-minute tolerance. The receiver is mounted before the JSON parser and needs no session or CSRF. It reads the raw body (limit `WEBHOOK_MAX_BODY_KB`, default 256) and accepts JSON or text. Each URL token has its own rate limit (`WEBHOOK_RATE_LIMIT_PER_MINUTE`). It answers `202 {runId, status, duplicate}`, or 401, 404, 409 (trigger off), 413, 415, 422 or 429. URL and secret can each be replaced on their own.
- **Deduplicated run creation:** each firing inserts a `queued` run with a full input snapshot and an idempotency key (`manual:<trigger>:<key>`, `webhook:<trigger>:<Idempotency-Key>`, and from Phase 7 `schedule:<trigger>:<slot>`). A unique `{workspaceId, idempotencyKey}` index enforces the key; a duplicate insert returns the existing run with `duplicate: true`. Without a client key a random one is used, so a plain retry creates a new run. Runs stay `queued` until the Phase 8 executor and reconciler pick them up.
- **Output actions** (store, outbound webhook with headers and body template, chain) are validated at save time. Outbound URLs go through the SSRF guard with private addresses refused, reserved headers cannot be set, and body templates may use only `output`, `run` and `trigger`. Delivery is Phase 8, at-least-once, with an `Idempotency-Key` header (§2.6).
- **Wizard UI** (type → target → inputs → policies → review) checks each step before moving on; schedules are also checked on the server, through the preview endpoint. A trigger's type is fixed after creation; duplicating starts a disabled copy with a new webhook URL and without chain actions.

**Consequences.** The Phase 7 scheduler reuses `nextFireTimes` and only has to add the firing loop, the slot key and misfire policies. Webhook senders that need exactly one run per event must send `Idempotency-Key`; this is documented on the webhook tab and will be in RELIABILITY.md (Phase 8).

## ADR-023 — Scheduler: leader lease, slot deduplication, misfires and DST

**Status:** Accepted (2026-11-29)

**Context.** Phase 7 turns schedule slots into runs. Several workers may run at once; any of them can crash between two writes, and the database may or may not support transactions. The result must be: no slot gets two runs, no slot is silently skipped, and every timezone behaves sensibly around daylight-saving changes.

**Decision.**
- **One leader through a lease** (`locks` document `scheduler`). Every tick (default 1 s) the leader renews it (`expiresAt` = now + 10 s). Anyone may take an expired lease with an atomic `findOneAndUpdate` that increments a **fencing token**. A standby takes over at most lease + one tick after the leader dies (≈ 11 s), and immediately after a graceful stop (the lease is released).
- **Due scan:** each trigger stores `nextFireAt` (the slot) and `nextDueAt` (slot + jitter). The leader reads `nextDueAt <= now` through a single-field index across workspaces (the one deliberate cross-workspace query besides webhook tokens), oldest first, 100 per tick.
- **Planning is pure** (`planSlots` in `packages/core`). Each due slot is either on time (within `SCHEDULER_MISFIRE_GRACE_SECONDS`, default 60) or missed. Missed slots follow the trigger's **misfire policy**: `skip` records them; `fire_once` (default) runs the latest one unless an on-time slot exists; `catch_up` runs the most recent N (default 10, max 100). The others are counted in `misfireCount`/`lastMisfireAt`. `maxRuns`, the end date and one-time schedules mark the trigger **completed** and switch it off.
- **Writes.** Each slot run has `scheduledFor`, the idempotency key `schedule:<trigger>:<slot>` and a unique `{workspaceId, triggerId, scheduledFor}` index. The trigger advances with a **compare-and-set** on its previous `nextDueAt` and `schedulerFence <= token`.
  - With transactions (`SCHEDULER_TRANSACTIONS=auto` detects replica sets and Atlas), the lease check (a write to the lease document), the advance and the run inserts commit together. A deposed leader's transaction either fails the lease check or conflicts with the new leader's takeover.
  - Without transactions, the lease is checked, runs are inserted (duplicates resolve to the existing run), then the trigger advances. A crash in between leaves runs whose slots the next leader finds already created. The advance is idempotent because it is a compare-and-set.
- **Pause and edits** (API): pausing clears `nextFireAt`/`nextDueAt`; saving a schedule recalculates both in the same update. Either change makes an in-flight scheduler's compare-and-set fail. Resuming continues from now; only `catch_up` replays slots missed while paused (from the last fire, capped).
- **Jitter** delays the due time by 0–N s (random source injectable; the slot and the run's `scheduledFor` are unchanged).
- **Cron** accepts 5 fields or 6 with leading seconds. Fire times closer than `SCHEDULE_MIN_INTERVAL_SECONDS` are rejected.
- **DST rules** (tested for New York and Berlin): a wall-clock time that does not exist on spring-forward day (e.g. 02:30) fires **once**, at the equivalent time after the clocks move (03:30), the same rule as JavaScript Temporal's "compatible" mode. A time that occurs twice on fall-back day fires **once**, at its first occurrence. Schedules that repeat within the hour (e.g. every 15 minutes, or hourly) keep firing in real elapsed time through the repeated hour.
- **Health:** the leader publishes `schedulerState` (leader, token, last tick, lag, totals) every tick. The worker's `/health` reports its role. The API's `/api/scheduler/status` calls the scheduler healthy when it ticked within 15 s; the Upcoming runs page shows a warning otherwise.

**Consequences.** Delivery stays at-least-once at the firing level (a crashed tick is retried) and deduplicated at the run level, as §2.6 requires. The Phase 8 reconciler and executor start from the queued runs this creates. Interval slots stay on a grid anchored at the trigger's creation or start date, so restarts never shift them.

## ADR-024 — Execution engine: MongoDB job queue, leases, recovery and live updates

**Status:** Accepted (2026-11-29)

**Context.** Phase 8 must execute every queued run reliably on any number of workers, survive crashes, and stay swappable to another queue backend later (CLAUDE.md §2.1, §2.6).

**Decision.**
- **`packages/queue` owns the `jobs` collection** (the boundary check rejects any other access). It exports a backend-agnostic `JobQueue` interface (enqueue with ID, delay and priority; claim; extend lease; complete; fail with retry or dead letter; release; cancel; recover expired; stats; `onReady`) and a **contract test suite** (`@triggerx/queue/contract`) that every implementation must pass.
- **MongoDB implementation:**
  - **Claim:** one `findOneAndUpdate` on `{status: queued, availableAt <= now}`, sorted by priority then `availableAt`, backed by the `claim` index (explain-tested). It sets a random UUID **lease token** and `leaseExpiresAt`.
  - **Fencing:** every later call (heartbeat, complete, fail, release) filters on that token, so a stalled worker's late result is rejected.
  - **Wake-ups:** a change stream with **polling as the fallback**. The fallback alone is tested to be sufficient, and the API uses it because it only enqueues.
- **Job ID = run ID**, so enqueueing is idempotent. The API (Run now, webhooks, re-run), the scheduler and post-run chaining enqueue after the run is durable. The **reconciler** enqueues any queued run without a job, so a crash between the two writes loses nothing.
- **Run state machine** in `packages/core`: `queued → running → succeeded | failed | timed_out | cancelled`, `running → retry_scheduled → queued`. Every transition is a compare-and-set on status plus the attempt's lease token and is recorded in the run's `history` (the timeline). Attempts are numbered by the run (1, 2, 3…). Each has a `runAttempts` document written *before* the run transition, so a crash can never leave a started run without its attempt record.
- **Engine (worker):**
  - **Claiming:** up to `WORKER_CONCURRENCY` jobs, each with a heartbeat every third of `JOB_LEASE_MS`. The heartbeat aborts the execution when the lease is lost or cancel is requested.
  - **Timeouts:** an `AbortController` per run.
  - **Retries:** fixed or doubling backoff with ±20 % jitter, never sooner than the provider's `retryAfter`. Non-retryable errors fail immediately. Exhausted retryable failures are **dead-lettered**.
  - **Concurrency:** shared limiters in MongoDB (`limiters`: an atomic "push a slot while fewer than N" update). They cover per-trigger overlap policies and each provider connection's maximum concurrent requests. Requests per minute use the fixed-window `counters`. Waiting for a limit hands the job back without using an attempt.
- **Recovery:** every worker runs the sweeper, the reconciler and retention, all idempotent.
  - **Sweeper:** jobs with expired leases are requeued or dead-lettered, and their runs move to `retry_scheduled` or fail with `worker_lost`.
  - **Reconciler:** fixes a queued run without a job, a running run without a live job, and a finished run without its post-run job.
- **Post-run work is its own job** (`post_run`, then `delivery` jobs), so it survives a crash after the result is saved.
  - Deliveries pass the SSRF guard (private addresses refused) and carry `Idempotency-Key: <run>:<action>`. They are retried up to 5 times on network errors and 408/429/5xx, and every try is recorded.
  - Chaining creates one run per parent run and target (`event:` / `chain:` idempotency keys) and stops at `MAX_CHAIN_DEPTH`.
- **Live updates:** the API watches `runs` with one change stream, or polls each subscribed workspace when change streams are unavailable, and pushes "run changed" events over SSE (`/api/runs/stream`, `/api/runs/:id/stream`). The web app re-reads the affected queries.
- **Supervisor** (`pnpm worker:supervise`): restarts the worker after a crash (backoff 1 s → 30 s, reset after 60 s up), recycles it gracefully above `SUPERVISOR_MAX_RSS_MB` (the worker reports RSS over IPC), and logs JSON events. It installs no OS service.
- **Retention:** TTL indexes remove run logs and deliveries after `RETENTION_DAYS`. A batched job (500 runs per batch, with pauses) removes old runs' input, output and rendered prompt and keeps the summary.
- **Cross-workspace indexes:** the engine serves all workspaces, so its scans use single-field indexes (`runs.status`; partial `finishedAt` indexes for unprocessed and unpurged runs; the queue's own indexes). Compound indexes on workspace-owned collections still always start with `workspaceId`.

**A BullMQ backend** would implement the same `JobQueue` interface, needs approval (new infrastructure: Redis), and must pass the contract suite. The mapping:

| Interface | BullMQ |
|---|---|
| `enqueue` | `queue.add(type, payload, { jobId, delay, priority, attempts })` (`jobId` gives idempotency) |
| `claim` + lease | a `Worker` with `lockDuration`; the lock token becomes the lease token |
| `extendLease`, `complete`, `fail` | `job.extendLock` / `moveToCompleted` / `moveToFailed` with the token |
| `recoverExpired` | BullMQ's stalled-job checker |
| `cancel` | remove a waiting job, or flag a running one through its data |

Nothing outside `packages/queue` would change.

**Consequences.** Execution is at-least-once and every re-execution is visible as an attempt, with no exactly-once claims (`docs/RELIABILITY.md`). Throughput is bounded by MongoDB write rates. The soak test sustains about 70 runs a minute on one in-memory replica set with three workers; that is far below the limit, but the limit exists.

## ADR-025 — Browser automation: lane, pool, network guard, artifacts and the vault

**Status:** Accepted (2026-11-29)

**Context.** Phase 9 runs user-defined browser tasks headless on the worker, on any trigger, against arbitrary websites. They must not starve prompt runs, must not leak memory over weeks, must not reach internal networks, and must keep credentials safe.

**Decision.**
- **Playwright 1.65 (Chromium only)**, installed by `pnpm browsers:install` into `.cache/ms-playwright`. The worker's entry points import `playwright-path.ts` first, because Playwright reads `PLAYWRIGHT_BROWSERS_PATH` once at load. Tests set it in the Vitest config.
- **Task model:** `browserTasks` plus immutable `browserTaskVersions`, with the same compare-and-set save as prompts (ADR-020). Steps are a zod discriminated union of 15 types in `packages/shared`, shared by the editor, the API and the worker. Selectors are CSS, text or ARIA role + name, with a per-step timeout and retries.
- **Queue lane:** browser runs use the job type `browser_run` (`runJob` picks it from the target type). The engine claims them in a **separate lane** limited to `BROWSER_CONCURRENCY` (default 2), so slow pages never take the slots of prompt runs and deliveries.
- **Pool:** one Chromium per worker, with a fresh **isolated context per run**. The browser is recycled after `BROWSER_RECYCLE_AFTER_RUNS` runs or once its pages' JS heap passes `BROWSER_MAX_HEAP_MB`, but only when no run is using it. A hard timer closes a run's context at the task's time limit, whatever the page is doing.
- **Network guard:** every request passes `context.route`:
  - only http(s);
  - only hosts in the task's allowed sites (the start host when none are listed);
  - the shared SSRF guard. Private and loopback addresses are refused unless an admin lists the exact host (**Settings → Network**). Link-local and cloud-metadata addresses are always refused.
  - **Redirects:** Playwright's interception does not see redirect hops (verified: a 302 to `169.254.169.254` went straight to the network). So the route handler fetches each request itself with `maxRedirects: 0` and checks the `Location` target before handing the response to the browser, which then requests the target through the same guard.
  - **Downloads** are refused (`acceptDownloads: false`).
- **Artifacts:** an `ArtifactStore` interface in `packages/core` (`put` / `get` / `delete` by key), with a local-folder implementation (`ARTIFACTS_DIR`, default `.data/artifacts`, shared by API and worker). It is S3-ready: a second implementation of the same three methods. Metadata lives in `artifacts` with `expiresAt`; retention deletes the file first, then the record. Files are served only by `GET /api/artifacts/:id`: authenticated, workspace-scoped, `nosniff`, and HTML always as a download.
- **Secrets vault:** `secrets` values and `browserSessions` storage state are AES-256-GCM encrypted with the keyring. The associated data binds each value to its workspace and name or ID (`secrets:<ws>:<name>`, `browserSessions:<ws>:<id>`). The encrypted fields are `select: false`, and only the worker asks for them. Steps reference `{{ secrets.NAME }}`; values are masked in step records, logs and errors before anything is stored.
- **Session capture** is a local CLI (`pnpm browser:capture-session`): a headed window where the user signs in by hand. Profiles can also be imported as Playwright storage-state JSON. No credentials are ever typed into TriggerX for capture.
- **Run records:** one `runSteps` document per executed step and attempt (status, duration, masked detail or error, selector, screenshot). A failure screenshot is always taken, plus HTML when the task asks for it.

**Consequences.**
- Fetching each request from Node costs a little latency per request, but it is the only way to check redirect targets.
- Browser actions on websites are external actions: at-least-once at best (CLAUDE.md §2.6).
- Tests use only the local fixture website (`tests/e2e/fixtures/site-server.mjs`).

## ADR-026 — Workflows: graph model, checkpointed engine, parking and the builder

**Status:** Accepted (2026-11-29)

**Context.** Phase 10 adds visual multi-step automations that must survive worker crashes, wait for days without occupying a worker, and reuse the prompt and browser executors.

**Decision.**
- **Model:** `workflows` + immutable `workflowVersions` store nodes (`id`, `type`, `label`, `config`, retries, time limit, continue-on-error, position) and edges (`source`, `target`, `handle`). The handle names the exit taken: `next`; `true`/`false`; `case:<value>`/`default`; `body`/`done`; `branch`; `error`. There are 14 node types. Expressions are the Phase 5 template language plus a fixed set of comparisons; no user code runs on the server.
- **Validation** (`packages/core/src/workflows/graph.ts`), shared by the API (save and the live `validate` endpoint) and the builder:
  - exactly one start node, no cycles (loops only through `for each`), every node reachable;
  - only the exits a node has, required settings, bounded loops (≤ 100 items);
  - `{{ steps.<id> }}` references must point to steps that run earlier;
  - loop bodies are closed (nothing enters them from outside).
  - The API adds what only the database knows: targets exist, mapped inputs are declared, secrets exist.
- **Engine** (`apps/worker/src/workflows`): a workflow run is an ordinary run (target type `workflow`) executed by a workflow executor.
  - A pure planner (`packages/core/src/workflows/planner.ts`) computes the next nodes from the persisted steps alone, by firing or killing edges (dead-path elimination). A node runs when all of its incoming edges have resolved and at least one fired; a join in "any" mode runs on the first. Parallel branches run concurrently in one worker.
  - Each node execution is a `runSteps` document (`kind: "workflow"`, keyed `node` or `loop#i/node`). It is written as running, then as finished, **before** dependants start (the checkpoint).
  - Writes require the run's current lease token, so a worker that lost the run cannot overwrite steps. (This is a check followed by a write: a narrow window remains, and is bounded by the lease.)
  - On resume, finished steps are kept and running or unhandled-failed steps run again.
- **Child steps reuse the executors:** prompt nodes use the prompt executor and browser task nodes the browser executor, with the node's time budget. HTTP and webhook nodes go through the SSRF guard (private hosts only via the Settings → Network allowlist) with `Idempotency-Key: <run>:<step key>`. Email goes through `nodemailer` to the admin's SMTP server (Settings → Email); its password is a vault secret.
- **Long delays** above 5 s park the run with the Phase 8 "retry later" path: the attempt is not counted, the job is released with `availableAt = resumeAt`, and the run shows `retry_scheduled` with the time. Shorter delays wait in place. The workflow time limit counts running time only (`runs.workflowActiveMs`).
- **Builder:** React Flow 13 with custom nodes. It adds a palette, a settings panel per node type, undo/redo, copy/paste, auto-layout, keyboard shortcuts, live validation shown on the nodes, and an unsaved-changes guard. The run page draws the version that ran, with each node's status and duration, refreshed by the run's SSE stream.
- **Run steps share one collection:** browser and workflow steps share `runSteps` through `kind`, with a partial unique index per kind. Migration 0002 marks old steps and drops the Phase 9 index.

**Consequences.**
- Workflow runs use the general queue lane even when they contain browser task nodes, so those nodes are limited by the worker concurrency, not the browser lane.
- Per-node retries wait inside the worker (up to 30 s between tries); long waits should use a delay node.
- Steps that act outside TriggerX keep the at-least-once caveat (CLAUDE.md §2.6) and are marked in the builder.

## ADR-027 — Monitoring, alerting and security hardening

**Status:** Accepted (2026-11-30)

**Context.** Phase 11 makes TriggerX observable (dashboard, Prometheus, alerts) and hardens it (2FA, API tokens, SSRF, redaction, backups) without new infrastructure or external services.

**Decision.**
- **Statistics** come from MongoDB aggregations in `packages/db` (`insights`): every pipeline starts with a workspace-scoped `$match` on an indexed time field; percentiles use `$percentile` (approximate, MongoDB 7+). A partial index on `runAttempts {workspaceId, startedAt}` (recovered only) counts re-executions. Queue age comes from a new `QueueStats.oldestReadyAt` in the `JobQueue` contract.
- **Prometheus** text format is produced by a small in-house registry in `packages/core` (counters, gauges, histograms): no new dependency. The API serves `/metrics` to loopback callers, or to any caller with `METRICS_TOKEN`; behind a proxy (`TRUST_PROXY_HOPS > 0`) it requires the token. The worker serves `/metrics` on its localhost health port, optionally with `WORKER_METRICS_TOKEN`. Route labels use the matched pattern, never raw URLs.
- **Readiness** (`/ready`): database ping, no pending migrations, `diffIndexes` clean (cached 30 s); the worker adds heartbeat freshness (a heartbeat written to MongoDB within 3 intervals).
- **Alerts** are evaluated in the worker under a lease (`alert-evaluator`); state changes are compare-and-set, so notices are deduplicated. Notifications for webhook/email channels are queue jobs (`notification` type, general lane) sent through the guarded fetch or the Phase 10 SMTP mailer; the in-app center is a `notifications` collection with a 90-day TTL. The API only enqueues test sends. Worker records are kept 24 h after their last heartbeat (TTL) so a crashed worker shows as offline; a new process on the same host prunes its silent predecessors.
- **API tokens:** `tx_pat_<32 random bytes, base64url>`, stored as SHA-256 only, with scopes `read`/`write`, optional expiry, revocation and a throttled `lastUsedAt`. A bearer header is authenticated before the cookie and never falls back to it; token callers skip CSRF (a header cannot be forged cross-site), cannot use session-only routes (sessions, 2FA, tokens) and need `write` for state-changing methods. The caller keeps the owner's role.
- **TOTP 2FA** (RFC 6238, SHA-1, 6 digits, 30 s, ±1 step) is implemented in `packages/core` with `node:crypto`. Secrets are encrypted with the master key (AAD `users:<id>:totp`); the last used step is stored so codes cannot be replayed; 10 recovery codes are stored hashed and spent atomically. A password sign-in of a 2FA user creates a session marked `mfaPending` that only accepts the second step; failed codes count toward the sign-in lockout. Admins can require 2FA; members without it can then reach only the security settings (`two_factor_required`).
- **SSRF:** one guard everywhere. The address classifier now understands IPv4-in-IPv6 forms (mapped, compatible, NAT64, 6to4) and Teredo; outbound HTTP from user configuration (webhook deliveries, workflow HTTP/webhook nodes, OpenAI-compatible providers, notification webhooks) goes through `createGuardedFetch`, an `undici` agent whose `connect.lookup` re-checks every resolved address at connect time (DNS-rebinding defence). Redirects are not followed by the guarded fetch.
- **Redaction:** known secret shapes (bearer/basic credentials, `sk-…`, `AIza…`, `tx_pat_`/`tx_ses_`, AWS keys, private keys, `password=`-style pairs) and URI credentials are masked by `redactText`/`redactValue`, applied by the execution repository to every run log line and stored run error, and to audit metadata in the audit API. An automated test walks every GET route in the registry and asserts no response contains stored secrets, hashes or ciphertext.
- **Key rotation** (`pnpm secrets:rotate`) now covers every encrypted field: provider keys, vault secrets, browser session profiles, webhook tokens and signing secrets, and TOTP secrets.
- **Web CSP:** production builds carry a `<meta>` Content-Security-Policy (`script-src 'self'`, `connect-src` limited to the API origin, `object-src 'none'`); `contentSecurityPolicyHeader()` gives the same policy plus `frame-ancestors 'none'` for the web server (Phase 12).
- **Backups:** `pnpm db:backup` writes canonical EJSON per collection (sorted by `_id`), index definitions, a manifest with counts and SHA-256 checksums, and a copy of the artifacts folder. `pnpm db:restore` only restores into an empty database and verifies every checksum. Atlas native backups are documented as the primary production option.
- **Repository hygiene:** `pnpm secrets:scan` (part of `pnpm verify`) fails on credential shapes and committed `.env` files; `pnpm audit --audit-level high` is part of the phase gate evidence.

**Consequences.**
- A token holder can do everything the owner's role allows within its scopes; scopes are coarse by design (read/write).
- Alert evaluation is minute-granular and per UTC day for budgets.
- `/ready` returns 503 until migrations and indexes are applied, which is the intended deployment order.
- New outbound HTTP code must use `createGuardedFetch` (or the browser network guard); this is reviewed, not enforced by a lint rule.

## ADR-028 — Release packaging, production checks and the final QA findings

**Status:** Accepted (2026-11-30)

**Context.** Phase 12 makes v1.0.0 deployable without deploying it: production builds and start commands, container and non-container packaging, deploy-safe database steps, CI, documentation, and final soak, performance, accessibility, cross-browser and security checks.

**Decision.**
- **Server bundles keep third-party code external.** The API and worker are bundled with tsup, inlining only the workspace packages. Every third-party package those packages use is now a direct dependency of the app (same pinned versions), so it stays external: Phase 11's `undici` inlined into the ESM bundle had made the production API crash at start ("Dynamic require of 'assert'"). `scripts/check-dist.mjs` now runs after each server build and fails unless the bundle loads, validates its config and reaches its database connection.
- **Containers:** one multi-stage `node-app.Dockerfile` (targets `api` and `worker`; the worker installs Chromium with Playwright's `--with-deps`) and `web.Dockerfile` (nginx). Images run as the non-root `node` user; `pnpm deploy --prod` copies only production dependencies. `docker-compose.yml` has no database service: Atlas through `deploy/env/*.env`. The images were written and reviewed but not built: Docker is not installed on the build machine, and installing it needs the owner's approval.
- **Deploy commands:** `dist/db-tool.main.js deploy` (migrations, then model and queue indexes; idempotent) for containers, `pnpm db:migrate`/`db:indexes` from a checkout, and `admin:bootstrap` (password on stdin; a no-op once any user exists) for the first admin.
- **Web serving:** the build writes `dist/security-headers.json` (CSP with `frame-ancestors 'none'`, nosniff, DENY framing, no-referrer). The dependency-free `apps/web/serve.mjs` sends it, and the nginx template carries the same policy; a test compares them.
- **Zod runs `jitless` in the browser.** Zod 4 probes `new Function` once; under `script-src 'self'` Firefox reports the blocked probe as a console error. `z.config({ jitless: true })` (first import in `main.tsx`) removes the probe instead of loosening the CSP.
- **Keyboard access fixes:** the code editor no longer binds Tab to indent (it trapped keyboard users, WCAG 2.1.2), and the workflow builder's step panel gained "Connections" controls so steps can be connected without dragging.
- **Request cost:** run lists read summary fields only, run summaries look up only the triggers on the page (name and type), and the "require 2FA" workspace setting is cached for 5 s per API instance (cleared at once on the instance that changes it).
- **Cross-browser:** Firefox and WebKit run with `pnpm test:e2e:cross-browser` (2 workers). WebKit, like Safari by default, does not Tab to links, so the two link-based keyboard tests are skipped there with that reason; Chromium and Firefox cover them. The axe accessibility scan is skipped on Firefox: axe-core's in-page scan crashed the content process of Playwright's Firefox build in 1 of 12 scans (0 of 12 plain loads of the same pages); axe gates every page on Chromium and also runs on WebKit.

**Consequences.**
- One API process serves about 200 requests/s on the build laptop. A no-pause 50-user load therefore saturates it, while a realistic 50-user load (about 1 s between a user's requests) stays far under the 150 ms p95 budget (worst p95 24.6 ms). The owner decided (D6, 2026-11-30) that P12-10's virtual users pause about 1 s between requests; `pnpm perf` uses that model by default, and the no-pause numbers are reported as capacity (scale with more API instances and a dedicated database for heavier loads).
- A change to "require 2FA" made on another API instance takes up to 5 s to apply.
- Container images need a first real build before they are relied on (`docker compose build`).

## ADR-029 — Rename the product from TriggerX to Aivanta

**Status:** Accepted (2026-12-01)

**Context.** The owner renamed the product to **Aivanta** ("Your AI. Your workflows. Your schedule. Automatically.") after the v1.0.0 release. The rename must not change behaviour, API routes, schemas or stored data, must keep Git history and the `v1.0.0` tag, and must not break existing installations or integrations.

**Decision.**
- Every name a person reads becomes Aivanta: the dashboard (with a new logo mark and favicon), documentation, the OpenAPI title, deployment files (Compose project and image names, PM2 process names), MongoDB `appName` labels, outbound User-Agents, email alert subjects, the OpenRouter app title, the 2FA issuer for new enrolments, and download file names.
- The private workspace packages move from `@triggerx/*` to `@aivanta/*` (a mechanical rename of imports and filters; the lockfile differs only by the scope and key order).
- Identifiers that something outside the code depends on keep the TriggerX name: `TRIGGERX_*` environment variables, the `triggerx_dev` default database, the `X-TriggerX-*` webhook signature headers, the `triggerx_` metric prefix, the `triggerx.prompts` / `triggerx.workflow` / `triggerx-backup/1` formats, `source: 'triggerx'` in notification bodies, the `tx_session` cookie and `tx_pat_` token prefix, browser storage keys, and the `systemInfo` value written by the applied migration 0001. `docs/REBRAND.md` lists each one with the reason and what a later migration would need; code comments at each definition point there.
- Historical records keep the old name: phase evidence in PROGRESS.md, earlier ADRs (which refer to the packages as `@triggerx/*`), the reports' findings, earlier screenshot folders, Git history and the tag.

**Consequences.**
- Existing env files, data, exports, backups, webhook senders, sessions, API tokens and dashboards keep working with no migration.
- A few visible traces of the old name remain by design: the webhook header names in the trigger's webhook panel, `TRIGGERX_*` in setup docs, and "TriggerX" in authenticator apps for 2FA enrolments made before the rename.
- Mail filters on `[TriggerX]`, User-Agent allow-lists, PM2 process names and the Compose project name change for anyone who used them (upgrade notes in `docs/REBRAND.md` §3).

## ADR-030 — Hosted deployment on Vercel and Render with S3-compatible artifact storage

**Status:** Accepted (2026-12-01); how Render shares settings between the services is superseded by ADR-031

**Context.** The owner chose a hosted topology: the dashboard on Vercel, the API on a Render web service (native Node.js), the worker on a Render background worker (Docker), MongoDB Atlas, and S3-compatible object storage. The deployment audit found four blockers: browser artifacts were kept on a local disk shared by the API and worker (Render services share no disk); Render builds only the last stage of a Dockerfile; Vercel ignores the build's `security-headers.json` and needs SPA routing; and the `SameSite=Lax`, host-only session cookie does not work between `*.vercel.app` and `*.onrender.com`.

**Decision.**
- **Artifacts:** `createS3ArtifactStore` in `packages/core` implements the existing `ArtifactStore` interface with `@aws-sdk/client-s3` 3.1182.0 (pinned; declared by the API and worker too, so their bundles keep it external). `ARTIFACTS_STORE=local|s3` selects the store (default `local`, so development and single-host deployments are unchanged); `ARTIFACTS_S3_*` configure bucket, region, optional endpoint (R2, MinIO), keys, prefix and path-style addressing. The bucket stays private; the API reads objects and serves them through its existing authorized route; no public or presigned URLs. Checksums are calculated only when an operation requires them (several S3-compatible services reject the newer defaults); objects carry their content type and `Content-Disposition: attachment`; errors name the operation and key, never credentials. The interface gained `list()`, and backup/restore now copy artifacts through the store (same `artifacts/<key>` layout; restore never overwrites an existing object).
- **API on Render (native runtime):** the API listens on `PORT` when `API_PORT` is not set; `API_HOST=0.0.0.0`, `TRUST_PROXY_HOPS=1` (Render's proxy appends to `X-Forwarded-For` without filtering it), migrations and indexes in the pre-deploy command (`db-tool deploy`), and `/ready` as the health check, so traffic reaches a new version only when its schema is current.
- **Worker on Render (Docker):** the existing Dockerfile; `APP` defaults to `worker` (the last stage, which Render builds), and the `api` and `worker` stages refuse a mismatched `APP`. Health and metrics stay on loopback.
- **`render.yaml`:** both services; secrets are `sync: false` (entered in Render, never committed); the worker takes the database URI, master key and bucket settings from the API service (`fromService`), so they cannot drift.
- **`apps/web/vercel.json`:** SPA fallback (except `/assets/`), the same security headers as `serve.mjs`/nginx, and a CSP split between the header (API-independent directives plus `frame-ancestors`) and the build's `<meta>` policy (the API origin); together they enforce exactly the existing policy (tested). A Vercel build stops unless `VITE_API_URL` is set and https, or the build is in mock mode.
- **Sessions:** unchanged. The dashboard and API must use one domain (`app.<domain>`, `api.<domain>`); `SameSite=None` was rejected (weaker CSRF protection, blocked as a third-party cookie by several browsers).

**Consequences.**
- A new runtime dependency family (AWS SDK v3) in the API and worker.
- Hosted deployments need a domain the owner controls; Vercel previews use mock mode or a staging API under that domain.
- `pnpm db:backup` and `db:restore` include bucket artifacts when run with the apps' `ARTIFACTS_*` settings.
- The configuration is validated locally (schemas, tests, builds), not against the real services; `docs/VERCEL_RENDER_DEPLOYMENT.md` §8 lists the checks to run after setup.

## ADR-031 — One local `.env`, one Render environment group, public-only Vercel settings

**Status:** Accepted (2026-12-01, owner decision)

**Context.** Configuration had grown to three local files (`apps/api/.env`, `apps/worker/.env`, `apps/web/.env`) and seven templates. On Render, the worker linked seven values from the API (`fromService`) but not `MONGODB_DB_NAME` and `ARTIFACTS_STORE` (typed twice), `TRIGGERX_MASTER_KEY_PREVIOUS` (needed by the worker during a key rotation) or the optional `ARTIFACTS_S3_PREFIX` / `ARTIFACTS_S3_FORCE_PATH_STYLE` (a prefix set on the API only would make screenshots unreadable). Render ignores `sync: false` secrets inside Blueprint-defined environment groups; its documented pattern is a group created in the dashboard and referenced with `fromGroup`.

**Decision.**
- **Local development: one root `.env`** (template: root `.env.example`, every existing name once). The API, worker, database commands, worker supervisor and PM2 load it with `--env-file-if-exists`; Vite loads it as its `envDir` and exposes only `VITE_*` values. Each app keeps its own zod schema, validates at startup and runs alone (CLAUDE.md §2.3 rule 5 amended). `NODE_ENV` stays unset in the template, because Vite reads it from the same file and `NODE_ENV=development` would make `vite build` a development build. Turborepo hashes the root `.env` for the web build only, so a changed `VITE_API_URL` rebuilds.
- **Render: one production file, `deploy/env/render-api.env`**, imported into the dashboard-created group `aivanta-shared`; both services reference it (`fromGroup`). `render.yaml` sets only the fixed values that differ per service. Every shared setting, including optional ones added later, therefore reaches both services identically. The separate worker template is removed. This supersedes ADR-030's `sync: false` / `fromService` handling.
- **Vercel: public values only** (`VITE_API_URL`, `VITE_API_MODE`, plus the build flag `ENABLE_EXPERIMENTAL_COREPACK`), set in its dashboard. A root `.vercelignore` keeps `.env`, `.env.*`, `*.env`, `deploy/env/` and local data out of CLI uploads.
- **Docker Compose / PM2 templates kept** (`deploy/env/api.env.example`, `worker.env.example`); Compose still reads `deploy/env/api.env` and `worker.env`.
- No variable is renamed; the same values reach the same code.

**Consequences.**
- Real env files: the root `.env` (local) and `deploy/env/render-api.env` (Render), plus `deploy/env/api.env` / `worker.env` only for Compose. All are ignored by Git, Docker builds and Vercel CLI uploads, and refused by `pnpm secrets:scan`.
- One manual step before applying the Blueprint: create `aivanta-shared` and import the file.
- An existing per-app `.env` (none existed in this checkout) must be merged into the root `.env`.
- Tests check that the root template documents every API, worker and web setting (and never sets `NODE_ENV`), that the group file plus `render.yaml` supply every required value for both services without overlap, and that `.vercelignore` excludes the env files.

## ADR-032 — Opt-in DNS servers for MongoDB SRV lookups (`MONGODB_DNS_SERVERS`)

**Status:** Accepted (2026-12-01)

**Context.** On some networks Node.js cannot reach the system DNS server (`dns.resolveSrv` fails with `ECONNREFUSED`) although the operating system can (`nslookup -type=SRV` works), so `mongodb+srv://` connection strings fail before any host is contacted. The MongoDB driver (7.5) resolves SRV and TXT records with Node's built-in resolver (`dns.promises.resolve`) and offers no option to pass another resolver.

**Decision.**
- New optional setting `MONGODB_DNS_SERVERS` (comma-separated IP addresses, optional port) for the API, the worker and the database commands. When it is set and the URI uses `mongodb+srv://`, the connection manager (`packages/db`) points Node's built-in resolver at those servers immediately before connecting, so the driver's SRV and TXT lookups use them. Unset, nothing changes. No public resolver is hard-coded.
- Rejected: resolving the SRV record ourselves and handing the driver a plain host list. It would re-implement the driver's parent-domain check, TXT option rules, TLS default and SRV polling, and drift from them on driver upgrades.
- Scope: the built-in resolver (`dns.resolve*`) is process-wide, and in Aivanta only the MongoDB driver uses it. `dns.lookup` (the operating system's resolver), used by every socket, HTTP client, AI provider, S3, webhooks, the SSRF guard and the mail sender (which receives guard-resolved IP addresses), is unaffected.

**Consequences.**
- A local network with this DNS problem needs one line in `.env`; Render and other hosts normally need nothing.
- The configured servers decide which hosts the SRV record expands to. The driver still accepts only hosts under the cluster's domain, and TLS verifies them.
- A future dependency that uses `dns.resolve*` would also use these servers while the setting is present; the tests check that `dns.lookup` stays on the operating system's resolver.

## ADR-033 — Publishing automations on the existing scheduler and engine

**Status:** Accepted (2026-12-03)

**Context.** The owner asked for a "set up once, runs until stopped" automation: a saved content source, a weekly schedule (chosen weekdays, several times a day, different times per weekday), a fresh post written by an AI provider at every slot, and publication to a Facebook Page, with start / pause / stop / resume, history, optional approval and no duplicate posts. Driving the Claude desktop app or posting to Facebook groups was ruled out (D7): the first is not permitted for automated use, and Meta removed group publishing from its API in 2024.

**Decision.**
- **No second scheduler.** An automation owns one ordinary schedule trigger. A new schedule kind, `weekly` (slots of weekdays + `HH:mm` + an on/off flag, in an IANA timezone), is added to the shared schedule math; each active slot is evaluated as a cron line, so persistence, leader election, the unique slot index, DST handling and missed-run policies are the ones Phase 7 already tests. Start, pause, stop and resume are the trigger's `enabled` flag plus the status the owner asked for.
- **A new target type, `social_post`,** executed by the existing engine through a new executor (`apps/worker/src/social`). One `socialPosts` document per run records each step (pending → writing → design → awaiting approval → publishing → published / failed / needs verification / skipped), so a retried or recovered run continues instead of starting over.
- **Official APIs only.** Text comes from a stored provider connection (Anthropic or any other); the provider call was extracted from the prompt executor (`provider-call.ts`) and is shared. Publishing uses Meta's Graph API with a Page access token (`publishingAccounts`, AES-256-GCM, covered by `secrets:rotate`), sent in a header and through the SSRF guard. Groups are a manual checklist on each published post.
- **No duplicate posts without an idempotency key.** The Graph API has none, so: the attempt is recorded before the request leaves (compare-and-set); a refusal or a request that never left clears it and may be retried; a time-out or server error is "unknown" and is never retried — the Page is searched for the post's text, and if that does not settle it the post waits as **Needs verification** for a person (check again, mark as published with its link, mark as not published, or publish again). `published` is written only after the post was read back from the Page.
- **Approval** ends the run at "awaiting approval"; approving enqueues a `social_publish` job (its ID includes a per-post request counter, so each request runs once).
- **Design:** text only, or one of the owner's own hosted images per post (used in turn). A Canva integration and AI image generation are not built: both need accounts and credentials the owner has not provided.

**Consequences.**
- Delivery guarantees are unchanged (CLAUDE.md §2.6): the run is at-least-once; the external post is "at most once unless a person asks again", at the price of an occasional manual check.
- New collections: `publishingAccounts`, `automations`, `socialPosts`. No migration: existing documents are untouched, and `pnpm db:indexes` creates the new indexes.
- A trigger owned by an automation cannot be edited, duplicated or deleted on its own (HTTP 409); it can still be run and switched on or off, and the automation shows the result.
- One Page per automation; several Pages need several automations.

## ADR-034 — Optional visible browser window for browser tasks (`BROWSER_HEADLESS`)

**Status:** Accepted (2026-12-03)

**Context.** The worker's browser pool always launched Chromium headless. When building or debugging a browser task locally, the owner wants to watch the steps run in a real window.

**Decision.**
- New worker setting `BROWSER_HEADLESS` ("true" / "false", parsed with zod's string-boolean helper, default `true`), passed to the browser pool, which launches `chromium.launch({ headless })`. The pool's injectable launcher now receives these launch options, so tests can check them without starting Chromium.
- Documented in the root `.env.example` and, commented out, in `deploy/env/worker.env.example`. Not added to `render.yaml` or the Render group: servers have no display.

**Consequences.**
- Unset, nothing changes. `false` is for local development only; on a server without a display Chromium fails to start and browser runs fail.
- A visible window does not change isolation, pooling, recycling, time limits or the network guard.

## ADR-035 — Plain-language scheduling and shared time controls

**Status:** Accepted (2026-12-03)

**Context.** The owner asked for the dashboard and the trigger workflow to be easy for people without an IT background, for one-time triggers to be easy to find, and for one simple time selector across the whole app. One-time schedules already existed (Phase 6) but sat under "On a schedule → Repeat → One time", with the browser's `dd-mm-yyyy --:--` box. New triggers opened on a cron expression; timezones were typed as IANA names; durations were raw seconds; the Automations editor and the Audit filters each used a different native control.

**Decision.**
- **One set of time controls** in `apps/web/src/components/common`: a calendar date picker (Today / Tomorrow, or Today / Yesterday when looking back; keyboard arrows move by day and week), a time list in 15-minute steps that also accepts typed times (`9`, `930`, `2:50 pm`, `21:30`), a timezone search by city, region or offset with the reader's own zone first, a duration field (number + unit, stored in seconds) and a "More options" fold. No new dependency: the calendar is built on the existing Radix popover and `date-fns` is not needed. Times use the 24-hour clock everywhere (the server's descriptions already did), with the 12-hour time beside each entry in the time list.
- **The trigger wizard asks "When should it run?"**: Once / Again and again / When a web address is called / Only when I press Run / After another trigger. "Once" is a schedule with `kind: 'once'`; "Again and again" offers Every day / On certain days (the `weekly` kind from ADR-033, with the same days-and-times builder the Automations editor uses) / Every few minutes or hours / Custom (cron). New triggers start on weekdays at 09:00 as days and times instead of a cron line; existing cron and interval triggers open unchanged. A schedule trigger may switch between once and repeating after it is created; the other types stay fixed.
- **Steps renamed** When / What / Details / Extras / Save. Extras opens on a plain summary of the recommended settings, with the fields behind "Change these settings"; start and end dates, run limits, missed-run handling and the random delay sit behind "More options" on the When step. Both open by themselves when a hidden field has an error or a value differs from the default.
- **Trigger summaries carry `scheduleKind`** (once / weekly / interval / cron, or null), so lists can say "Once" and "Done" without parsing descriptions. Additive and nullable: older clients ignore it.
- Dashboard: a "Get started" checklist (connect a provider, write a prompt, choose when it runs) for editors and admins until all three exist, a "Run once later" button, plain labels, 24-hour chart axes and date tiles in "Coming up". Stat cards are figures only (the decorative icons are gone, here and on Monitoring).

**Consequences.**
- No change to the scheduler, the queue, the data model or delivery guarantees (CLAUDE.md §2.6); every schedule still goes through the same server-side preview and validation.
- Page names (Triggers, Prompts, Workflows, Providers) are unchanged; only their wording became plainer ("Browser Tasks" became "Browser tasks").
- Tests and browser journeys that named the old labels ("On a schedule", "Policies", "Next fire times") were updated; new unit tests cover the time helpers, the one-time and every-day flows, and reading weekly schedules back into the form.

## ADR-036 — A trigger's last run follows the run's status

**Status:** Accepted (2026-12-03)

**Context.** A trigger stored `lastRunStatus: 'queued'` when it fired (scheduler, Run now, webhooks, chains) and never updated it, so the Triggers list showed finished runs as queued. Run status changes all go through one compare-and-set (`transition()` in the execution repository), but nothing copied them to the trigger; several workers, retries and crash recovery can change the same run, and an older run can finish after a newer one starts.

**Decision.**
- One function, `syncLastRun` (`packages/db/src/repositories/last-run.ts`), writes a trigger's last-run fields. It runs when a run is created (Run now, webhooks, chains, re-runs and the scheduler, inside its transaction when it uses one) and after every successful `transition()`, so scheduled and manual runs use the same path.
- Each run carries `statusVersion`, incremented atomically by every status change. The trigger stores which run it shows (`lastRunId`) and that run's version (`lastRunVersion`). The same run's status is replaced only by a higher version, or by a final status while an unfinished one is shown (runs never leave a final state); another run takes over only if it fired later (ties by id). No clocks are compared between workers.
- A failed trigger write never fails the run's transition. The post-run job copies the final status again, and the worker's reconciler re-checks triggers still showing an unfinished last run (new single-field index on `triggers.lastRunStatus`), which also covers runs moved by workers from before this change during a rolling deploy.
- Migration `0003-trigger-last-run` points existing triggers at their newest run and copies its status.
- The Triggers list subscribes to the existing run event stream (SSE) and the trigger page does so on every tab; both also refresh every 10 s while their last run is unfinished, in case an event is missed.
- Found on the way and fixed: an attempt that follows a lost attempt is always marked as a recovery, also when the worker stopped between saving the run's status and closing its attempt (this made the P8-14 crash test fail now and then).

**Consequences.**
- Delivery guarantees are unchanged (CLAUDE.md §2.6); the trigger's last run is a copy and is eventually consistent (normally within milliseconds, at worst one reconcile pass).
- One or two extra small writes per run status change for runs started by a trigger; runs without a trigger (editor test runs) are unaffected.
- Not fixed here (pre-existing): if a run's job is dead-lettered before the run ever starts (the worker fails between claiming the job and starting the run, on its last allowed attempt), the run stays queued and so does its trigger's last run. Fixed by ADR-037.

## ADR-037 — Runs whose job ended before they started are failed by the reconciler

**Status:** Accepted (2026-12-04)

**Context.** A job's attempts count claims, not executions. A worker that is killed, or fails, after claiming a run's job but before starting the run uses one of them; on the last one the queue dead-letters the job (lease sweep or the engine's catch-all `fail`). Recovery only handled `running` runs, and the reconciler only re-enqueued queued runs without a job, so such a run stayed `queued` (or `retry_scheduled`) forever, with its trigger showing the same.

**Decision.**
- The run state machine allows `queued → failed` and `retry_scheduled → failed`, used only for this case.
- `failUnstarted` (execution repository) makes that transition through the existing compare-and-set `transition()`, with `error.category: 'worker_lost'`, `deadLettered` when the job was dead-lettered, and a timeline note. It only applies to a run that is still queued or waiting exactly as read, so several reconcilers act once, and a run that started meanwhile is untouched. The trigger's last run follows through `syncLastRun` (ADR-036).
- The reconciler, for each stale queued or waiting run whose job exists, reads the job: only when it is `dead_lettered` or `failed` is the run failed, and its post-run job is enqueued at once (failure listeners, the trigger's last run). Jobs still queued (attempts left) or running (a live worker) are left alone.
- The stale scan pages through all stale queued runs (oldest first, cursor on `updatedAt` and `_id`, up to 25 pages of 200 per pass), so many runs waiting legitimately (long retry pauses, the queue overlap policy) cannot hide a stuck one.

**Consequences.**
- Delivery guarantees are unchanged (CLAUDE.md §2.6): every enqueued run now also ends as succeeded, failed or dead-lettered when its job dies before execution; such a run never executed, so nothing external happened.
- A stuck run is failed within about 10 s (staleness) plus one reconcile interval (`RECONCILE_INTERVAL_MS`, default 15 s) after its job ends.
- **Run again** on the Runs page works for these runs like for other dead letters.

## ADR-038 — After-run steps and webhooks whose job ended for good are revived, not duplicated

**Status:** Accepted (2026-12-04)

**Context.** A run's after-run step (`post:<runId>`: chained runs, event listeners, outgoing webhooks, the trigger's last run) has 5 attempts; errors or lost workers can use them up, and the job is dead-lettered. The reconciler re-created missing after-run jobs with `enqueue`, which is idempotent by ID, so a dead-lettered one was never tried again and the run's chains and webhooks were lost without notice. The same held for an outgoing webhook's own job (`delivery:<id>`) when its worker died while sending: the webhook stayed pending forever.

**Decision.**
- `JobQueue.revive(id, availableAt)` puts a job that ended for good (`failed` or `dead_lettered`) back in the queue: the same job and ID, attempts reset, `revivals` incremented; one compare-and-set on the status, so concurrent callers revive it once. Part of the contract suite every queue implementation must pass.
- The worker's `ensureJob` enqueues a job, or revives it when it ended for good; a job that is queued, running or succeeded is left alone. Revivals back off from when the job ended: 1 min, doubling, at most 6 h, so work that keeps failing is retried rarely and never dropped. Each revival is written to the run's log (what stopped, after how many attempts, the last error, when it is tried again).
- The reconciler uses it for finished runs whose after-run step is not done, and for webhooks still pending (new partial index `pending_deliveries`); the after-run step uses it for its webhook jobs. Both scans page through all candidates.
- Only idempotent work is revived. Re-running an after-run step starts no second chained run (deduplicated by key), creates no second delivery (one per run and action) and re-sends no webhook that was sent or given up (only pending deliveries get a job); the trigger's last run never goes back. Run jobs are never revived (ADR-037 fails those runs instead).

**Consequences.**
- Delivery guarantees are unchanged (CLAUDE.md §2.6): after-run work is at-least-once; a webhook whose worker died mid-request may be sent again, with the same `Idempotency-Key`.
- A step that fails for ever (a bug, data it cannot handle) is retried every 6 hours with a log line each time; fixing the cause lets it complete.

## ADR-039 — Agent tasks run on OpenCode in its own container

**Status:** Accepted (2026-12-04), at the owner's request. It changes a v1 non-goal (CLAUDE.md §1, "running arbitrary user-supplied code on the server"). The scope is limited to an admin-only, local proof of concept: file work by an AI agent inside one mounted folder. It is not part of the hosted deployment.

**Context.** The owner wants to submit natural-language tasks from the dashboard and have an autonomous agent actually perform them. They chose OpenCode as the execution engine, driven through its local server API and isolated in Docker with only `D:\Aivanta-OpenCode-Test` mounted. The installed OpenCode is 2.4.2. Its server, checked on loopback with no model calls, offers:
- HTTP Basic auth: user `opencode`, password `OPENCODE_SERVER_PASSWORD` (not printed when set);
- OpenAPI 3.1 at `/openapi.json`;
- `POST /api/session` (accepts `location.directory` and a permission ruleset), `POST …/prompt` (returns once queued), `GET …/message` (at most 200 per page), `GET /api/session/active`, `GET /api/session/{id}` (with `outcome`), the permission request list and reply, and `POST …/interrupt`.

**Decision.**
- **A new run target `agent_task`** (`RUN_TARGET_TYPES`; triggers cannot target it), so the existing queue, worker, run states, logs, cancel and run page are reused. There is no new collection; one index was added for listing runs by target type.
  - `POST /api/agent-tasks` (admins only; the API never calls OpenCode) queues a run with a single attempt. An agent's work is not repeated on its own.
  - Running an agent task again also needs the admin role.
- **The executor in the worker** (`apps/worker/src/agents/`) talks to OpenCode over HTTP only; OpenCode never runs in the worker process. For each task it:
  - creates a session confined to `/workspace` with deny-by-default rules (file tools only: no shell, web or sub-agents, nothing outside the workspace);
  - sends the prompt, polls the session, and writes each tool the agent used to the run's log as it happens (the run page re-reads unfinished runs every 3 s);
  - refuses any permission request;
  - interrupts the session on cancel, timeout or a lost lease.
- **Success needs evidence.** OpenCode must finish without an error and the agent must actually have used its tools. When the task names a file to check, the worker reads that file from the host folder itself and requires the exact text (one trailing line break allowed). If that file already exists before the task starts, the task fails instead of overwriting it.
- **The runtime** (`deploy/opencode/Dockerfile`, `pnpm opencode:<build|start|stop|status|logs>`):
  - Image: `node:24-bookworm-slim` with `@opencode/cli@2.4.2`, run as non-root uid 10001. Project config in the workspace is ignored, and auto-update is off.
  - Container: `--read-only` with tmpfs home and `/tmp`, `--cap-drop ALL`, `no-new-privileges`, 1 CPU, 1 GiB memory and no swap, 256 processes. The port is published on 127.0.0.1 only. There is no Docker socket, and one bind mount: `OPENCODE_WORKSPACE_DIR` → `/workspace`, refused if it is a whole drive or overlaps the project.
  - It receives only the server password, one model key (under the provider's own variable, e.g. `GEMINI_API_KEY`) and its config.
  - The worker accepts `OPENCODE_URL` only as loopback HTTP or as HTTPS.
- **Found on the way:** a run whose target type has no executor on the worker stayed `running` until lease recovery. It now fails at once with the reason (engine.ts).

**Consequences.**
- Agent tasks need Docker Desktop (a system install, by the owner) and a model key. Every task makes paid model calls.
- Delivery guarantees (CLAUDE.md §2.6) are unchanged. Agent actions are external actions: if a worker dies mid-task the run fails (`worker_lost`), and the agent may have done part of the work.
- The container still has outbound network access, because it needs the model provider. Its tools cannot use the web, but nothing at the network level stops other traffic.
- The permission rules are OpenCode's own enforcement; the container and the single mount are the boundary.
- The OpenCode API is pinned to 2.4.2 (`HttpApi` 0.0.1, partly experimental). Upgrading OpenCode means re-checking it against `/openapi.json`.

## ADR-040 — OpenCode runs natively on Windows by default; Docker is optional

**Status:** Accepted (2026-12-04), at the owner's request. It amends ADR-039.

**Context.** Docker Desktop is not installed on the owner's PC, and the owner wants the easiest setup that works. OpenCode 2.4.2 is installed (global npm `@opencode/cli`).

Checked on that install before building:
- `opencode serve --hostname 127.0.0.1 --port <p>` with `OPENCODE_SERVER_PASSWORD` set: HTTP Basic auth, the password is not printed, and the server listens on 127.0.0.1 only (netstat).
- Every folder it uses (home, config, data, cache, state, temp) follows `USERPROFILE`/`HOME` and the `XDG_*` variables, so all of them can be redirected into the project.
- A session created with `location.directory` set to the Windows workspace path stores the deny-by-default rules.
- With no usable model, a prompt ends the session with `outcome: failed` and an `idle` message carrying `error: { type: "provider.no-route", message: "No model is available …" }`. There is no assistant message, and this message type is not in the OpenAPI document.

**Decision.**
- **`OPENCODE_RUNTIME`** (`native` by default, or `docker`) selects the runtime for both `pnpm opencode:*` (`scripts/opencode.mjs` → `scripts/opencode/{native,docker}.mjs`) and the worker.
  - Natively, OpenCode works in `OPENCODE_WORKSPACE_DIR` at its real path.
  - In Docker it sees the mount at `OPENCODE_CONTAINER_WORKSPACE`.
  - The agent's instructions only mention a container in the Docker runtime.
- **Native start**:
  - Resolves `opencode.exe` (`OPENCODE_BIN`, the global npm install, or the PATH) and requires version 2.4.x.
  - Refuses a port that already answers.
  - Starts `opencode serve` detached and hidden, on 127.0.0.1, with the workspace as its working folder.
  - Gives it a clean environment: system basics, the password, its config, the one model key, and every user folder redirected to `.data/opencode`. Auto-update, project config, the Claude Code integration and free hosted models are off.
  - Records the process in `.data/opencode/server.json`, waits until the password is accepted, and prints the listening addresses from netstat.
  - `stop` ends the process tree (`taskkill /T`), but only if that process is still OpenCode. `logs` masks the password and key.
- **A missing model key** does not block the start. The start command, and `status`, say exactly which key is needed, where to get it and where to put it. Tasks then fail with OpenCode's real reason.
- **The worker reads OpenCode's `idle` message**, so a failed turn shows its cause (e.g. `provider.no-route`, with a hint to check `OPENCODE_MODEL` and `OPENCODE_MODEL_API_KEY`), not just "the session failed".
- The Docker runtime and its image are kept unchanged as an option.

**Consequences.**
- No Docker is needed. The trade-off is isolation: natively, OpenCode runs as the owner's Windows user. The workspace and the file-tools-only rules are enforced by OpenCode, not by the operating system. docs/SECURITY.md states this, and the dashboard no longer says "its own container".
- Delivery guarantees are unchanged. Agent actions are external actions (CLAUDE.md §2.6).

## ADR-041 — OpenCode reuses Aivanta's stored provider key; the worker pins the model

**Status:** Accepted (2026-12-04), at the owner's request. It amends ADR-039 and ADR-040.

**Context.** The owner already has a Gemini connection in Aivanta (Providers page) and does not want a second key for OpenCode. That key is stored only AES-256-GCM-encrypted in `providerConnections.encryptedApiKey`, bound to its record (AAD) and decryptable only with `TRIGGERX_MASTER_KEY`. The API and the worker decrypt it in memory for each provider call. OpenCode 2.4.2 reads a provider key from its environment (`GEMINI_API_KEY` for `google`). Its API has no call that takes a key in memory: `PATCH /api/experimental/config` would write it to a plaintext file. Its default model was `google/gemini-4-neon`, not the `model` in its config, although it read the config correctly.

**Decision.**
- **Key.** `pnpm opencode:start` (both runtimes) uses `OPENCODE_MODEL_API_KEY` when it is set. Otherwise it reuses the key of Aivanta's enabled connection of the matching type: `google`→`gemini`, `openai`, `anthropic`, `openrouter`. That is the connection named in `OPENCODE_PROVIDER_CONNECTION`, or the only one; several without a name is an error.
  - A short-lived helper (`packages/db/src/cli/opencode-key.ts`, using `shareProviderKey` in `packages/db`) does the decryption. Only the helper reads `MONGODB_URI` and the master key. It sends the key to the start command over the Node IPC channel, and refuses to run without one, so the key never reaches a terminal, file or log.
  - The start command puts the key in OpenCode's environment as the provider's variable. Nothing else from `.env` goes to OpenCode.
  - Every handover is audited (`provider.key_shared`, the connection's ID, purpose `opencode`, never the key). `server.json` records where the key came from, not the key.
- **Model.** The worker reads `OPENCODE_MODEL` (the same value the start command checks) and pins every session to it (`model` on `POST /api/session`). It logs "Model used: …" from the models OpenCode reports on its replies, and stores that model on the run.

**Consequences.**
- One key, managed in one place. Rotating or replacing the key on the Providers page reaches OpenCode on its next `pnpm opencode:stop` / `pnpm opencode:start`. Deleting or disabling the connection stops OpenCode from starting with it.
- The decrypted key lives in the OpenCode process's environment while it runs: anything running as the owner's Windows user can read it. This is the same exposure as `OPENCODE_MODEL_API_KEY`, and the reason for ADR-040's "not a security boundary".
- OpenCode's model calls are billed to the same Gemini key as Aivanta's own prompts, and they appear in Google's usage under that key. Aivanta records each agent task's tokens and cost on the run.
- **Verified live on 2026-12-04 (run `6b12ac44f9d07a7c54308a66`).**
  - Aivanta's "nalin" connection key was reused, and the session was pinned to `google/gemini-3.5-flash-lite`.
  - OpenCode wrote `Aivanta-Test/hello.txt` and read it back. Its first read used a path outside the workspace (`D:\Aivanta-Test\hello.txt`), and its `external_directory` rule denied it.
  - Aivanta verified the file, and the run ended `succeeded`: 8,109 input and 218 output tokens, about 0.003 USD, 14 s.
  - The key was found in neither the OpenCode log, the worker log, nor the run records.

## ADR-042 — Simplified automations, Phase 2: every trigger belongs to an automation

**Status:** Accepted (2026-12-05). Implements Phase 2 of `docs/superpowers/specs/2026-12-05-simplified-automations-design.md` (§8, §16).

**Context.** The owner approved a product where users create automations from three inputs and never handle triggers, prompts, workflows, browser tasks or agent tasks. The data model has to express "automation" for every engine without breaking today's Facebook automations, Triggers page, runs or history.

**Decision.**
- **Automations model.** The `automations` collection gains:
  - `engine` (`social_post`, `agent_folder`, `agent_website`, `answer`, `legacy`) and `planStatus` (`planned`, `draft`, `legacy`);
  - `targetSpec`, `instruction`, `plan`, `plannedAt`, `planConnectionId`, `managedPromptId` and `legacyTarget`.

  Facebook fields are required only for Facebook automations. A document without an engine is a Facebook one, so documents from before this ADR stay valid. `triggerId` is required unless the automation is a draft.
- **One trigger per automation.** A new unique partial index `automation_trigger_unique` sits beside the older non-unique index, which is not dropped.
- **Stored `managed` flag on triggers.** The Triggers API refuses to change or delete a trigger owned by a non-legacy automation.
- **Legacy adoption.** Legacy automations, adopted triggers, stay editable on the Triggers page until Phase 5, and their automation follows: name, on/off, archive on delete.
- **Automation-owned targets.** Triggers can target `agent_task` (and `social_post`), but only their automation creates them, never the Triggers API, and duplicating them is refused. An agent run fired by a trigger takes its input from the automation (instruction plus the plan's file check) and always gets exactly one attempt.
- **The `agent_run` queue lane.** Only a worker with the OpenCode agent executor claims it. Workers report `capabilities` in their heartbeat. An agent run that waited more than 60 minutes fails with "Your PC's Aivanta worker was not available…" rather than running late. While no capable worker is online, maintenance writes "Waiting for your PC…" on the run.
- **Admin-only.** Running or switching a trigger that starts an agent is admin-only.
- **No re-runs of Facebook posts.** "Run again" is refused for Facebook runs (it would publish twice).
- **Reconciler.**
  - A managed trigger with no live automation is turned off and audited.
  - A legacy automation whose trigger was deleted is archived.
  - Any other automation whose trigger is missing is paused and audited. Recreating its trigger from the stored plan arrives with the planner (Phase 3).
- **Migration `0004-adopt-legacy-triggers`.** Additive and idempotent:
  - it marks Facebook automations and adopts every other live trigger as a legacy automation;
  - it refuses to run while two automations share a trigger;
  - its `dryRun` reports every document it would add or change.
- **Design R-11.** Every agent session's rules end with `deny edit` on absolute resources (`*:*`, `/*`, `\*`), after all allows. This closes the OpenCode worktree-removal bypass found in the Phase 1 spikes (design §16.4) without narrowing writes inside the folder.

**Consequences.**
- Nothing is deleted. Old runs keep their trigger IDs.
- Hosted workers without OpenCode never take agent runs.
- Today's Automations page lists only Facebook automations, until the new UI (Phase 5).

## ADR-043 — Migrations run only through an explicit, approved command; unrecognized worker blocked

**Status:** Accepted (2026-12-05), at the owner's direction after an incident.

**Context.** On 2026-12-05 at 07:47 UTC, migration `0004` was applied to the development database without the owner's approval. The owner's `pnpm dev` API restarted in watch mode when the migration was added to the code, and in development the API applied pending migrations and synced indexes at startup (`DB_AUTO_MIGRATE`, default on in development).
- **What it did:** added one legacy automation (the YouTube trigger), set that trigger's `managed: true` and created the `automation_trigger_unique` index.
- **What it didn't do:** delete anything or touch any run.
- **Owner's choice:** keep it.

The same investigation found two more things:
- A second worker, `applys-MacBook-Pro.local-23215` (macOS, process 23215, started 2026-12-03 07:25 UTC, still running), is connected to the development database. The owner does not recognize it.
- The application's database user has the Atlas `atlasAdmin` role.

**Decision.**
- **Never on startup.** The API never runs migrations or index sync against a real database on startup or restart (`startupMigrationPolicy`, `packages/db/src/migration-policy.ts`). `DB_AUTO_MIGRATE=true` is honored only when every host of the database URI is this machine (the in-memory databases of the E2E, performance and soak harnesses). Otherwise it is refused with a warning, and pending migrations are logged by name.
- **Dry run by default.** `pnpm db:migrate` is a dry run: it shows every document each pending migration would add or change, and writes nothing. Applying needs `pnpm db:migrate -- --apply`, and is done only after the owner has seen:
  1. the backup confirmation,
  2. the dry run,
  3. the affected records,
  4. the risks,

  and has approved.
- **Backup fix.** `pnpm db:backup` and `db:restore` no longer receive a stray `--` as the folder name: that bug wrote a backup into `packages/db/--`, outside the git-ignored `.data` folder.
- **The unrecognized worker is blocked at the database.**
  - A validator on `jobs` (moderate) refuses any job whose `workerId` starts with `applys-MacBook-Pro.local`.
  - A validator on `locks` (strict) refuses that holder.
  - Verified by three rejected writes: claiming a job, taking a lock, renewing its lock. The owner's PC worker took over the scheduler and alert-evaluator locks.
  - The validators were the first on both collections. Undo with `collMod` and `validator: {}`.

**Consequences.**
- Production keeps its explicit pre-deploy step (`render.yaml`, unchanged). On a host without a pre-deploy step, migrations must be run by hand after review.
- **The validators are a stopgap.** The other machine holds the database connection string with `atlasAdmin`, and very likely the master key: it created the Gemini connection, which needs the master key to encrypt. The lasting fix needs the owner (docs/SECURITY.md §5):
  1. Rotate the Atlas database user's password.
  2. Give the app a user limited to `readWrite` on its database.
  3. Rotate `TRIGGERX_MASTER_KEY` (`pnpm secrets:rotate`) and the Gemini API key.
  4. Sign out the sessions created from that Mac.

## ADR-044 — One task experience: Dashboard, Tasks, Settings; the planner (increment 1)

**Status:** Accepted (2026-12-05), at the owner's request ("Simplify the entire workflow experience"). Refines the simplified-automations design (ADR-042).

**Decision.**
- **Navigation becomes Dashboard / Tasks / Settings.**
  - The Dashboard holds the create box (Name, Instruction, Target) and an overview.
  - **Tasks** merges automations, triggers, upcoming runs, runs and agent tasks.
  - Settings holds account, connections, notifications and system health.
  - Prompts, workflows, browser tasks, agents and triggers stay as internal engines with no page.
- **A task whose instruction states no timing runs once, immediately.** Never on an invented schedule: a timing phrase must be quoted from the instruction and agree with the structured timing (`validateTaskPlan`, `packages/core/src/tasks/plan.ts`).
- **The AI connection for tasks** is the workspace default (`tasks.defaultConnectionId`, admin-only, by ID) or the only enabled connection. With several and no choice, planning asks the admin to choose. Users never pick providers per task, and a failing connection is never replaced by another.
- **Planner.** `POST /api/tasks/plan` (admins and editors; folder and website targets admins only; provider-call rate limit) makes one interactive call to the assigned connection with a flat JSON Schema and temperature 0, plus at most one repair attempt.
  - It returns a checked plan, with the schedule rendered from the checked timing and the next three runs, or one clarifying question.
  - Failures are `502 planning_failed`, naming the connection. Nothing is saved.
- **Multi-step tasks and API targets (increment 3, proposed).** The plan is compiled into a small internal workflow run by the existing workflow engine (SSRF guard, checkpoints), instead of a second orchestrator. No workflow builder is shown.

- **Saving (increment 2).** `POST /api/tasks` takes the three inputs and the plan the user confirmed, and checks the plan again with `validateTaskPlan` (no second AI call). A task is an automation (`planStatus: planned`) that owns one managed trigger: a `manual` trigger fired at once when the instruction states no timing, or a `schedule` trigger with the checked schedule. Run, pause, resume and delete go through the task; deleting archives it and keeps its runs.
- **The `answer` engine (increment 2a).** The task owns a hidden prompt (`prompts.managedBy`), excluded from the prompt library and export and refused by the Prompts routes (409). The instruction is inserted as literal text (`{{` escaped). Results are stored, POSTed to a web address (existing webhook delivery) or emailed: a new `email` output action that becomes a `mailto:` delivery, sent by the worker's SMTP mailer (Settings → Email) with the delivery retries, **at least once** (RELIABILITY.md).

- **Folder tasks (increment 2b).** A planned `agent_folder` task owns an `agent_task` trigger (one attempt, `skip_if_running`, missed slots skipped). Its run input carries the folder, the plan's steps, limits and host checks (`agentRunInput`). The worker (`agents/folder-guard.ts`) resolves the folder on its real path inside `OPENCODE_WORKSPACE_DIR`, copies it first (5,000 files / 200 MB), tells the agent it may overwrite but never delete or rename, fails the run on any write outside the folder (real path, after each tool call; audited `agent.outside_write`), checks `file_changed` by hash and time, and restores changed files when a run fails. Copies are kept 7 days (retention job).

**Consequences.**
- Increments: 1 planner (done), 2a saving and the `answer` engine (done), 2b folder tasks on the OpenCode agent (target folder, overwrite rules, pre-run copy and restore, outside-write detection, `file_changed`), 2c website tasks, 2d Facebook tasks from the plan, 3 internal workflows for API and multi-step tasks, 4 the Dashboard / Tasks / Settings interface (old pages leave the menu), 5 desktop live mode and cleanup.
- Until 2c–2d land, website and Facebook tasks can be planned but saving them is refused with a clear message.
- Folder tasks still run on OpenCode's configured model (`OPENCODE_MODEL`, ADR-041), not yet on the connection assigned to the task (design §7.3). The allowed area is `OPENCODE_WORKSPACE_DIR` only (Settings → Desktop comes with increment 5), and the API cannot check a folder against it when saving: the worker checks it when the task runs.

## ADR-045 — The unrecognized-worker block as code; least-privilege check

**Status:** Accepted (2026-12-07), at the owner's decision during security remediation (PROGRESS D9).

**Context.** The 2026-12-05 block on the unrecognized Mac worker (ADR-043) was a hand-applied `collMod` on the old database. The owner moved to a new cluster and database without it, and asked for it to be restored there as an extra safeguard. The new database user still had `atlasAdmin`.

**Decision.**
- `packages/db/src/worker-block.ts` holds the same rules as reviewed code: `jobs` (`moderate`) and `locks` (`strict`) refuse documents whose `workerId` or `holder` matches `^applys-MacBook-Pro\.local`. `pnpm db:worker-block` shows the state; `-- --apply` and `-- --remove` change it. The command reads the rules back to confirm them, and refuses to replace or remove rules it did not create. It explains a missing `collMod` privilege.
- `pnpm db:ping` reports the connection's roles (`connectionStatus`) and warns about anything beyond `readWrite` on the configured database.
- Tests: `worker-block.test.ts` uses the real lease code; `mongo-queue.test.ts` uses the real job claim, which is refused with code 121 and leaves the job untouched for other workers. `access.test.ts` covers the role check.

**Consequences.**
- Applied to the new development database on 2026-12-07, while the app user could still change collection rules. After the switch to a `readWrite` user, re-applying (after a restore, for example) needs a user with `collMod`.
- The block is defence in depth only. Revoking the worker's credentials is what ends its access.
- **Amendment (2026-12-08, owner's decommission request).** The block also covers `workers` (heartbeats, `strict`): a document whose `_id` **or** `hostname` matches the pattern is refused, so the Mac cannot register as an online worker under any worker ID (the scheduler, alerts and agent-task routing read heartbeats). The `jobs` and `locks` rules are unchanged. Applied to `aivanta` on 2026-12-08 and read back as BLOCKED on all three; this PC's worker kept heartbeating. Test: `worker-block.test.ts` (its own ID and a renamed ID from the Mac's host refused with 121; other workers and record removal unaffected).

## ADR-046 — Website tasks: Playwright MCP behind a per-run proxy, one browser per PC (increment 2c)

**Status:** Accepted (2026-12-07). Implements design §7.2 and the Phase 1 findings R-1 to R-4.

**Decision.**
- **Saving.** A planned `agent_website` task is saved like a folder task: an `agent_task` trigger, admins only, one attempt, missed slots skipped. Its run input carries the website, the optional saved sign-in, the plan's steps and limits, and `page_contains` / `agent_report` checks. The planner refuses a saved sign-in that does not exist.
- **Per-run proxy (`apps/worker/src/agents/site-proxy.ts`), the security boundary (R-4).**
  - It allows only the target host and its subdomains, plus the saved sign-in's domains.
  - It applies the same address rules as browser tasks: private or loopback hosts only if an admin allowed them (Settings → Network); link-local and cloud-metadata addresses never.
  - It resolves each host once and connects to the checked address, so DNS rebinding cannot redirect it.
  - It does not follow redirects; the browser's next request is checked again.
  - HTTPS (`CONNECT`) is tunnelled only to allowed hosts on 443 or the target's own port. Everything else is refused: other sites, this PC's own services, Chromium's background traffic, and WebSocket upgrades over plain HTTP.
- **Browser.**
  - Playwright MCP 0.0.86 is registered with OpenCode for the run only (`PUT`/`connect`/`DELETE /api/experimental/mcp/aivanta_browser`, `codemode: false`, R-2) and removed afterwards, whatever happened.
  - It is started through `mcp-launcher.mjs`, which passes only `SystemRoot`, `windir`, `PATH`, `PATHEXT`, `PLAYWRIGHT_BROWSERS_PATH` and per-run temp folders (R-1).
  - Flags: the project's Chromium (R-3), `--isolated`, `--sandbox`, `--no-webmcp` (no tools offered by web pages), `--block-service-workers`, the run's proxy and output folder.
- **Session.**
  - Deny-by-default, then allow 11 browser tools: navigate, back, snapshot, click, type, fill form, select option, press key, hover, wait, screenshot. No `evaluate`, run-code, upload, PDF, tabs or file tools.
  - The session folder is an empty per-run folder.
  - The prompt forbids purchases, payments, account changes, deletions and form submissions unless the instruction asks for that exact action. It treats page text as information, not instructions.
- **Saved sign-in.** Decrypted into `<run>/website/sign-in.json` for the run only, and deleted when it ends.
- **One browser per PC.** The engine's slot `website:<hostname>` (capacity 1) keeps other website runs queued. Waiting does not count against their timeout, they can be cancelled, they log "Waiting for the browser", and the agent wait limit still applies.
- **Checks and evidence.**
  - `page_contains` reads the agent's final `browser_snapshot`. It is labelled page evidence from the browser, not an independent check.
  - Screenshots in the output folder become run artifacts.
  - The run log ends with the proxy's allowed and blocked counts and the blocked hosts.
- **Dependency.** `@playwright/mcp` 0.0.86, pinned. Every release depends on an alpha Playwright, so it runs our pinned Chromium 1255 via `--executable-path`. It is used only for website tasks on the owner's PC.

**Consequences.**
- Website tasks need the native OpenCode runtime (the container runtime is refused with a clear message).
- In Playwright MCP 0.0.86, navigation responses link the page snapshot as a file. The agent reads pages with `browser_snapshot`, which returns them inline, and the prompt says so.
- Verified with a real Chromium and the real Playwright MCP: `site-proxy.test.ts` and `website-mcp.test.ts` show other sites, redirects away, `127.0.0.1`/`localhost` and `file:` all refused, with 0 hits on the other servers.

## ADR-047 — Without a shared domain, the dashboard proxies the API through Vercel

**Status:** Accepted (2026-12-09), the owner's choice (option B) after sign-in failed on the hosted deployment.

**Context.** The dashboard runs at `https://aivanta-xyz.vercel.app` and the API at `https://aivanta-67tr.onrender.com`. Both `vercel.app` and `onrender.com` are on the public suffix list, so browsers treat them as separate sites. The `SameSite=Lax` session cookie was stored at sign-in but never sent on the dashboard's API requests. Every request then answered 401, and users saw "Your session has ended".
- **Checked on the live API:** CORS for the dashboard origin was correct (`allow-origin` matched, `allow-credentials: true`).
- **Rejected, `SameSite=None`:** it weakens CSRF protection, and Safari and browsers that block third-party cookies would still refuse it.
- **Not yet available, own domain:** the long-term fix (deployment guide §5), but there is no domain yet.

**Decision.**
- `apps/web/vercel.json` rewrites `/api/(.*)` and `/ready` to the Render API, before the SPA fallback.
- Vercel's `VITE_API_URL` is the dashboard's own address. The browser talks to one origin, and the cookie stays `SameSite=Lax` and first-party.
- `render.yaml` sets `TRUST_PROXY_HOPS=2`: Vercel's proxy, then Render's.
- The CSP is unchanged. `connect-src` is built from `VITE_API_URL`, now the dashboard's own origin, and the header still names no API address.
- Webhook URLs keep using `PUBLIC_API_URL` (Render directly).
- Local development is unchanged.

**Consequences.**
- **Spoofable IP for direct callers.** Requests sent straight to Render can set the client address the API sees. This affects per-IP rate limits and logged IP addresses, not the per-account sign-in lockout or per-webhook limits.
- **Hard-coded API address.** The Render address is written in `vercel.json`.
- **Live updates go through Vercel.** The run streams pass through the proxy and reconnect if Vercel closes them. To be confirmed on the live deployment (guide §8).
- **Undo with a domain.** Moving to `app.`/`api.` names on one domain removes the rewrites and returns `TRUST_PROXY_HOPS` to `1` (guide §5.1).
