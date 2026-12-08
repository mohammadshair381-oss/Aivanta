# Operating Aivanta

For the people who keep Aivanta running after it is deployed ([DEPLOYMENT.md](DEPLOYMENT.md)).
Commands are shown for a source checkout (`pnpm …`); with Docker Compose run the equivalent inside
a container (`docker compose run --rm api node dist/db-tool.main.js …`).

## 1. Health at a glance

| Where | What it tells you |
|---|---|
| Dashboard → **Monitoring** | Runs over time, success rate, p50/p95 duration, cost by provider/model/trigger, top failing triggers, queue depth and age, re-executions, each worker's heartbeat and memory, scheduler leader and lag |
| `GET /health` (API), `GET 127.0.0.1:4100/health` (worker) | The process is alive and reaches the database |
| `GET /ready` (both) | Ready for traffic: database up, migrations current, indexes in sync; worker also needs a recent heartbeat. 503 otherwise, with the failing check named |
| `GET /metrics` (both) | Prometheus metrics; see section 6 |
| Dashboard → **Alerts** and the bell | Alert rules evaluated every minute by one worker; notices on change and on recovery |
| Logs | JSON lines on stdout (pino), with `requestId`, `runId`, `jobId` and `workerId`. Secrets and the database URI are masked |

## 2. Backups and restore

**Atlas backups** (dedicated tiers) are the primary backup of the database: turn on Cloud Backup
with point-in-time restore and restore through the Atlas UI into a new cluster, then point
`MONGODB_URI` at it.

**`pnpm db:backup`** writes a portable copy of the database plus the artifacts (which Atlas does
not hold), read from the configured store: the artifacts folder, or the bucket when
`ARTIFACTS_STORE=s3` (run it with the same `ARTIFACTS_*` settings as the apps):

```bash
pnpm db:backup                       # → .data/backups/<database>-<time>/
pnpm db:backup /mnt/backups/aivanta-2026-12-01
```

- Every collection as canonical Extended JSON (types preserved), each collection's indexes, a
  manifest with document counts and SHA-256 checksums, and every artifact as a file under
  `artifacts/`.
- It only reads from the database. Run it daily (Task Scheduler, cron) and copy the folder off
  the machine. Backups contain encrypted secrets, so they are useless without the master key — back
  the key up separately and never next to the backups.

**Restore** into a new, **empty** database:

```bash
# point .env at the new database (MONGODB_DB_NAME=aivanta_restored, for example)
pnpm db:restore .data/backups/aivanta-2026-12-01T03-00-00-000Z
```

It refuses to run if any target collection has data, checks every file against its checksum before
writing, recreates the indexes, and verifies the restored documents against the checksums.
Collection rules are not part of a backup: if a worker block was in place, apply it again with
`pnpm db:worker-block -- --apply`, using a user allowed to change collection rules (docs/SECURITY.md). Artifacts
go into the configured store (folder or bucket); objects that already exist there are left as they
are. Then start the API and workers against the restored database.

## 3. Upgrades

1. Read the release notes; compare your env files with `deploy/env/*.env.example` for new settings.
2. Take a backup (Atlas snapshot or `pnpm db:backup`).
3. Build, then review `pnpm db:migrate` (a dry run: what each pending migration would add or change), then
   apply with `pnpm db:migrate -- --apply` and run `pnpm db:indexes` (or `docker compose run --rm migrate`).
   Both are idempotent; migrations are never edited once released. The API never migrates on startup (ADR-043).
4. Restart the API, then the workers one at a time. In-flight jobs of a stopping worker finish or
   are handed back; nothing is lost (see section 7).
5. Check `/ready` and the Monitoring page.

To roll back, deploy the previous version; restore a backup only if a migration changed data in a
way the old version cannot read (the release notes say so).

## 4. Rotating the master key

1. `pnpm secrets:generate-key` → the new key.
2. In **both** env files: set `TRIGGERX_MASTER_KEY` to the new key and put the old one in
   `TRIGGERX_MASTER_KEY_PREVIOUS`. Restart the API and workers (they can now read both).
3. `pnpm secrets:rotate` re-encrypts provider keys, vault secrets, browser sessions, webhook tokens
   and signing secrets, and two-factor secrets. Re-run it until it reports nothing left to rotate
   and no conflicts. It is safe to interrupt.
4. Remove the old key from `TRIGGERX_MASTER_KEY_PREVIOUS` and restart.

Other credentials: change the Atlas user's password (update both env files); rotate a provider key
at the provider and in **Providers**; rotate a webhook URL or signing secret on the trigger page;
revoke API tokens under **Settings → API tokens**.

## 5. Scaling

- **More throughput:** start more workers (more processes or machines, or
  `docker compose up -d --scale worker=N`). Each takes up to `WORKER_CONCURRENCY` jobs (default 4)
  and `BROWSER_CONCURRENCY` browser runs (default 2; 0 turns browser runs off on that worker).
