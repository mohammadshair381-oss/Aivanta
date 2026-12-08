# Reliability: what Aivanta guarantees

Aivanta is built to keep running for weeks without losing work. This page explains exactly what
that means, and what it does **not** promise.

Nothing in Aivanta is "exactly-once". Runs are created at most once per event, and every run is
executed **at least once**. A run can execute more than once, and an action with outside effects
(an AI call, a webhook, an email, a browser action) can happen more than once. Everything that
happens is recorded, so you can always see it.

## The guarantees

| What | Guarantee | How |
|---|---|---|
| **Creating runs:** a schedule slot, a webhook call with an `Idempotency-Key`, a chained run, "Run now" with a request ID | **Deduplicated.** At most one run per key. Repeating the same delivery returns the existing run. | Unique indexes in the database: one run per idempotency key, and one per trigger and schedule slot. |
| **Executing runs** | **At least once.** Every run ends as succeeded, failed, timed out or cancelled (or dead-lettered). It is never silently lost, but it **may execute more than once** if a worker crashes, stalls or loses its lease. | A persistent job queue in MongoDB with leases, heartbeats, crash recovery, a reconciler and retries. |
| **Workflow and browser steps** | **Finished steps are not run again** after a recovery. The step that was **in progress** when a worker stopped may run again. | Each step's result is saved before the workflow moves on; a resumed run continues from those checkpoints. Step writes need the run's current lease. |
| **Two workers at once** | Only one worker holds a valid lease on a job at a time. A worker that lost its lease cannot write a result. | Every claim gets a unique lease token, checked on every heartbeat and on completion. |
| **Outside actions:** AI calls, outbound webhooks, HTTP requests, emails, browser actions | **No exactly-once guarantee (at least once at best).** They can repeat after a crash, a timeout or a retry. An AI call that timed out on our side may still have completed, and been billed, at the provider. | Each attempt is recorded and visible. Webhooks carry a stable `Idempotency-Key` header. Retries follow the trigger's policy. |

## What this looks like in the app

- **Attempts.** A run page lists every execution. When a worker stops in the middle of a run (for
  example, the machine restarts), the run's lease expires after the lease time (`JOB_LEASE_MS`,
  default 30 s) and another worker runs it again within seconds. The lost attempt shows *worker
  lost* and the next one shows **Recovery**.
- **Retries.** Errors that are usually temporary (rate limits, provider outages, network errors)
  are retried with a pause that doubles each time, up to the trigger's maximum. A provider's
  "retry after" hint is honoured. Errors that will not go away by themselves (a bad API key, an
  invalid request, output that does not match the JSON Schema) fail at once.
- **Dead letters.** When every attempt failed with a temporary error, the run is marked **Dead
  letter**. So is a run whose last attempt was lost before it even started (the worker stopped
  between picking it up and starting it): it shows *worker lost* with the note "Job dead-lettered
  before the run started", instead of waiting forever. Filter the Runs page by *Dead letters*, fix the cause, then use **Run again**.
- **Timeouts.** A run that takes longer than its trigger's time limit is stopped and marked *timed
  out*. A provider call that was already sent may still complete at the provider.
- **Cancel.** A queued run is cancelled at once. A running run stops within a few seconds. Work
  already sent to a provider or a website cannot be taken back.
- **A trigger's last run.** The Triggers list and each trigger's page show the status of its
  newest run and follow it as it changes (queued, running, waiting to retry, then the result),
  without reloading. Each change is copied from the run right after it is saved; the copy never
  goes backwards (an older run finishing late, or a delayed write from a stalled worker, is
  ignored). If a worker stops between saving the run and copying its status, the after-run step
  and the worker's reconciler copy it again within about 15 seconds.
- **Shutting down.** A worker that is asked to stop finishes its running jobs within
  `SHUTDOWN_GRACE_MS` (default 30 s). Anything still running after that goes back to the queue
  for another worker.

## Schedules

- One worker at a time is the scheduler. If it stops, another takes over within about 11 seconds.
- Each schedule slot creates at most one run, even with several workers and crashes.
- Slots missed while Aivanta was down follow the trigger's **If runs are missed** setting:
  *Run once to catch up* (the default), *Run each missed time* (up to a limit) or *Skip them*.
- Daylight-saving rules: a time that does not exist on the day the clocks go forward (such as
  02:30) runs once, at 03:30. A time that happens twice on the day the clocks go back runs once.

## Webhooks you receive

- Send an `Idempotency-Key` header with each event. Sending the same key again returns the run
  that already exists (`"duplicate": true`) instead of starting a second one.
- Without the header, every request starts a new run, so a retry by the sender is a new run.

## Webhooks Aivanta sends

- Results are POSTed with an `Idempotency-Key` header that stays the same on every try of the same
  delivery: `<run id>:<action number>`. Use it to ignore repeats.
- Failed deliveries (network errors, HTTP 5xx, 408 and 429) are tried up to 5 times, with growing
  pauses. Every try is listed on the run page under **Deliveries**.
- Private and loopback addresses are refused.

