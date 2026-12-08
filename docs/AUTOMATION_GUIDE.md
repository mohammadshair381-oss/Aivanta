# Automating a task in Aivanta: where to put what, how, and why

This guide takes you from "I want this to happen automatically" to a task that runs on its own. It
says **where** each piece goes (a file or a dashboard page), **how** to fill it in, and **why** it
lives there. Five complete examples follow.

For the full feature reference see [USER_GUIDE.md](USER_GUIDE.md); for hosting see
[DEPLOYMENT.md](DEPLOYMENT.md) and [VERCEL_RENDER_DEPLOYMENT.md](VERCEL_RENDER_DEPLOYMENT.md).

---

## 1. The idea in one minute

Every automation answers three questions:

| Question | You build | Example |
|---|---|---|
| **What** should happen? | A **prompt**, a **browser task** or a **workflow** | "Write three post ideas about {{ topic }}" |
| **When** should it happen? | A **trigger** | Every weekday at 09:00 |
| **What then?** | The trigger's **After a run** settings, or an **alert** | Post the result to Slack |

The "what" and the "when" are separate on purpose: one prompt can be used by many triggers, and you
can change the schedule without touching the prompt (and the other way round). Every save of a
prompt, browser task or workflow is a new version, so a trigger can follow the latest version or
stay on a pinned one.

Behind the scenes: the dashboard saves your definitions through the API into MongoDB; the **worker**
(a separate background process) notices a trigger is due, runs it, and records the result. **The
worker must be running**, or runs wait in the queue.

---

## 2. Where everything goes

### In files (set once, before anyone signs in)

| What | Where | Why there |
|---|---|---|
| Database address and name (`MONGODB_URI`, `MONGODB_DB_NAME`) | Root `.env` (copy of `.env.example`); on Render, the environment group `aivanta-shared` | The apps need the database before they can do anything, including showing the sign-in page |
| Master key (`TRIGGERX_MASTER_KEY`) | Root `.env`; on Render, the group | It encrypts every secret you later enter in the dashboard. **Without it you cannot save AI keys, webhook triggers, secrets, browser sessions or two-factor sign-in.** Create it with `pnpm secrets:generate-key` and keep a copy in a password manager |
| DNS fix (`MONGODB_DNS_SERVERS`) | Root `.env`, only if needed | Only when Node.js cannot look up the Atlas address (`querySrv ECONNREFUSED`) although your computer can |
| Addresses (`VITE_API_URL`, `WEB_ORIGINS`, `PUBLIC_API_URL`) | Root `.env` (the defaults work locally); in production Vercel and the Render group | They tell the dashboard where the API is, the API which dashboard may call it, and webhooks which public address to show |
| Worker tuning (`WORKER_CONCURRENCY`, `BROWSER_CONCURRENCY`, …) | Root `.env`; on Render, `render.yaml` | How much work one worker does at the same time |

Never put AI keys, passwords or tokens in a file that Git tracks. `.env` and `deploy/env/*.env` are
ignored by Git, Docker builds and the Vercel CLI, and `pnpm secrets:scan` catches mistakes.

### In the dashboard (your workspace's data, stored in the database)

| What | Where | Why there |
|---|---|---|
| AI provider and its API key | **Providers → Connect provider** | Encrypted per workspace, changeable without restarting anything, and only admins can see or change it |
| Model prices for cost estimates | **Settings → Pricing** | Turns token counts into an estimated cost per run |
| The instruction for the AI | **Prompts** | Reusable, versioned, testable in the playground |
| Steps on a website | **Browser Tasks** | Runs a real Chromium browser on the worker |
| Several steps with decisions | **Workflows** | One run can call AI, browse, branch, loop, call APIs and notify |
| When it runs, with which input, and what happens after | **Triggers** | Keeps scheduling separate from the task itself |
| Passwords and tokens that steps use | **Settings → Secrets** (`{{ secrets.NAME }}`) | Encrypted, never shown again, masked in run records |
| A signed-in website session | **Settings → Browser sessions** | Browser tasks start already signed in |
| Private hosts that may be reached (e.g. an internal API, a local Ollama) | **Settings → Network** (admins) | Private addresses are blocked by default for safety |
| Mail server for email steps and alerts | **Settings → Email** (admins); the password is a Secret | One place for all outgoing mail |
| Alert rules and where alerts go | **Alerts**, **Alerts → Channels** (admins) | Tells you when something fails or costs too much |
| Tokens for your own scripts | **Settings → API tokens** | Run triggers and read results from other programs |

