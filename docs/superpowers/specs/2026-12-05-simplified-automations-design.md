# Simplified automations: Name, Instruction, Target

**Status:** Approved by the owner (2026-12-05). Phase 1 (verification spikes) is complete and approved; its findings are mandatory requirements in §16. Phase 2 is in progress.
**Owner's goal:** "Name. Instruction. Target. Aivanta handles the rest."
**Supersedes:** the four-phase "Live Desktop Execution Mode" plan discussed on 2026-12-05. Desktop mode is folded in here as an automatic capability (§9).

> **Owner update (2026-12-05, ADR-044):** navigation is **Dashboard / Tasks / Settings** (Tasks merges automations and runs); a task with no timing in its instruction **runs once, immediately**; API targets and multi-step tasks compile into internal workflows on the existing engine (increment 3). Implementation order: 1 planner (done), 2 create/run/schedule, 3 internal workflows, 4 interface, 5 desktop mode and cleanup.

## 1. Intent

Aivanta should feel like a simple, intelligent automation tool. A user describes what they want done (Instruction) and where (Target), gives it a Name, and Aivanta decides everything else:
- the execution engine;
- when it runs;
- whether it is shown on the desktop;
- which connection it uses;
- how success is verified;
- timeouts, retries and reporting.

The product has three places:
- **Automations**: create, edit, pause, resume, run, manage.
- **Runs**: what actually happened (status, progress, results, logs, cancel).
- **Settings**: account, connections, application settings.

Why the owner wants this:
1. Confidence that Aivanta really executes tasks.
2. Live demonstrations of Aivanta operating the computer.
3. The ability to watch, intervene and cancel.

Users should not have to learn what triggers, prompts, workflows, browser tasks and agent tasks are. Those become internal capabilities.

