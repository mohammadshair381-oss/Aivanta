# TriggerX user guide

TriggerX runs AI work for you: you connect an AI provider, write reusable prompts, and say *when*
they should run (on a schedule, when another system calls a webhook, after another run, or when you
press a button). A worker runs every job, retries failures and keeps a record of each run. You can
also automate a web browser and chain steps into workflows.

This guide walks through the dashboard. Your administrator sets TriggerX up
([DEPLOYMENT.md](DEPLOYMENT.md)).

## Roles

| Role | Can |
|---|---|
| **Viewer** | See everything in the workspace: runs, triggers, prompts, workflows, monitoring |
| **Editor** | Also create, change, run and delete prompts, triggers, workflows, browser tasks and secrets |
| **Admin** | Also manage members, providers, pricing, network and email settings, alerts and channels, security settings, and read the audit log |

## Signing in

- Sign in with your email and password. If two-factor sign-in is on, enter the 6-digit code from
  your authenticator app next (or one of your recovery codes, via **Use a recovery code**).
- **Settings → Security**: turn on two-factor sign-in (scan or type the key into an authenticator
  app, enter a code, save your 10 recovery codes), see where you are signed in and sign out other
  devices, and change your password. If your admin requires two-factor sign-in, you are taken here
  until you set it up.

## 1. Connect an AI provider (admins)

**Providers → Connect provider.** Choose OpenAI, Anthropic, Google Gemini, OpenRouter, an
OpenAI-compatible endpoint (for example a local Ollama), or the built-in **Mock** provider for trying
things out without cost. Paste the API key; it is encrypted and only its last characters are shown
again. **Test connection** checks the key and lists the models. Optional limits (*At most at once*,
*Requests per minute*) keep you within the provider's quotas. **Settings → Pricing** holds the
per-model prices used for cost estimates.

## 2. Write a prompt

**Prompts → New prompt.**

- Write the template with variables in double braces: `Summarise {{ topic }} in {{ count }} lines`.
  Declare each variable (text, number, yes/no, choice, JSON) with an optional default.
- Pick the provider, model and settings. Choose **JSON** output and a JSON schema if you need
  structured results; the output is then validated.
- The preview shows the rendered prompt; the **playground** runs it once with sample values.
- Every save is a new version. **Versions** shows the history, a diff between any two versions,
  and **Restore**. Prompts can be exported and imported as JSON.

## 3. Make it run: triggers

**Triggers → New trigger** walks through five steps: type → what to run → inputs → policies →
review.

| Type | Runs when | Notes |
|---|---|---|
| **Manual** | You press **Run now** | Useful for testing and on-demand jobs |
| **Schedule** | At times you choose | A fixed interval, a cron expression, or once at a set time, in your timezone (daylight saving handled). **Upcoming runs** previews the next 7 days |
| **Webhook** | Another system POSTs to the trigger's URL | Optional HMAC signature; repeat a request with the same `Idempotency-Key` header and TriggerX returns the same run instead of starting a second one |
| **Event** | Another trigger's run succeeds, fails or finishes | Its output is available to the next run as `{{ upstream.output }}` |

- **What to run:** a prompt, a browser task or a workflow (latest version, or a pinned one).
- **Inputs:** map each variable to a fixed value, a template, or a field of the webhook payload or
  the upstream run.
- **Policies:** retries (attempts and back-off), time limit, what to do if a run is still going when
  the next one is due, missed-schedule handling, and output actions (store the result, POST it to a
  URL, or start another trigger).

## 4. Watch runs

**Runs** lists every run with its status, trigger, duration, tokens and estimated cost; filter by
status or trigger. A run's page shows the timeline, every **attempt** (a run can execute more than
once after a crash or retry — each one is listed), logs, the rendered prompt, the output, webhook
deliveries, and for browser tasks the steps with screenshots. Pages update live. **Cancel** stops a
queued or running run; **Re-run** starts a copy.

## 5. Automate a browser

**Browser Tasks → New task.** Give a start page and add steps: *Go to a URL, Click, Type into a
field, Choose an option, Tick a checkbox, Press a key, Hover, Wait, Scroll, Read data, Take a
screenshot, Check the page, Set a value, Read each item,* and *Read with AI* (sends the page text to
a prompt). Elements are found by CSS selector, visible text or role.

- Use stored secrets in steps as `{{ secrets.NAME }}` (**Settings → Secrets**); values never appear
  in run records.
- Reuse a signed-in session from **Settings → Browser sessions** instead of signing in on every run.
- A task may only open its allowed sites. Private and local addresses are blocked unless an admin
  allows the host under **Settings → Network**.
- **Test run** runs the task once; then attach it to any trigger.

## 6. Build a workflow

**Workflows → New workflow** (blank or from a template). Add steps from the palette and connect
them on the canvas: *Start, Prompt, Browser task, HTTP request, Transform, Condition, Switch, For
each, Parallel, Join, Delay, Set variable, Notify, End*.

- A step uses earlier results with `{{ steps.<step id>.output }}`, the workflow input with
  `{{ input.<name> }}` and variables with `{{ vars.<name> }}`.
- Problems (an unreachable step, a missing setting, a reference to a later step) are shown on the
  canvas before you can save.
- Each step can retry, have its own time limit, continue on error or follow an error path.
- **Test run** with sample input opens the run, which draws the workflow with each step's status,
  input and output. If a worker stops mid-run, another continues from the last finished step.
- Steps that act outside TriggerX (prompts, browser tasks, HTTP, notifications) are marked: after a
  crash they may run again.

## 7. Monitoring and alerts

- **Dashboard**: the last 24 hours, recent runs and upcoming schedules.
- **Monitoring**: runs over time by status, success rate, durations, tokens and cost by provider,
  model and trigger, the failing triggers, the queue, workers and the scheduler, for the last hour,
  day, 7 or 30 days.
- **Alerts** (admins create them): repeated failures of a trigger, failure rate, worker offline,
  scheduler lag, queue backlog, dead-lettered runs, provider sign-in errors, or daily spend. Every
  alert appears under the **bell**; admins can also send it to Slack, Discord, any webhook, or email
  (**Alerts → Channels**, with **Send test**). You get one notice when an alert fires and one when it
  recovers.

## 8. Calling TriggerX from scripts

**Settings → API tokens → Create token.** Choose *Read* or *Read + Write* and an expiry; copy the
token (shown once). Send it as `Authorization: Bearer tx_pat_…`. The token acts with your role.
Revoke it at any time. The API reference is in `docs/api/openapi.json`.

## 9. Workspace settings (admins)

- **Users**: add members with a role and initial password, change roles, disable accounts.
- **Network**: private hosts that browser tasks, HTTP steps and OpenAI-compatible providers may
  reach.
- **Email**: the SMTP server for workflow and alert email.
- **Security**: require two-factor sign-in for everyone.
- **Audit log**: who did what and when, filtered by person, action, resource and date; **Export
  CSV**.