---

## 3. Before your first automation (one time)

1. **Settings file.** In the repository root: `cp .env.example .env` (PowerShell:
   `Copy-Item .env.example .env`), then set `MONGODB_URI` and `MONGODB_DB_NAME`.
2. **Master key.** `pnpm secrets:generate-key`, then add the printed line to `.env` as
   `TRIGGERX_MASTER_KEY=…`.
3. **Check the database.** `pnpm db:ping` should print `✔ Connected to …`.
4. **Start everything.** `pnpm dev` starts the dashboard (http://localhost:5173), the API and the
   worker. For browser tasks, run `pnpm browsers:install` once.
5. **First account.** Open http://localhost:5173/register. The first account becomes the admin.
6. **An AI provider.** **Providers → Connect provider**:
   - **Mock** (free, no key) to learn. The model decides the behaviour: `mock-echo` repeats the
     input, `mock-json` returns JSON matching your schema, `mock-slow` and `mock-sleep-5` are slow,
     `mock-error-rate_limited` fails on purpose.
   - **OpenAI, Anthropic, Gemini, OpenRouter** with your API key (calls cost money), or an
     **OpenAI-compatible** endpoint such as a local Ollama.
   - Press **Test connection**. It checks the key and lists the models.

---

## 4. Building an automation, step by step

### Step 1 — Choose the kind of task

| If the task is… | Build a… | Because |
|---|---|---|
| One AI request: write, summarise, classify, extract | **Prompt** | Simplest; one run is one AI call |
| Something on a website: sign in, read a price, take a screenshot | **Browser task** | Drives a real browser; can pass the page to AI with *Read with AI* |
| Several steps, decisions or other systems: "classify, then if urgent alert Slack and update the helpdesk" | **Workflow** | Steps, branches, loops, HTTP calls and notifications in one run |

### Step 2 — Build it and test it

**A prompt** (**Prompts → New prompt**)
- Write the template; put changing parts in double braces: `Summarise {{ text }} in {{ count }} bullet points`.
- Declare each variable (text, number, yes/no, choice or JSON) with an optional default.
- Pick the provider, model and settings. For structured results choose JSON output and give a JSON
  schema; the output is then checked.
- Try it in the **playground** with sample values before using it anywhere.
- Templates can transform values with filters: `{{ name | upper }}`, `{{ name | lower }}`,
  `{{ text | trim }}`, `{{ value | json }}` (safe inside JSON), `{{ value | default("none") }}`.

**A browser task** (**Browser Tasks → New task**)
- Give the start page and the **allowed sites**; the task can open nothing else.
- Add steps: *Go to a URL, Click, Type into a field, Choose an option, Tick a checkbox, Press a key,
  Hover, Wait, Scroll, Read data, Read each item, Take a screenshot, Check the page, Set a value,
  Read with AI*. Elements are found by CSS selector, visible text or role.
- Use `{{ secrets.NAME }}` for passwords, or a saved sign-in from **Settings → Browser sessions**.
- Press **Test run**.

**A workflow** (**Workflows → New workflow**, blank or from a template)
- Add steps from the palette and connect them: *Prompt, Browser task, HTTP request, Transform,
  Condition, Switch, For each, Parallel, Join, Delay, Set variable, Notify, End*.
- Use earlier results with `{{ steps.<step id>.output }}`, the workflow's input with
  `{{ input.<name> }}`, variables with `{{ vars.<name> }}` and secrets with `{{ secrets.NAME }}`.
- A **Condition** compares two values (*equals, does not equal, contains, is greater than, is
  empty, …*) and continues
  on one path or the other; a **Switch** picks one of several paths.
- Problems (an unconnected step, a missing setting) are shown on the canvas before you can save.
- Press **Test run** with sample input; the run page draws each step's status, input and output.

### Step 3 — Create the trigger

**Triggers → New trigger** has five steps: **When → What → Inputs → Policies → Review**.

**When**

| Choice | Use it when | Settings |
|---|---|---|
| **Run by hand** | You start it yourself (or a script does) | — |
| **On a schedule** | It should happen at set times | *Cron expression* (e.g. `0 9 * * 1-5` = weekdays 09:00), *Fixed interval* (e.g. every 6 hours), or *One time*; your timezone; optional *Starts*/*Ends*; *Next fire times* shows a preview |
| **When a URL is called** | Another system should start it (a form, a shop, a helpdesk) | You get a private URL; *Require a signature* makes senders prove who they are |
| **After another trigger** | It should follow another automation | *After this trigger*, *When its run*: *Succeeds*, *Fails* or *Finishes either way* |

**What** — *A prompt*, *A browser task* or *A workflow*; *Always the latest* version or *A pinned
version* (pin it when you want edits to be tried by hand before they reach this schedule).

**Inputs** — fill each variable with a fixed value or a template. Templates can read:

| You write | It means |
|---|---|
| `{{ payload.<field> }}` | A field of the webhook's JSON body (or the input given when run by hand) |
| `{{ upstream.output }}` | The result of the run that fired this trigger (*After another trigger*) |
| `{{ trigger.name }}` | Details of this trigger |

**Policies** — what happens when things go wrong or overlap:

| Setting | Choose | Why |
|---|---|---|
| *Attempts in total*, *Pause between attempts* (*Doubles each time* / *Stays the same*), *First pause*, *Longest pause* | e.g. 3 attempts, doubling from 10 s | Providers and websites fail now and then; a retry usually fixes it |
| *Time limit per attempt* | A bit above a normal run | A stuck run is stopped instead of hanging |
| *When runs overlap*: *Run alongside each other* / *Skip if one is still running* / *Wait for the previous run* | *Skip* for long jobs on short schedules | Avoids piling up copies of the same job |
| *If runs are missed* (schedules): *Run once to catch up* / *Run each missed time* / *Skip them*; *Catch up at most* | Usually *Run once to catch up* | Decides what happens after the worker was stopped |
| *Random delay* (schedules) | A few seconds | Spreads out many triggers due at the same minute |

**After a run**
- Every result is always kept in **Runs**.
- *Send the result to a URL*: a POST to your URL. Without a body it sends JSON
  `{ runId, triggerId, status, output, finishedAt }`. With your own **Body** you can use
  `{{ output }}`, `{{ run.id }}`, `{{ run.status }}`, `{{ run.finishedAt }}` and `{{ trigger.name }}`;
  add the header `Content-Type: application/json` if your body is JSON. Each delivery is retried
  and carries an `Idempotency-Key` header, so the receiver can ignore repeats.
- *Then start*: start another trigger with this result.

**Review** — check everything and leave **Turn on now** on.

### Step 4 — Watch it

- **Runs**: every run with status, duration, tokens and estimated cost. A run's page shows each
  attempt, the logs, the rendered prompt, the output, outgoing deliveries and screenshots. It
  updates live. **Cancel** stops a run; **Re-run** starts a copy.
- **Triggers → Upcoming runs**: the next 7 days, with a warning when no worker is running the
  scheduler.
- **Dashboard** and **Monitoring**: success rate, durations, cost by model and trigger, the queue
  and the workers.

### Step 5 — Keep it running

- Add an **alert** (**Alerts**, admins): repeated failures of a trigger, failure rate, a worker
  offline, scheduler lag, queue backlog, provider sign-in errors or daily cost. Alerts appear under
  the bell; add **Alerts → Channels** (Slack, Discord, a webhook or email) and press **Send test**.
- Locally, keep `pnpm dev` (or `pnpm dev:worker`) running; for a long-running worker use
  `pnpm worker:supervise`, which restarts it after a crash. In production the worker runs on its own
  (see the deployment guides).
- Good to know: Aivanta never loses a queued job, but after a crash or a retry a step may run
  **more than once**. AI calls, emails, webhooks and website actions can therefore repeat; give
  receivers the `Idempotency-Key` header to recognise repeats ([RELIABILITY.md](RELIABILITY.md)).

---

## 5. Examples

### Example 1 — Post ideas every weekday morning, sent to Slack

*Goal:* at 09:00 on weekdays, AI writes three post ideas and posts them in a Slack channel.

1. **Provider:** Mock to try it (model `mock-echo`), then OpenAI or Anthropic for real text.
2. **Prompt** "Post ideas": `Write three short social media post ideas about {{ topic }} for {{ audience }}.`
   Variables: `topic` (text), `audience` (text, default `small business owners`). Try it in the
   playground.
3. **Slack:** create an *incoming webhook* in your Slack workspace and copy its URL
   (`https://hooks.slack.com/services/…`).
4. **Trigger** "Morning post ideas":
   - *When:* On a schedule → Cron expression `0 9 * * 1-5`, your timezone.
   - *What:* A prompt → Post ideas → Always the latest.
   - *Inputs:* `topic` = `AI tools for marketing`.
   - *Policies:* 3 attempts, *Doubles each time*; *When runs overlap* → *Skip if one is still
     running*; *If runs are missed* → *Run once to catch up*.
   - *After a run:* Send the result to a URL → the Slack URL; header
     `Content-Type: application/json`; Body `{"text": {{ output | json }}}`.
5. Before Monday, press **Run now** once and check **Runs** and Slack.

*Why `| json`:* it turns the AI's text into a correctly escaped JSON string, so quotes or line breaks
in the text cannot break the message.

### Example 2 — A webhook from your helpdesk starts an AI triage workflow

*Goal:* when a ticket arrives, AI classifies it; urgent tickets go to Slack, and every ticket is
tagged in the helpdesk.

1. **Secret:** **Settings → Secrets** → `HELPDESK_TOKEN` (the helpdesk's API token).
2. **Prompt** "Classify ticket": JSON output with the schema
   `{"type":"object","properties":{"urgency":{"enum":["low","high"]},"category":{"type":"string"},"summary":{"type":"string"}},"required":["urgency","category","summary"]}`;
   template `Classify this support ticket: {{ ticket }}`.
3. **Workflow** "Ticket triage":
   - *Prompt* step `classify`: prompt "Classify ticket", `ticket` = `{{ input.ticket }}`.
   - *HTTP request* step `tag`: POST
     `https://helpdesk.example.com/api/tickets/{{ input.ticketId }}/tags`, header
     `Authorization: Bearer {{ secrets.HELPDESK_TOKEN }}`, body
     `{"tag": {{ steps.classify.output.category | json }}}`.
   - *Condition*: `{{ steps.classify.output.urgency }}` *equals* `high`.
   - On the matching path, *Notify* (webhook) to your Slack URL with body
     `{"text": {{ steps.classify.output.summary | json }}}` and header
     `Content-Type: application/json`; the other path ends.
   - **Test run** with `{"ticket": "My order was charged twice!", "ticketId": "123"}`.
4. **Trigger** "Helpdesk tickets":
   - *When:* When a URL is called, *Require a signature* on.
   - *What:* A workflow → Ticket triage.
   - *Inputs:* `ticket` = `{{ payload.ticket.body }}`, `ticketId` = `{{ payload.ticket.id }}`.
5. Copy the URL and signing secret from the trigger's page into the helpdesk's webhook settings.
   A test from your own computer (Git Bash; the trigger page shows the same example):

   ```bash
   SECRET='<signing secret>'; BODY='{"ticket":{"id":"123","body":"Charged twice!"}}'; TS=$(date +%s)
   SIG="sha256=$(printf '%s.%s' "$TS" "$BODY" | openssl dgst -sha256 -hmac "$SECRET" | sed 's/^.* //')"
   curl -X POST "http://localhost:4000/hooks/<token>" -H "Content-Type: application/json" \
        -H "X-TriggerX-Timestamp: $TS" -H "X-TriggerX-Signature: $SIG" \
        -H "Idempotency-Key: ticket-123" -d "$BODY"
   ```

   The answer is `202` with the run ID; sending the same `Idempotency-Key` again returns the same
   run instead of a second one. A real helpdesk on the internet cannot reach `localhost`: it needs
   the deployed API address (`https://api.<your-domain>/hooks/…`).

### Example 3 — Check a price on a website every 6 hours

*Goal:* sign in to a shop, read a product's price, keep a screenshot, and ask AI whether to act.
Only automate websites you own or are allowed to automate.

1. **Secret** `SHOP_PASSWORD`, or a saved sign-in: **Settings → Browser sessions**, or
   `pnpm browser:capture-session -- --name "Shop" --url https://shop.example.com/login`
   (a window opens; sign in and close it).
2. **Browser task** "Price check": start page `https://shop.example.com/login`, allowed site
   `shop.example.com`; steps *Type into a field* (email), *Type into a field*
   (`{{ secrets.SHOP_PASSWORD }}`), *Click* "Sign in", *Go to a URL* (the product page),
   *Read data* (the price element), *Take a screenshot*, *Read with AI* ("Is the price under 500?
   Answer yes or no and why"). **Test run** it.
3. **Trigger:** On a schedule → Fixed interval, every 6 hours → A browser task → Price check;
   *Then start* a trigger that notifies you, or *Send the result to a URL*.

Screenshots are kept with the run (locally in `.data/artifacts`, in production in the private
bucket) and shown only to signed-in members.

### Example 4 — One automation starts the next

*Goal:* when "Collect leads" finishes successfully, "Write outreach emails" uses its result.

- Trigger "Write outreach emails": *When:* After another trigger → After this trigger: *Collect
  leads*, When its run: *Succeeds*; *Inputs:* `leads` = `{{ upstream.output }}`.
- Chains are checked for loops, and their length is limited (`MAX_CHAIN_DEPTH`, 5 by default).

### Example 5 — Start a run from your own script or another tool

1. **Settings → API tokens → Create token** (*Read + Write*), copy it once.
2. Run a trigger with input:

   ```bash
   curl -X POST "http://localhost:4000/api/triggers/<trigger id>/run" \
        -H "Authorization: Bearer $AIVANTA_TOKEN" -H "Content-Type: application/json" \
        -d '{"input":{"topic":"spring sale"}}'
   ```

3. Read results: `curl -H "Authorization: Bearer $AIVANTA_TOKEN" "http://localhost:4000/api/runs?status=failed"`.

The token acts with your role and can be revoked at any time. The full API reference is
`docs/api/openapi.json`.

### Example: a Facebook Page post on a weekly schedule

This one has its own page, **Automations**, so you do not build it from a prompt and a trigger.

| Step | Where | What to put |
|---|---|---|
| 1 | **Providers** | An AI provider, for example Anthropic with your API key |
| 2 | **Automations → Publishing accounts** (admin) | A name, your Page ID, and a Page access token from your own Meta app with `pages_manage_posts` and `pages_read_engagement`. Press **Check** |
| 3 | **Automations → New automation** | *Content source*: what the posts are about (saved once). *When to post*: a row per time of day, with its days. *Publish to*: the Page |
| 4 | **Save and start** | Nothing more: a new post is written and published at every time until you press **Pause** or **Stop** |

Why it is built this way: the schedule is stored in the database, so a restart loses nothing; each
post is written fresh and told what earlier posts said; and a post Facebook did not confirm is
never sent twice on its own (it waits as **Needs verification**). Facebook groups cannot be posted
to by any program, so list them on the automation and use the checklist on each published post.

---

## 6. When something does not work

| You see | Likely reason | What to do |
|---|---|---|
| Runs stay **Queued** | No worker is running | Start `pnpm dev` or `pnpm dev:worker`; check **Monitoring** → workers |
| "Secret encryption is not configured" | No master key | Add `TRIGGERX_MASTER_KEY` to `.env`, restart |
| A schedule never fires | The trigger is off, or no scheduler is running | Turn the trigger on; **Triggers → Upcoming runs** shows the warning |
| A provider error about the key | Wrong or expired key | **Providers** → edit → **Test connection** |
| A post is **Needs verification** | Facebook did not confirm it (time-out or server error) | Open the post, look at the Page, then choose *check again*, *mark as published*, or *publish it now* |
| "Facebook refused the post" with a token or permission message | The Page token expired or lacks a permission | **Automations → Publishing accounts** → *Replace token* → **Check** |
| A webhook request is refused | Missing or wrong signature, a timestamp older than 5 minutes, a body that is too large, or too many requests | Compare with the example on the trigger's page |
| A browser step is blocked | The site is not in the task's allowed sites, or it is a private address | Add it to the allowed sites; private hosts need **Settings → Network** |
| An email step fails | No mail server set | **Settings → Email** (the password is a Secret) |
| `querySrv ECONNREFUSED` at start | Node.js cannot reach your DNS server | Add `MONGODB_DNS_SERVERS=8.8.8.8,1.1.1.1` to `.env` |
| Something ran twice | A retry or a recovered crash | Expected at-least-once behaviour; let receivers use `Idempotency-Key` |