## Results Aivanta emails

- A task whose result goes to an email address sends it through the mail server in Settings →
  Email, as a delivery listed on the run page (address `mailto:…`).
- Like a webhook, an email is sent **at least once**: a worker that stops right after sending can
  send it again. Mail servers have no `Idempotency-Key`, so a repeat arrives as a second email.
- Network and server errors are tried up to 5 times. A missing or refused mail server fails the
  delivery at once, since retrying cannot fix it.

## Chains

- An event trigger starts at most one run for each run it follows (deduplicated by the parent
  run).
- A chain stops after `MAX_CHAIN_DEPTH` runs (default 5), so triggers cannot keep each other
  running forever. Loops are also rejected when a trigger is saved.


**After-run steps are never silently dropped.** Starting chained runs and sending webhooks happens
in a separate step after each run, with 5 attempts. If those are used up (repeated errors, or
workers that stopped), the step is put back in the queue after a pause (1 minute, then longer each
time, at most 6 hours) until it completes, and each retry is written to the run's logs. Repeating
it starts no second chained run and does not re-send a webhook that already went out or gave up; a
webhook whose worker stopped mid-request may be sent again, with the same Idempotency-Key.
## Workflows

- **Checkpoints.** Each step of a workflow saves its result before the next step starts. If a
  worker stops in the middle, another worker continues from the last saved step: steps that
  finished are not run again, and the step that was running when the worker stopped runs again
  (its attempt number goes up). Steps that act outside Aivanta (prompts, browser tasks, HTTP
  requests and notifications) are marked in the builder, because they can happen twice; HTTP and
  webhook requests carry a stable `Idempotency-Key` (`<run>:<step>`) so receivers can ignore
  repeats.
- **Long delays** do not keep a worker busy. The run waits as *retry scheduled* until the delay
  is over, then any worker continues it. The workflow's time limit counts running time only.
- **Errors.** A step can retry, continue on error, or send the run down its error path. Otherwise
  the run fails, and a retry of the run continues from the last saved step.
- **Cancel** stops the steps in progress within seconds.

## Publishing automations (social posts)

An automation's schedule is an ordinary schedule trigger, so everything under *Schedules* applies: one run per slot, and a slot missed during downtime is either published once, late (`fire_once`, the default), or skipped (`skip`). Missed slots are never replayed in bulk.

Publishing to a Facebook Page is an external action with no idempotency key, so Aivanta is deliberately careful:

- The text of a post is written once per run and reused by retries.
- A post is sent again automatically only when Facebook certainly did not take it (a refusal such as a rate limit, or a request that never left the server).
- After a time-out, a server error or a worker crash while sending, the outcome is unknown. Aivanta looks for the post on the Page; if it finds it, the post is confirmed. If not, the post is marked **Needs verification** and nothing more is sent until a person decides. A post can therefore need a manual check, but it is not posted twice on its own.
- **Published** is shown only after the post was read back from the Page, with its link.
- A failed post never switches the automation off: the next slot runs as usual.

## Alerts and notifications

- **Evaluation.** One worker at a time (it holds the `alert-evaluator` lease) checks every enabled
  alert rule once a minute (`ALERT_EVALUATION_INTERVAL_MS`). If that worker stops, another takes
  the lease within three intervals.
- **One notice per change.** A rule's change from OK to firing, and back, is a compare-and-set on
  its stored state, so each change creates exactly one notification even if two workers evaluate
  at the same moment. A rule that stays firing sends nothing more until it recovers.
- **Sending is at-least-once.** The bell (in-app) entry is written at once. Webhook and email
  notices are queued jobs, retried after network errors and HTTP 5xx/429 (3 tries), and the result
  is stored on the notification. A worker crash right after a send can repeat it; webhook notices
  carry `Idempotency-Key: <notification id>`. Test sends happen only when someone presses
  **Send test**.
- **Worker offline** uses the worker records, which are kept for a day after the last heartbeat. A
  worker that restarts on the same host replaces its crashed predecessor's record.

## Keeping data

- Run logs and delivery records are deleted after `RETENTION_DAYS` (default 30).
- After the same period, the input, output and rendered prompt of finished runs are removed. The
  run itself (status, timing, tokens, cost) is kept.
- Notifications are deleted after 90 days.
- Run logs and stored run errors never contain recognisable secrets: API keys, bearer tokens,
  passwords in `key=value` form and credentials inside URLs are masked before they are saved.

## How it is tested

- Queue contract tests: exclusive claims, lease fencing, retries, dead letters and recovery,
  passed by every queue implementation.
- Three real worker processes over 500 runs, with one worker hard-killed. Every run finishes
  with one final status (none stuck), and every execution, including repeats, is recorded as an
  attempt.
- A worker killed in the middle of a job: the run is recovered and re-executed as a new attempt.
- Workflows: a worker killed in the middle of a step, with two other workers taking over; the
  finished steps are not run again and the interrupted one runs once more.
- A 60-minute soak test with periodic worker kills. Results are in
  [`reports/phase-8-soak.md`](reports/phase-8-soak.md).