- **Per-provider limits:** set *At most at once* and *Requests per minute* on a provider
  connection; workers share these limits through the database.
- **Scheduler:** always exactly one leader, chosen automatically. Others take over within about 11
  seconds if it stops. Set `SCHEDULER_ENABLED=false` on workers that should never lead.
- **API:** several API instances can run behind a load balancer; sessions, rate limits and live
  updates all go through MongoDB.
- **Memory:** run workers under `pnpm worker:supervise` (or PM2 `max_memory_restart`) so a worker
  whose memory keeps growing is recycled gracefully.

## 6. Monitoring with Prometheus

```yaml
scrape_configs:
  - job_name: aivanta-api
    authorization: { credentials: <METRICS_TOKEN> }
    static_configs: [{ targets: ['api-host:4000'] }]
  - job_name: aivanta-worker
    authorization: { credentials: <WORKER_METRICS_TOKEN> }
    static_configs: [{ targets: ['worker-host:4100'] }]
```

Useful series (all prefixed `triggerx_`; the prefix keeps the former product name so existing
dashboards keep working, see [REBRAND.md](REBRAND.md)): `http_requests_total`, `http_request_duration_seconds`,
`queue_ready_jobs`, `queue_oldest_ready_age_seconds`, `queue_jobs{status="dead_lettered"}`,
`worker_jobs_active`, `worker_heartbeat_age_seconds`, `scheduler_leader`, `scheduler_lag_seconds`,
`process_resident_memory_bytes`. The built-in alert rules cover the same signals without
Prometheus.

## 7. What Aivanta guarantees

The full description is in [RELIABILITY.md](RELIABILITY.md). In short:

- **Run creation is deduplicated:** one run per schedule slot, per webhook `Idempotency-Key`, per
  chained parent run and per Run-now request.
- **Execution is at-least-once:** every queued run ends succeeded, failed or dead-lettered; it is
  never silently lost. A run **may execute again** after a worker crash or lost lease; every
  execution is recorded as an attempt (shown on the run page).
- **External actions are not exactly-once:** AI calls, outbound webhooks, HTTP steps, emails and
  browser actions can repeat after a crash or retry. Outbound requests carry a stable
  `Idempotency-Key` so receivers can ignore repeats.
- **Workflows resume from their last finished step;** the step in progress during a crash may run
  again.

## 8. Retention

- `RETENTION_DAYS` (default 30): run logs, delivery records, run inputs/outputs and screenshots
  older than this are removed; the run summary (status, timing, tokens, cost) stays.
- Notifications: 90 days. Sessions: idle and absolute expiry. Worker records: a day after the
  last heartbeat.

## 9. Troubleshooting

| Symptom | Likely cause | What to do |
|---|---|---|
| API or worker exits at start with a list of settings | Missing or invalid env values | Fix the named settings; compare with `deploy/env/*.env.example` |
| "database unavailable" at start | Atlas IP access list, wrong URI or credentials, DNS | `pnpm db:ping`; check Atlas → Network Access and the database user |
| `querySrv ECONNREFUSED _mongodb._tcp...` (or `ETIMEOUT`), while `nslookup -type=SRV` works | Node.js cannot reach the system's DNS server for the SRV lookup | Set `MONGODB_DNS_SERVERS` (e.g. `8.8.8.8,1.1.1.1`) for the API, worker and database commands. Only `mongodb+srv://` lookups use them; everything else keeps the operating system's resolver |
| `/ready` returns 503 with `migrations: pending` | A deploy skipped the migration step | Review `pnpm db:migrate` (dry run), then `pnpm db:migrate -- --apply` and `pnpm db:indexes` |
| Schedules do not fire | No worker running, or none with the scheduler enabled | Monitoring → scheduler "Not ticking"; start a worker; Triggers → Upcoming runs warns too |
| Runs stay *queued* | No worker, or all workers busy | Monitoring → queue depth and age, workers; add workers or raise `WORKER_CONCURRENCY` |
| Runs fail with `auth` / `permission` | The provider rejected the key | Providers → Test connection; update the key |
| Browser runs fail with "not allowed" | The site is private or not in the task's allowed sites | Add the host under Settings → Network (private hosts) or the task's allowed sites |
| Browser runs fail to start Chromium | Chromium or its libraries are missing | `pnpm browsers:install`; on Linux also install Chromium's system libraries |
| Webhook senders get 429 | More than `WEBHOOK_RATE_LIMIT_PER_MINUTE` per URL | Raise the limit or slow the sender |
| Sign-in blocked "too many attempts" | Lockout after repeated failures | Wait `LOGIN_LOCKOUT_MINUTES`, or an admin resets the password |
| Members are sent to Security right after sign-in | An admin requires two-factor sign-in | They set it up there; until then nothing else is available |
| A worker shows *stale* or *offline* | It stopped heartbeating (crash, overload) | Its jobs are recovered by others after their lease; check its logs and memory |
| Disk filling up | Artifacts or backups | Lower `RETENTION_DAYS`; move old backups off the machine |