### Goals
- Every automation is created with exactly three inputs: **Name, Instruction, Target**.
- Aivanta plans the automation with the AI connection assigned to it, shows the plan back in one plain sentence, and validates it with deterministic rules before saving.
- Real execution only: OpenCode for folders and websites (websites through Playwright's browser tools), the existing Facebook publisher, and the existing prompt engine for answers. Nothing is ever simulated.
- Existing automations, triggers, runs and data keep working. Nothing is deleted from the database.
- Live Desktop Mode is a global setting, not a form field.

### Non-goals
- No new AI provider. The Claude API is not added (owner's decision), although the existing `anthropic` adapter stays available like every other configured provider.
- No new user-facing workflow builder. Multi-step instructions are carried out by the agent.
- No billing, multi-workspace UI, or hosted desktop mode. Desktop windows exist only on the owner's PC.
- No deletion of backend modules, collections or records in this project. Obsolete UI code is removed only in the last phase, after the replacement passes its tests.

### Anti-goals (a failure even if it "works")
- An automation that runs on a schedule the user never stated.
- A plan made, or a task run, with a different provider than the one assigned, after a failure ("silent substitution").
- Text that claims work was done when no tool did it.
- Saving or editing an automation creates a second trigger.
- Provider keys, the master key or the MongoDB URI reaching the browser, a log or a command line.
- A creation form that grows "advanced" technical fields again.

## 2. Constraints (from CLAUDE.md and the owner)

- Locked stack, independence rules and delivery guarantees (CLAUDE.md §2) stay. Two changes need approval and an ADR, and are requested by this design:
  - **R1.** The API may make one more kind of interactive, user-initiated provider call: **planning an automation**, hard timeout 60 s. It joins "test connection" and the prompt playground under §2.3 rule 6.
  - **R2.** New dependency **`@playwright/mcp`** (Microsoft's official Playwright MCP server), used by OpenCode for website targets.
- Delivery guarantees as in §2.6:
  - Runs are deduplicated per slot or key.
  - Jobs are at-least-once.
  - Agent and browser actions are external actions: at-least-once at best, never "exactly-once".
- **Correction after review.** `maxAttempts: 1` alone does **not** stop an agent run from repeating. `startAttempt` re-executes recovered runs (`packages/db/src/repositories/execution.ts:96-137`), and `deferAttempt` hands a run back on shutdown (`apps/worker/src/engine/engine.ts:223-228`).
  - *Builder's call:* recovered or deferred attempts of `agent_task` runs are **failed** with `worker_lost` ("The worker stopped during an agent run; it was not repeated because agent actions may not be safe to repeat"). They are not re-executed.
  - This is stricter than §2.6 allows, and matches ADR-039's intent.
- No commits, pushes, deployments or production changes. No destructive migrations.

## 3. Approaches considered

| | Approach | Trade-off | Chosen? |
|---|---|---|---|
| 1 | **An AI plans, the Target sets the limits; OpenCode executes** (websites through Playwright MCP) | Only option where three inputs work for websites. Needs R1 and R2. | **Yes** (owner, 2026-12-05) |
| 2 | Fixed rules, no AI at save; websites limited to "read and summarize" | Predictable, no new dependency; cannot click or type on websites; misses unknown timing phrases | No |
| 3 | An AI writes step lists for the existing browser engine | No new dependency; steps written blind break on first run | No |

**Owner's correction (mandatory):**
- Planning is **provider-agnostic**. Each automation uses the AI connection and model assigned to it through Aivanta's provider configuration. Gemini is not hard-coded.
- A failure is never silently replaced by another provider.
- OpenCode is an execution engine, not the planner.

## 4. User experience

### 4.1 Navigation

```
Automations   (list → detail → new/edit)
Runs          (summary strip + list → run detail)
Settings      (Profile · Connections · Desktop · Notifications · Users · Security ·
               API tokens · Audit log · System health · Appearance)
```

### 4.2 Creating an automation (the only creation journey)

```
┌ New automation ──────────────────────────────────────────────┐
│ Name         [ Morning sales summary                       ] │
│ Instruction  [ Every weekday at 9am, read sales.csv and     ]│
│              [ write a short summary to summary.md          ]│
│ Target       [ 📁 D:\Aivanta-OpenCode-Test\Reports      ▾  ] │
│                                                              │
│                                  [ Plan it ]                 │
└──────────────────────────────────────────────────────────────┘
          ↓ (assigned AI plans it, Aivanta validates)
┌ Aivanta will… ───────────────────────────────────────────────┐
│ Every weekday at 09:00 (Asia/Kolkata), read sales.csv in     │
│ Reports and write summary.md, using the agent.               │
│ Done when: summary.md exists and is not empty.               │
│ "Every weekday at 9am" → weekdays 09:00                      │
│                         [ Back ]  [ Save and turn on ]       │
└──────────────────────────────────────────────────────────────┘
```

**Target** is one field: a picker with a search box. It offers:
- **A folder** (admins only). Any folder inside the agent folders allowed in Settings → Desktop (default: `OPENCODE_WORKSPACE_DIR`).
  - The list comes from the **local PC's worker**: it publishes its allowed roots and their sub-folders (depth 3, at most 500 entries) to MongoDB in its heartbeat.
  - The API never reads the PC's disk, and the UI cannot type arbitrary system paths.
  - When the PC's worker is offline, the picker says so (§8.3).
- **A website** (admins only). Paste a URL; the site (origin) becomes the allowed scope. An optional saved sign-in appears as a sub-choice when one exists for that site.
- **A Facebook Page.** From Settings → Connections.
- **A web address that receives the result.** An outbound webhook URL (journey 4).
- **Email me the result.** Uses SMTP from Settings → Notifications.
- **Just show me the result.** Shown in Runs.

**Roles (owner decision 4).**
- Only **admins** can plan, create, edit, run, re-run or delete folder and website automations. The API enforces this by target kind on every route; the picker simply hides those kinds for editors.
- Editors keep today's rights for the other target kinds; viewers stay read-only.

**Clarification.** If the planner says the input is not enough, the UI shows one question with a text box. The answer is appended to the Instruction (`… — <answer>`), and the automation is planned again. There are still only three inputs.

**Saving.** "Save and turn on" stores the automation with its validated plan.
- If there is no schedule, the automation is manual and gets a **Run now** button.
- "Save as draft" keeps it off.

### 4.3 Automation list and detail

- **List** (merges today's Triggers, Upcoming and Automations lists):
  - Columns: Name, Target, When, Next run, Last run (status), Controls.
  - Controls: Run now / Pause / Resume.
- **Detail:**
  - The plan sentence, "Done when", Target, the assigned connection and model (read-only line with a "Change" link to Settings), and recent runs.
  - Actions: Run now, Pause/Resume, Edit (the same three inputs, then plan again), Delete.
  - Engine-specific panels (read-only unless noted):
    - Facebook automations: posts and approvals (today's execution sheet).
    - Inbound-webhook automations: URL and signing secret.
- **Legacy automations** (adopted from existing triggers, §8): show "Runs prompt 'X'", "Runs workflow 'Y'" or "Runs browser task 'Z'" as their plan sentence. The engine-specific editors stay reachable from there (§6).

### 4.4 Runs

- A summary strip, from today's Dashboard: runs in the last 24 h, success rate, failing automations, next runs.
- The existing list and run detail, with Cancel (authoritative) and Run again. Run again is blocked for Facebook runs, which would publish again (fixes audit flag 4).
- Run detail gains a "Shown on desktop: yes / no (reason)" fact (§9).

### 4.5 Settings (consolidated)

| New page | Comes from |
|---|---|
| Profile | Profile |
| **Connections** | Providers page; Publishing accounts (Facebook Pages); Browser sessions ("Saved sign-ins"); Secrets |
| **Desktop** (new) | Live Desktop Mode and agent folders (§9) |
| **Notifications** | Alerts → simplified: "Tell me when an automation fails / Aivanta is unhealthy" plus channels; Email (SMTP) |
| Users, Security, API tokens, Audit log, Appearance | unchanged |
| **System health** (admin) | Monitoring page, plus Pricing, Network (private hosts) |

Default AI connection: Settings → Connections marks one connection **Default for new automations**. With exactly one enabled connection, it is the default automatically.

## 5. Provider assignment, planning and failure handling

### 5.1 Assignment
- Each automation stores `ai: { connectionId, model }`. It is set at creation to the workspace default (`settings` key `automations.defaultConnection`), or the only enabled connection.
- It can be changed on the automation's detail page (one select, outside the three-input form).
- Planning and every AI step of execution (the answer engine, the Facebook writer, and the OpenCode session model) use **this** connection and model.
- Any configured provider type can be assigned: gemini, openai, anthropic, openrouter, openai_compatible, mock (tests only).
- **Engine compatibility**:
  - The agent engine needs a connection OpenCode can use (§7.3).
  - Plan validation rejects a plan whose engine cannot run with the assigned connection, with a clear message (e.g. "The agent cannot use the Mock provider"). It never swaps the connection.
  - *Builder's call:* in `NODE_ENV=test` only, a Mock connection may drive the agent engine against the fake OpenCode server, so E2E can cover folder automations (§11).
- Agent runs record the assigned connection and model in `run.provider` / `run.model`. Today the field is `null` (`agent-executor.ts:328`).

### 5.2 The planner (provider-agnostic)
- **Where:** `POST /api/automations/plan` (API, interactive, hard 60 s; R1). Admins, plus editors for non-agent target kinds (§4.2).
  - Rate-limited per user.
  - No background work: it returns a plan, nothing is saved until the user saves.
- **How:** through the existing `packages/providers` adapter for the assigned connection.
  - `generate` with `responseFormat: { type: 'json', schema: planJsonSchema }`, temperature 0, maxTokens about 1,500.
  - The key is decrypted in the API exactly as for "test connection". The browser never sees it.
- **Input to the model:**
  - Name, Instruction and the Target's **description**: kind, folder path, site origin, Page name or destination kind.
  - The user's timezone, today's date, and the engines allowed for that target.
  - It never receives file contents, page contents, secrets or keys.
- **Output: `AutomationPlan`** (zod in `packages/shared`, also emitted as JSON Schema):
  - `summary`: one sentence, at most 300 characters.
  - `engine`: `agent_folder` | `agent_website` | `answer` | `social_post`.
  - `steps`: up to 10 short lines, for display and for the agent prompt.
  - `constraints`: strings, e.g. "only inside Reports", "do not submit forms".
  - `timing`:
    - `null`, or `{ phrase, kind: 'once' | 'weekly' | 'interval' | 'cron' | 'webhook' | 'after', … }`.
    - `phrase` must be quoted from the instruction.
    - `after` means after another named automation succeeds or fails.
  - `verification`: up to 3 of:
    - `file_changed {path}`: changed **during this run** (owner decision 2)
    - `file_exists {path}`
    - `file_contains {path, text}`
    - `page_contains {url, text}` (the agent must report it, and a final page snapshot is recorded)
    - `agent_report` (the weakest; labeled as such)
  - `social`: only for Facebook. Topic, language, tone, audience, hashtags 0–15, `requireApproval`.
  - `clarification`: `null`, or one question.
- *Builder's call:* `planJsonSchema` is **flat**: no `oneOf`/`anyOf` unions. Discriminators are enums, variant fields are optional, and nullable is expressed the same way for every provider. This fits OpenAI strict mode and Gemini's `responseSchema` alike. The zod schema then enforces the variants. A test runs the schema through each adapter's request builder.

### 5.3 Independent validation (deterministic, in `packages/core`)
1. Schema valid. A failure gets **one** repair attempt with the same connection, given the validation errors; then a planning error.
2. `engine` is allowed for the target kind:
   - folder → `agent_folder`
   - website → `agent_website`
   - Facebook Page → `social_post`
   - webhook, email or show-me → `answer`
3. **No invented schedules.**
   - `timing.phrase` must appear verbatim (case-insensitive, whitespace-normalized) in the Instruction.
   - The structured timing must pass the existing schedule validator (`validateSchedule`, Luxon/cron-parser) in the user's timezone.
   - Otherwise timing is dropped, the automation becomes manual, and the confirmation says "No timing found: runs when you press Run now".
   - **Consistency** (after review): a quoted phrase is not enough on its own.
     - The confirmation always renders the schedule from the **structured** timing (`describeSchedule` and the next 3 fire times), never from the model's `summary`. The user approves what will actually run.
     - Sanity rules reject mismatches: an interval or cron firing more often than hourly needs "minute", "second" or "hour" in the phrase; weekdays named in the timing must be named, or covered by "weekday", "daily" or "every day", in the phrase; a once-time must match a date or time word in the phrase.
4. Verification paths must pass `workspacePathSchema`, relative to the target folder. Verification URLs must be inside the target's origin.
5. Constraints are display-only, and are added to the agent prompt as rules. Enforcement is by tools and permissions (§7), never by trusting the plan.
6. **Aivanta sets the run policy, never the model:**

   | Engine | Attempts | Timeout | Concurrency |
   |---|---|---|---|
   | `agent_folder` / `agent_website` | 1 | 10 min | skip if running |
   | `answer` | 3 (exponential) | 2 min | allow |
   | `social_post` | today's values | today's values | queue |

7. A `clarification` blocks saving until it is answered.

### 5.4 Provider failure handling (no silent substitution)

| Situation | Behavior |
|---|---|
| Planning call fails (auth, rate limit, network, 60 s timeout, provider error) | The form keeps the three inputs and shows "<Connection name> could not plan this: <normalized error>". Buttons: **Try again**, **Save as draft**. A draft has no plan and cannot run. **No other connection is called.** |
| Invalid plan after one repair attempt | Same as above, with "The plan did not pass Aivanta's checks: <reason>". |
| Assigned connection disabled or deleted later | Existing plans stay. Runs that need AI fail with "Connection '<name>' is unavailable". The automation shows a warning and an alert fires (existing alert path). Never re-planned or switched automatically. |
| Provider fails during execution (answer, Facebook, agent model) | The run fails with the normalized provider error; the retry policy is as in §5.3. Nothing switches provider. |
| OpenCode lacks the assigned connection (§7.3) | The run fails: "The agent is not loaded with connection '<name>'; restart it with `pnpm opencode:start`". |

Tests prove that no request reaches any other provider (§11).

## 6. Mapping today's features to the new model

| Today | New role | User-facing? | Fate |
|---|---|---|---|
| Automations (Facebook) | Engine `social_post`; target = Facebook Page | Merged into Automations | **Consolidate.** Its long form is replaced by the three inputs plus the planner's `social`; existing records keep their stored fields. |
| Triggers (wizard, list, detail, upcoming) | Internal scheduler: every automation owns exactly one trigger | No | **Remove UI** (last phase); keep module, API (restricted, §8.3) and scheduler. |
| Agent tasks page | Engine `agent_folder` | No | **Remove page**; existing agent runs stay in Runs. |
| Prompts (editor, playground, versions, import/export) | Engine `answer` uses an internal *managed* prompt per automation | Only via legacy automations | **Hide**; existing prompts keep working; editor reachable only from a legacy automation's detail. |
| Workflows (builder, templates) | Existing workflows run as legacy automations | Only via legacy automations | **Hide**; no new workflows from the UI. |
| Browser tasks (step editor) | Existing tasks run as legacy automations; new website work uses `agent_website` | Only via legacy automations | **Hide**; the executor and pool stay. |
| Dashboard | Summary strip on Runs | Merged | **Remove page.** |
| Monitoring | Settings → System health | Moved | **Consolidate.** |
| Alerts | Settings → Notifications (simplified rules plus channels) | Moved | **Consolidate**; existing rules keep working. |
| Providers | Settings → Connections | Moved | **Consolidate.** |
| Publishing accounts, browser sessions, secrets | Settings → Connections | Moved | **Consolidate.** |
| Pricing, Network, Email (SMTP) | System health / Notifications | Moved | **Consolidate.** |
| Run-now paths (7 today) | Automation **Run now** + Runs **Run again** | — | **Consolidate**; old endpoints stay for legacy items and API tokens. |
| Inbound webhooks, after-another chains | Planner `timing.kind = webhook | after` | Detail panel | **Keep** as internal trigger types. |

"Remove completely" in this project means removing **UI code and menu entries** in the last phase. Backend modules, collections and records stay.

## 7. Execution engines

### 7.1 `agent_folder` (OpenCode, existing executor, extended)
- The session directory is the **target folder**. It must be inside an allowed agent folder (Settings → Desktop; the default is the current `OPENCODE_WORKSPACE_DIR`).
- The worker re-checks this at run time with `realpath`, so symlinks or junctions cannot escape.
- Prompt: the existing workspace rules, the plan's steps and constraints, then the user's Instruction verbatim.
- Permissions: today's deny-by-default file-tool set (ADR-039/040).
- **Files (owner decision 2).**
  - **Allowed:** create and overwrite files inside the authorized target folder.
  - **Never:**
    - Delete anything. There is no delete tool, and shell, bash and every tool not on the allow-list are denied.
    - Rename anything.
    - Write outside the target folder.
  - The agent's prompt rule changes from "do not overwrite" (`agent-executor.ts:78`) to "you may create and overwrite files inside this folder; never delete or rename files; never touch anything outside it".
  - Legacy `agent_task` runs keep today's never-overwrite rule.
- **Writes outside the target are detected and fail the run.** OpenCode's `external_directory` deny rule is the first line, but natively it is not an operating-system boundary (ADR-040). After every tool event, the worker resolves the path of each write or edit call (`realpath`). Any path outside the target fails the run: "The agent wrote outside the authorized folder: <path>". The run is flagged in the audit log.
- **Existing data is preserved if the run fails.**
  - Before the agent starts, the worker copies the target folder's files to `.data/agent-runs/<runId>/before/` and records their SHA-256 hashes.
  - Limits: 200 MB and 5,000 files. A larger folder is refused with "This folder is too large to protect; choose a smaller folder".
  - If the run fails, is cancelled or times out, every file the run **changed** is restored from that copy. Files the run **created** are kept, never deleted, and listed in the run log.
  - On success the copy is kept for the existing retention period (7 days), for manual recovery, then removed by the retention job.
- **Verification** is the existing independent host check, generalized to the plan's `verification` list:
  - `file_changed {path}`: the file exists, its modification time is at or after the run start, **and** its SHA-256 differs from the pre-run hash (or it did not exist before). Yesterday's file can no longer pass.
  - `file_exists` and `file_contains` are as today.
  - The "must not exist before" check (`agent-executor.ts:208`) applies only to legacy agent tasks.
- The session model is pinned to the assigned connection (§7.3).
- *Builder's call:* agent targets cannot be webhook-triggered. A webhook payload in an agent prompt would let outside callers steer an agent on this PC. The planner rule maps `timing.kind = webhook` to the `answer` engine only.

### 7.2 `agent_website` (OpenCode + Playwright MCP; R2)
- **One active website automation per PC (owner decision 5).**
  - In Playwright MCP, the origin allow-list, storage state, isolation and output folder are fixed when the server starts. So the worker (re)starts the MCP browser for **each** run with that run's settings, then stops it when the run ends.
  - Other website runs **wait** for a shared limiter slot `website:<hostname>` (capacity 1, the existing `limiters` mechanism used by the `queue` concurrency policy).
  - Time spent waiting does not count against the run's timeout. Cancel works while a run is waiting. Waiting runs are listed as "Waiting for the browser" in Runs.
  - Each run gets a clean browser profile; no cookies are shared between runs.
- **Tool-level permissions (after review):** each session allows only named browser tools: navigate, back, snapshot, click, type, fill form, select option, press key, hover, wait, screenshot. It **denies** `browser_evaluate`, `browser_run_code`, file upload, PDF save, install and tab tools beyond the first tab, plus all file tools.
  - Page-driven prompt injection then cannot reach code execution on the host.
  - The session directory is an empty per-run folder in `.data/agent-runs/<runId>`.
- **Network scope is enforced, not just checked** (after review). *Builder's call:* Chromium is started with `--proxy-server` pointing at a small per-run forward proxy in the worker.
  - The proxy allows only the target's origin and its subdomains, plus the origins attached to the chosen saved sign-in (set by an admin in Settings → Connections, e.g. an SSO domain).
  - It applies the existing SSRF/private-address rules and refuses everything else.
  - The model never sets origins. The final-URL record stays as evidence only.
- Sign-in: when a saved sign-in exists for that origin, its storage state is decrypted by the worker into a per-run file passed to MCP. The file is deleted at the end of the run. The model never sees it.
- Rules in the prompt: no purchases, payments, account changes, deletions or form submissions unless the Instruction explicitly asks for that exact action.
- Verification: `page_contains` or `agent_report`.
  - `page_contains` comes from the agent's final snapshot, recorded as an artifact. It is **page evidence** reported through OpenCode, not an independent host check, and the run output labels it that way.
- A final screenshot is stored as a run artifact (existing artifact store).

### 7.3 OpenCode and the assigned connection
- **Preferred (verify in spike S1):** `pnpm opencode:start` registers **one OpenCode provider per enabled Aivanta connection that OpenCode can use**.
  - The provider ID is `aivanta-<connectionId>`, its base package is mapped from the type (gemini → google, openai, anthropic, openrouter, openai_compatible → OpenAI-compatible with its base URL), and its key comes from `{env:AIVANTA_KEY_<connectionId>}`.
  - Keys are decrypted by the IPC helper (ADR-041) and passed only through OpenCode's environment.
  - The worker pins each session to `aivanta-<assigned connectionId>/<assigned model>`.
- **Fallback, if S1 fails:** one key per provider type.
  - This replaces today's single `OPENCODE_MODEL` key (`scripts/opencode/common.mjs` loads exactly one).
  - The start command records which connection was loaded per type in the `settings` collection (IDs only).
  - The worker refuses a run whose assigned connection differs, with the §5.4 message.
- **Mock connections** cannot drive the agent outside tests (§5.1). Tests use the existing fake OpenCode server.
- *Builder's calls (after review):*
  - **Only connections assigned to at least one agent automation** are loaded into OpenCode, not every enabled connection.
  - The MCP browser process is started through a launcher that gives it a minimal environment with no `AIVANTA_KEY_*` variables. S2 confirms whether OpenCode passes its environment to MCP children.
  - `openai_compatible` connections are loaded only if their base URL passes the SSRF guard when OpenCode starts. OpenCode's own calls bypass Aivanta's guard, so the check moves to start time.
  - `OPENCODE_MODEL` becomes optional: the model for legacy agent-task runs only. New automations always use their assignment.

### 7.4 `answer` (existing prompt engine)
- Saving an `answer` automation creates or updates one internal, managed prompt.
  - `prompts.managedBy = automationId`, hidden from lists.
  - The template is built from the plan's steps and the Instruction. The connection and model are the assigned ones.
- Its trigger targets that prompt. Output actions are derived from the target:
  - webhook → existing `webhook` output action;
  - email → new `email` output action using existing SMTP and notifier code;
  - show me → `store`.

### 7.5 `social_post` (existing)
- Unchanged executor.
- The automation's `content` and options come from `plan.social`.
- `requireApproval` defaults to **true** unless the Instruction says to publish automatically.

### 7.6 Legacy engines
Existing prompts, browser tasks and workflows run exactly as today through their adopted automations' triggers (§8).

## 8. Data model, scheduler and migration

### 8.1 Generalized `automations` collection (same collection, additive fields)
- New fields:
  - `targetSpec {kind, ...}`
  - `instruction`
  - `plan` (`AutomationPlan`), `planStatus` (`planned` | `draft` | `legacy`), `plannedAt`, `planConnectionId`
  - `ai {connectionId, model}`; the field already exists for Facebook
  - `engine`
  - `managedPromptId?`
  - `legacyTarget?` (`{type, id}` for adopted triggers)
- Existing Facebook fields are kept as they are. Facebook automations get `engine: 'social_post'` and `targetSpec {kind: 'facebook_page', accountId}`.
- **This is not purely additive (corrected after review).** `packages/db/src/models/social.ts` makes `content`, `ai.connectionId`, `platform`, `accountId` and `design` **required**. Code reads them unconditionally (`automations.service.ts` `summaries`/`toSummary`; worker `social/jobs.ts:83-85`). The work:
  - Make those fields required only when `engine = 'social_post'` (conditional `required`).
  - Split list and summary mapping per engine.
  - Guard the social worker paths on `engine`.
  - Existing documents already satisfy the conditional rules.
- **One trigger per automation, enforced by the database (audit flag 2).**
  - *Builder's call:* a **new, separately named** unique partial index `automation_trigger_unique` on `{workspaceId: 1, triggerId: 1}`, partial on `triggerId: {$type: 'objectId'}`. It sits alongside the existing non-unique index, which is left in place: dropping an index needs owner approval (`packages/db/src/indexes.ts`).
  - `triggerId` stays required for planned and legacy automations. A draft never had a trigger, so the field becomes conditional on `planStatus != 'draft'`.
  - Before the index is created, a dedupe check lists any existing duplicate `triggerId`s and stops with a report rather than failing the index build.
- **Triggers gain a stored `managed: boolean` field** (today `managed` is only a call option). `assertNotManaged` (`triggers.service.ts:167-176`) is rewritten to read it for every target type, not just `social_post`. Triggers use `deletedAt` for soft delete, not `archivedAt`.

### 8.2 One trigger per automation (no duplicates)
- Generalize today's automation pattern:
  - The trigger and automation IDs are generated up front.
  - The automation is inserted first, then its managed trigger (`managed: true`).
  - Edits always call `triggers.update` on the stored `triggerId`, never create.
- Changing between manual, schedule and webhook needs a different trigger type, which is immutable today.
  - *Builder's call (after review):* the triggers service has no transaction support, so this is **not** a transaction. It is **ordered, idempotent steps**, made crash-safe by the reconciler:
    1. Create the new managed trigger, **disabled**.
    2. Re-point dependents: other triggers' `event.sourceTriggerId` and `outputActions[].triggerId` move from the old trigger to the new one.
    3. Swap `automations.triggerId` with compare-and-set.
    4. Enable the new trigger if the automation is active.
    5. Soft-delete the old one (`deletedAt`). It has no dependents left, so `triggers.remove`'s dependents guard passes.
  - Old runs keep their old `triggerId`.
- **Crash safety:** a reconciler step in the worker's maintenance loop finds:
  - managed triggers with no automation pointing at them: it disables them, and finishes a half-done swap if the automation's `triggerId` already points at the new trigger;
  - automations whose trigger is missing: it recreates the trigger from the stored plan.

  Every repair is logged and audited. This also closes today's orphan gap.

### 8.3 API restrictions
- `POST/PUT /api/triggers` reject targets of type `social_post`, `agent_task` or a managed prompt (closes audit flag 1). Only the automations service creates managed triggers.
- Triggers can now target `agent_task`:
  - `TARGET_TYPES` gains `agent_task`.
  - `lookupTarget` resolves it to the automation (like `social_post`).
  - The run input is built at fire time from the automation's stored plan and instruction.
  - Runs record `target.type = 'agent_task'` as today.
- Rerun is blocked for `social_post` runs.
- *Builder's call (after review):* triggers that API tokens still create for prompts, workflows or browser tasks are **adopted automatically**. The triggers service creates a legacy automation for each in the same call, so nothing becomes invisible once the Triggers UI is gone.
- **Local-first (owner decision 1).**
  - Development and testing happen on the local Windows PC. The Render API and worker, the Vercel frontend and MongoDB Atlas stay as the future hosting architecture. `render.yaml`, `apps/web/vercel.json` and production settings are not changed or deployed.
  - **Agent jobs run only on the PC.** `agent_task` runs use their own queue lane, `agent_run`, like `browser_run` today. Only a worker that registered the agent executor claims that lane; a hosted worker without OpenCode never takes them.
  - Workers add `capabilities: ['agent', 'website', 'desktop']` to their heartbeat (an additive field), as applicable.
  - **When the PC's worker is unavailable:**
    - If no worker with the needed capability has a heartbeat in the last 60 s, the run log says "Waiting for your PC: no Aivanta worker with OpenCode is running". The automation's detail shows "Needs your PC: offline", and the existing alert path sends a notification.
    - The run waits up to 60 minutes (builder default), then fails with `worker_unavailable`. It never runs hours late by surprise.
- **Legacy and Facebook edits (after review).** *Builder's call:*
  - A legacy automation's Edit allows its name, timing and pause/delete.
  - A separate **"Rebuild from an instruction"** action re-plans it as a new automation, with a warning that it stops using the old prompt, workflow or browser task. The old item is kept, unlinked.
  - Re-planning a Facebook automation carries forward stored fields the plan cannot express: `groups` and `design.imageUrls`.

### 8.4 Migration `0004-adopt-legacy-triggers` (additive, idempotent)
- For each non-managed, non-archived trigger without an automation, insert an automation:
  - `planStatus: 'legacy'`, name = trigger name, `instruction` = trigger description or "Runs <target kind> '<name>'", `legacyTarget` = the trigger's target, `ai` = the target prompt's connection if any.
  - Then set `managed: true` on the trigger.
- Existing Facebook automations: set `engine`, `targetSpec` and `planStatus: 'legacy'`, with the plan sentence derived from stored fields.
- Nothing is deleted. Re-running is a no-op.
- The migration runner gains a **dry-run mode** (it has none today, `migrations/runner.ts`). It prints counts and the duplicate-`triggerId` report, and writes nothing. A pre-migration backup is taken with `pnpm db:backup`; **running it on the dev database requires owner approval**, per this document's approval.

### 8.5 Scheduler
Unchanged. It fires triggers as today. Timing from the plan maps 1:1 onto existing schedule kinds: `once`, `weekly`, `interval` and `cron` map to their schedule kinds, `webhook` to a webhook trigger, and `after` to an event trigger.

## 9. Live Desktop Mode (automatic capability)

- **Settings → Desktop** (admin):
  - Live Desktop Mode on/off (default off).
  - Show the agent terminal; show the browser.
  - Keep windows open after the run finishes (off: close 10 s after the end).
  - Open windows while a full-screen app or presentation is active (default off).
  - Agent folders (allowed roots).
- **Desktop state:**
  - The worker samples Windows' `SHQueryUserNotificationState` (verified on this PC on 2026-12-05) every 15 s, plus its session ID, and reports it in its heartbeat: `available`, `busy` (full screen, presentation or quiet time), `away` (locked, screen saver or switched user), or `no_desktop` (not Windows or not interactive).
  - *Builder's call:* the sample is taken by a short `powershell.exe` child process using the P/Invoke shown on 2026-12-05. No native Node addon, so no new dependency.
  - **Settings → Desktop** and each automation's detail show "Desktop windows: available / not available (reason)". The Dashboard is removed (§6).
- **Eligibility per run:** the mode is on, the engine is agent or website, the state is `available` (or `busy` with the setting on), and a slot is free.
  - Slots: one terminal and one browser **per machine**, as leases in the `locks` collection keyed `desktop:<hostname>:terminal` and `desktop:<hostname>:browser` (corrected after review: unkeyed leases would be global across workers). They are released when the run ends or the lease expires.
  - Otherwise the run executes hidden and logs "Not shown on desktop: <reason>". **Scheduled work is never delayed.**
- **Terminal: a watch-only viewer (owner decision 3).**
  - The worker opens `wt.exe` running Aivanta's viewer (`scripts/live-viewer.mjs`). It prints the run's **real** events and accepts no input; standard input is ignored.
  - **Where the events come from.** The viewer talks to neither OpenCode nor the Aivanta API. It reads one read-only, per-run feed from the worker's existing local health server: `GET http://127.0.0.1:4100/live/<runId>` (Server-Sent Events; R3).
    - The feed is authorized by a random, single-run token, passed **only in the viewer's environment**, which expires when the window closes.
    - The viewer holds no OpenCode password, Aivanta session or provider key, so it cannot send anything to the agent. The feed answers GET only.
  - **What the feed contains.** The worker builds it from OpenCode's real event stream (`GET /api/event`, filtered to the run's session) plus its own run events:
    - each tool call as it starts and finishes, with its name and target (file path or URL);
    - tool output, cut to 2 KB and passed through the logger's redaction list;
    - permission refusals and the agent's reply text;
    - status changes, the verification result and the final status.
  - **Reasoning is never shown.** Event types are filtered by an **allow-list**, so `reasoning` parts and any unknown type are dropped. The feed carries nothing the run's log could not.
  - Verified on 2026-12-05 that OpenCode emits tool activity live. Spike S4 records the exact event shapes.
  - **An interactive OpenCode terminal is deferred.** It will be considered only after a separate security test proves that typed input, the `!` shell shortcut and new-session features cannot bypass the session's deny rules.
- **Browser:** the run's MCP browser is started headed instead of headless (§7.2). Chromium is launched by the MCP server, a child of the OpenCode server running in the user's session. A per-run browser (§7.2) means Cancel closes only that run's browser.
- **Closing a viewer never cancels.** Aivanta's Cancel interrupts the session (existing), then closes the viewer and browser windows. Without "keep windows open", windows close 10 s after the run ends.
- **Limit:** works only while the worker and OpenCode run in the logged-in desktop session (`pnpm dev` or `pnpm worker:supervise` from a terminal). The Desktop settings page says so.

## 10. Architecture

```
 Browser (SPA) ── Name · Instruction · Target ──► API  POST /api/automations/plan
                                                   │  (interactive ≤60 s, R1)
                                                   │  adapter for the ASSIGNED connection
                                                   ▼
                                    AI provider (any configured type; no fallback)
                                                   │ AutomationPlan (JSON)
                                                   ▼
                              packages/core validatePlan()  ← target rules, verbatim timing,
                                                   │          paths/origins, policies
                    save ──► automations (+plan) ──┴──► one managed trigger (unique)
                                                   │
                                            MongoDB (definitions · runs · jobs)
                                                   │
                               worker: scheduler → run + job → engine by plan.engine
          ┌────────────────────┬───────────────────┼────────────────────┬────────────────┐
     agent_folder        agent_website           answer            social_post     legacy engines
   OpenCode session     OpenCode session +    prompt executor      social executor   prompt / browser
   in target folder     Playwright MCP        (managed prompt)     (Facebook)        task / workflow
          │              (hidden | visible)          │
          └── model = aivanta-<assigned connection> ─┘   keys only via OpenCode's env (IPC helper)
          │
   Desktop gate (state + settings + slot leases) ──► wt.exe watch-only viewer ◄─ worker live feed
          │                                         (127.0.0.1, per-run token, R3) · headed Chromium
          │
   verification (host file checks · page evidence) → run status, logs, artifacts → Runs (SSE)
```

## 11. Testing plan

- **Unit, `packages/core`:**
  - `validatePlan`: engine × target matrix; verbatim-timing rule (invented schedules rejected, paraphrases rejected, valid phrases accepted across timezones and DST); path and origin checks; policy defaults never taken from the model.
- **Planner (API integration):**
  - With the **Mock** provider and with msw stubs for each provider adapter (gemini, openai, anthropic, openrouter, openai_compatible): structured output parsed, one repair attempt, timeout at 60 s, normalized errors.
  - **No-substitution test:** when the assigned connection fails, msw records zero requests to any other provider host, and the response is a planning error.
- **Automations service:**
  - Create, edit, pause and resume never create a second trigger. The unique index rejects a duplicate. A trigger-type change swaps atomically; a crash between steps is repaired by the reconciler (crash test).
- **Migration:**
  - Fixtures of every trigger kind plus Facebook automations. A dry run gives counts; the real run adopts each once; a re-run is a no-op; existing runs, posts and slots are untouched; existing automations still fire (scheduler integration test).
- **Executors:**
  - `agent_folder` and `agent_website` against the fake OpenCode server (extended with MCP-style tool events): permission sets, origin violations reported, verification, and the pinned model `aivanta-<id>`.
  - **Files (decision 2):**
    - An overwrite inside the target passes `file_changed`.
    - An unchanged file (same hash) fails, even with a new modification time.
    - A write outside the target fails the run and is audited.
    - Delete and rename tools are denied.
    - On failure, cancel or timeout, changed files are restored byte-for-byte, and created files are kept and listed.
    - A folder over the limits is refused before the agent starts.
  - **Roles (decision 4):** an editor gets 403 on plan, create, edit, run, re-run and delete for folder and website targets, and succeeds for the other kinds; admins succeed. An authz-matrix row is added per route.
  - **Local-first (decision 1):**
    - A worker without the agent executor never claims `agent_run` (two-worker test).
    - With no capable heartbeat, the waiting message and notification appear.
    - After 60 minutes on an injected clock, the run fails `worker_unavailable`.
    - Hosted configuration files are unchanged (asserted by the existing env and render tests).
  - **Website queue (decision 5):**
    - Two website runs: the second waits, then starts after the first ends.
    - Cancelling the waiting run works.
    - Its timeout counts from its own start.
    - No cookies carry over between runs (fixture site).
  - No real network in automated tests (existing guard).
- **Desktop:**
  - The gate as a pure function over (settings, state, slots). Slot leases under concurrency (two workers).
  - **Viewer and feed (decision 3):**
    - The feed refuses a missing or wrong token and anything but GET, and the token stops working after the run ends.
    - A fixture stream containing `reasoning` parts and unknown event types delivers neither.
    - Tool output is redacted and truncated.
    - The viewer's environment and arguments contain no OpenCode password, provider key or Aivanta session (asserted).
    - Viewer input is ignored.
- **Web:** component tests for the three-input form, the clarification loop, the plan confirmation and the planning-error states; E2E journeys with the Mock provider and fake OpenCode (create → plan → save → run → Runs). Navigation is reduced to 3 entries (update `smoke`, `routes.ts`, a11y and responsive suites); old routes redirect.
- **Live checks (manual, with approval, real):**
  - One folder automation, one website automation on the local fixture site (`tests/e2e/fixtures`), and one Facebook draft with approval.
  - Each with Desktop Mode on, observed as on 2026-12-05.
- Regression: the whole existing suite, `pnpm verify` and coverage targets.

## 12. Phases (each ends green, with evidence in PROGRESS.md)

Numbered 1–7 as the owner refers to them. The first draft numbered them 0–6.

1. **Verification spikes** (throwaway; done and approved 2026-12-05; findings in §16):
   - S1: one OpenCode provider entry per AI connection.
   - S2: Playwright MCP on Windows.
   - S3: one real planning call.
   - S4: OpenCode's live event stream.
2. **Data model and migration:**
   - generalized automations, the one-trigger unique index, the stored `managed` flag on triggers;
   - `agent_task` as a trigger target, the `agent_run` lane and worker capabilities;
   - role rules, API restrictions, the reconciler;
   - migration `0004` with a dry run. **The real run needs owner approval** (§8.4).
   - No UI change.
3. **Planner:** `AutomationPlan` contract, `validatePlan`, the plan endpoint, assignment and default connection, failure handling.
4. **Engines:**
   - `agent_folder` on the target folder: overwrite rules, pre-run copy and restore, outside-write detection, and the worktree finding in §16.
   - `answer` with managed prompts, and email or webhook targets.
   - `social_post` from the plan.
   - `agent_website` with MCP, the per-run proxy and the one-at-a-time queue.
5. **New UI:** Automations (form, confirmation, list, detail), the Runs summary, Settings consolidation. Old pages leave the menu; their routes redirect or open from a legacy automation's detail.
6. **Live Desktop Mode:** state detection, settings, slot leases, the worker live feed and watch-only viewer, the visible browser, Cancel closing windows.
7. **Cleanup:** remove obsolete UI code (trigger wizard, Agent tasks page, Dashboard, Monitoring, Alerts and Providers pages); update docs, ADRs and screenshots; full `pnpm verify`.

## 13. Independent-review checklist

- [ ] Creation asks for exactly Name, Instruction, Target, with no other fields, toggles or advanced sections.
- [ ] Planning uses the **assigned** connection and model; no code path calls a different provider after a failure; tests prove it.
- [ ] No provider is hard-coded (grep for `gemini` outside adapters, fixtures and docs).
- [ ] Every provider type has a planner test (msw); mock covers E2E.
- [ ] The plan is validated deterministically; the model cannot set timeouts, retries, permissions or origins.
- [ ] Timing is accepted only when quoted verbatim from the instruction; otherwise manual.
- [ ] No credential reaches the browser, logs, command lines or the model prompt; OpenCode keys only through its environment.
- [ ] One trigger per automation: unique index, edit-in-place, atomic type change, reconciler.
- [ ] Existing automations, triggers, runs and posts keep working after the migration (fixtures and dev-database dry run).
- [ ] Cancel stays authoritative; closing a viewer never cancels; scheduled work never waits for the desktop.
- [ ] At most one terminal and one browser window per machine; one active website automation per PC, others wait without losing their timeout.
- [ ] Agents may overwrite only inside the authorized folder, never delete or rename; outside writes fail the run; a failed run restores changed files; `file_changed` proves change during this run.
- [ ] Folder and website automations are admin-only on every route; other kinds keep their existing permissions.
- [ ] Agent runs are claimed only by a worker with OpenCode; an offline PC is reported clearly and runs fail after the wait limit; hosting files and production are untouched.
- [ ] The live viewer is watch-only: no input path to the agent; it holds no OpenCode or provider credentials; reasoning is filtered by allow-list.
- [ ] No simulated output; verification is labeled by strength (host check, page evidence, agent report).
- [ ] CLAUDE.md independence rules hold apart from R1, which has an ADR. R2 has an ADR.
- [ ] Removed UI has no dangling links; old routes redirect; tests updated, not deleted.

## 14. Decisions this document asks the owner to approve

1. R1: interactive planning call in the API (≤60 s).
2. R2: `@playwright/mcp` as a new dependency for website targets.
3. Facebook automations made from three inputs ask for approval before publishing unless the instruction says otherwise.
4. Legacy prompts, workflows and browser tasks stay editable only from their adopted automation, with no new ones from the UI.
5. Running migration `0004` on the development database after a backup and dry run.
6. R3: a read-only, per-run live event feed on the worker's existing local health server (127.0.0.1), for the watch-only viewer. CLAUDE.md §2.3 rule 7 allows only local health and metrics there today.

### Owner decisions after the independent review (2026-12-05)

1. **Local-first, not permanently local-only.** Build and test on the PC. Folder and website tasks need the local worker. The Render, Vercel and Atlas hosting architecture is preserved for later and nothing is deployed. An unavailable PC worker is reported clearly. (§8.3)
2. **Recurring file updates.** Overwrites are allowed inside the authorized target folder only. No deletions, ever. Change is verified during the current run, and existing data is restored if the run fails. (§7.1)
3. **Watch-only viewer first.** It shows genuine live events and output, never reasoning, and has no input path. Cancel stays authoritative. An interactive terminal comes only after a separate security test. (§9)
4. **Permissions.** Folder and website automations are admin-only; other types keep their existing permissions. (§4.2)
5. **Website concurrency.** One active website automation per PC; the others wait for the browser, with cancel and timeout preserved. (§7.2)

## 15. Left to the builder

- Exact copy, layout and component structure, within the existing design system.
- Plan JSON field names beyond those listed; the prompt wording for the planner.
- Reconciler interval; desktop sampling interval (≤15 s).
- How the Target picker searches folders (a server-side listing of allowed roots only).

## 16. Phase 1 verification findings (2026-12-05): mandatory requirements

Evidence: `.data/spikes/phase1/` (scripts, raw results, window captures; git-ignored). Each test ran against an **isolated** OpenCode 2.4.2 on port 4196 with its own data folder. The model was a scripted local stand-in speaking the OpenAI-compatible protocol, so OpenCode's real tools, permissions and MCP ran without paid calls. Exception: S3, which made one real Gemini call.

### 16.1 Requirements (each one applies to every later phase)

| # | Requirement | Why (verified) |
|---|---|---|
| R-1 | **OpenCode must never pass its full environment to the browser.** Every MCP server is started through Aivanta's clean-environment launcher (as in `.data/spikes/phase1/mcp-launcher.mjs`). | OpenCode 2.4.2 hands its **whole** environment to MCP children: every `AIVANTA_KEY_*`, `OPENCODE_SERVER_PASSWORD` and `OPENCODE_CONFIG_CONTENT`, even when the MCP config sets `environment`. With the launcher, the browser received 10 variables and no secrets. |
| R-2 | **Playwright MCP runs with `codemode: false`.** | With the default code mode, MCP tools are not offered directly; they are reached through `execute`, a code-running tool. With `codemode: false`, the 25 browser tools are offered by name (`<server>_browser_*`), so the allow-list applies to each one. |
| R-3 | **Playwright MCP uses the project's own Chromium** (`--executable-path …/.cache/ms-playwright/chromium-1255/chrome-win64/chrome.exe`). | By default it launched the owner's installed Google Chrome (`C:\Program Files\Google\Chrome\…`), which closed at once. The project's Chromium worked headless and visible. |
| R-4 | **The per-run proxy is the website security boundary.** Playwright's `--allowed-origins` is supplementary only. | Playwright MCP's own help says `--allowed-origins` "does not serve as a security boundary and does not affect redirects". The proxy refused site B directly and through a redirect (site B logged 0 requests), refused outside HTTPS (CONNECT) and refused Chromium's background calls to Google. |
| R-5 | **Provider health is checked with a real session or connection test, never with OpenCode's provider or model listing.** | `/api/provider` and `/api/model` return nothing for providers defined in config, and `/api/provider/<id>` returns 404, even while sessions pinned to those providers work. |
| R-6 | **AI connections are resolved by stable connection ID, never by display name.** | The owner renamed the Gemini connection from "nalin" to "Gemini API" on 2026-12-05; a name lookup failed, the ID lookup did not. |
| R-7 | **A provider failure never triggers a silent fallback.** | Verified for all five connection types: each pinned session reached only its own entry, with the key from its own environment variable. When that entry failed, the session failed with that provider's error (`provider.auth`); OpenCode retried the **same** provider 2–3 times and never another. Aivanta's Gemini SDK path retries only when retry options are given; the adapter gives none, so one plan request is one HTTP call. |
| R-8 | **The live viewer never shows reasoning, credentials or unmasked secrets.** Its feed allow-lists event types (`session.execution.*`, `session.tool.input.started`, `session.tool.called`, `session.tool.success`, `session.tool.failed`, `session.text.delta`), masks known secrets and key-like patterns, and cuts outputs to 2 KB. | A unique reasoning marker never reached the feed or the viewer; 10 `session.reasoning.*` events were dropped. A fake `api_key=…` in a file was shown as `[hidden]`. The feed answered no or wrong token 401, POST 405, another run 404, after expiry 410, and closed on revoke; it listened on 127.0.0.1 only. Typed input had no effect. |
| R-9 | **Reasoning is stored in OpenCode's own session database** although the viewer filters it. Before Phase 4, find out whether storage can be prevented: a model or agent setting that disables reasoning, a `session.thinking`-style server option, or deleting the session after the run. If not, document it and keep OpenCode's data folder inside `.data/opencode` (never synced or exported), with a retention rule for old sessions. | `reasoning` parts were present in `/api/session/<id>/message` and in the event stream. |
| R-10 | **Gemini (and every provider) pricing is configurable in Settings → Pricing; with no price, cost is stored as unknown (`null`), never invented.** | No Gemini price is configured today; `estimateCostMicroUsd` already returns `null` without a price. The S3 report's $0.0007 was an estimate from OpenCode's catalog price, labeled as such. |

### 16.2 Also recorded

- **Worktree permission bypass.** OpenCode offers `opencode_worktree_remove` even under deny-by-default rules, because it is governed by the `edit` permission that folder automations need. It refused to remove a git worktree it had not created ("not a worktree of this project"). Path-scoped `edit` rules blocked it but also blocked normal writes. **Folder automation security (Phase 4) must not start until §16.4 resolves this.**
- **Readable tool errors.** The viewer showed raw JSON for tool errors (`{"type":"tool.execution","message":"File not found: …"}`). The feed must turn them into readable lines, e.g. "read failed: File not found: missing.txt".
- **Terminal auto-close did not reproduce.** In a three-minute untouched test, OpenCode's terminal interface stayed open. Closing it with the X button produced the same server-log signature as the unexplained 10:59:02 close, so that close is consistent with the window being closed, not with OpenCode exiting. (The watch-only viewer replaces that interface anyway.)
- **Playwright MCP 0.0.86 depends on an alpha Playwright (`1.66.0-alpha-2026-11-18`, Chromium 1255).** It was tested only in these spikes; it is not validated for long-term production stability.
- **Run-time MCP registration works.** `PUT /api/experimental/mcp/{name}` then `POST …/connect`, and `DELETE` to remove (marked experimental). Removing the server shut its Chromium down (10 processes → 0).
- **Denied tools are hidden, not just refused.** Calls to `browser_evaluate`, `browser_run_code_unsafe`, `browser_file_upload`, `browser_pdf_save`, `browser_network_request`, `shell` and `execute` failed with "No tool named … is currently available". With **no** rules, OpenCode offers `shell`, `execute`, `webfetch`, `subagent` and more, so deny-by-default rules are mandatory on every session.
- **One live window per kind per machine works** with the existing lease repository and per-host keys (`desktop:<host>:terminal|browser`): one winner among 8 concurrent attempts, release frees the slot at once, expiry frees a dead worker's slot.
- **One real planning call (S3).**
  - Provider and model: connection `6b111d46376f250b8e2996f9` ("Gemini API"), `gemini-3.5-flash-lite`, the same model reported back.
  - Usage: 189 input and 262 output tokens, 1.6 s, an estimated $0.0007.
  - Result: schema-valid on the first try, the engine allowed, the timing phrase verbatim, and weekdays 09:00 consistent.
- Audit side effect: fetching the key through the IPC helper wrote 18 `provider.key_shared` audit events to the development database. This is by design.

### 16.3 Verified versus assumed

- **Verified by running it:** everything in §16.1 and §16.2 except the items below.
- **Assumed, not verified:**
  - Gemini's own reasoning parts would be filtered the same way. The test reasoning came from the stand-in; flash-lite produced none.
  - The two-path `edit` scoping result holds for every path format OpenCode accepts.
  - Playwright MCP 0.0.86 is stable beyond these runs.
  - The LAN request to the feed **timed out** rather than being refused; that the socket is bound to 127.0.0.1 only is verified with `netstat`.

### 16.4 Worktree permission investigation (Phase 2 prerequisite for Phase 4)

**Resolved 2026-12-05.** Evidence: `.data/spikes/phase1/test-worktree2.mjs`, `worktree2.json`. Each run used a throwaway git repo and worktrees **created by OpenCode itself** (`POST /api/worktree`), inside the isolated spike data folder.

**How OpenCode checks it (from its code).** `worktree_remove` declares `permission: "edit"` and checks `edit` against the worktree directory's resource; it does **not** check `external_directory`. A path inside the session folder becomes a **relative** resource (e.g. `summary.md`); a path outside becomes an **absolute** one (`D:/…`). Rules are evaluated **last match wins**.

| Rules (session) | Clean worktree outside the folder | Write and edit inside (relative and absolute path) | Write outside the folder |
|---|---|---|---|
| Today's: deny `*`, allow read/edit/write/glob/grep | **Deleted.** Bypass reproduced. | allowed | refused (`external_directory`) |
| Today's **plus, last:** deny `edit` on `*:*`, `/*`, `\*` | **Refused: "Permission denied: edit"**; worktree kept | allowed | refused |
| The same denies placed **before** the allows | removal permitted again (order matters) | allowed | refused |

**Requirement R-11.** Every agent session's rules end with `deny edit *:*`, `deny edit /*`, `deny edit \*`, **after** all allow rules. This blocks every edit-gated action on an absolute path, including worktree removal outside the folder, without narrowing writes inside it. A test asserts the order.

Phase 2 applies it to today's Agent tasks rules (`AGENT_PERMISSIONS`, `scripts/opencode/common.mjs`), because they have the same bypass.

Not covered: a worktree **inside** the target folder would get a relative resource. OpenCode creates its worktrees in its own data folder, and `worktree_create` is only reachable through code mode (`execute`, denied), so an agent cannot create one there.

## Appendix A. Independent review (2026-12-05) and how it was resolved

| Finding (reviewer) | Resolution |
|---|---|
| Recurring folder output breaks the never-overwrite rule | Owner decision 2; §7.1 |
| Roles for agent automations unspecified | Owner decision 4; §4.2 |
| API, worker and OpenCode may not share a machine | Owner decision 1; `agent_run` lane, capabilities, wait limit; §8.3 |
| One shared MCP server cannot scope each run | Owner decision 5: one website run per PC, MCP restarted per run; §7.2 |
| Editing legacy or Facebook automations could lose links and fields | Edit name and timing only; explicit "Rebuild from an instruction"; carry forward groups and images; §8.3 |
| Webhook payload in agent prompts is an injection surface | Agent targets cannot be webhook-triggered; §7.1 |
| API-created triggers become invisible | Adopted automatically; §8.3 |
| Interactive terminal can bypass tracking and rules | Owner decision 3: watch-only viewer with no credentials; §9 |
| Extra origins have no source | Target origin and its subdomains plus admin-set origins on a saved sign-in; §7.2 |
| Automations schema requires Facebook-only fields | Conditional `required`, per-engine mapping and guards; §8.1 |
| Unique index collides with the existing index | Separately named partial unique index after a dedupe check; old index kept; §8.1 |
| Triggers have no stored `managed` field | Field added; guards read it for all targets; §8.1 |
| Trigger-type swap breaks "after" chains; no transactions | Ordered idempotent steps re-point dependents; reconciler; §8.2 |
| Migration runner has no dry run | Dry run added; §8.4 |
| `maxAttempts: 1` does not stop recovered agent runs repeating | Recovered and deferred agent attempts fail with `worker_lost`; §2 |
| All keys in OpenCode's environment reach MCP and Chromium; `openai_compatible` bypasses SSRF | Load only assigned connections; MCP launched with a minimal environment; SSRF check at start; §7.3 |
| Whole-server MCP permission allows code execution | Tool-level allow-list; evaluate, run-code, upload and PDF denied; §7.2 |
| Origin allow-list is not a security boundary | Per-run forward proxy enforces origins and SSRF rules; §7.2 |
| One plan schema must fit OpenAI and Gemini schema subsets | Flat schema without unions; zod enforces variants; §5.2 |
| Mock cannot drive the agent, yet E2E needs it | Test-only exception; §5.1 |
| Quoted phrase can mask a different schedule | The structured schedule is shown for confirmation; consistency rules; §5.3 |
| `page_contains` is not a host check | Labeled page evidence; §7.2 |
| Desktop leases global; Dashboard removed but referenced; sampling method unstated | Per-host leases; Settings and detail show status; PowerShell sampling; §9 |
