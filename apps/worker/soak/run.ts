// Soak test (P8-16): the real API and three real worker processes on an in-memory replica set
// with the Mock provider, under a mixed workload for SOAK_MINUTES (default 60):
//   schedules every 10–15 s, inbound webhooks (some repeated with the same Idempotency-Key),
//   event chaining, retryable failures, timeouts, and a worker hard-killed every 7 minutes.
// At the end it checks: no lost runs, no stuck runs, no duplicate runs per idempotency key, every
// re-execution recorded as an attempt and caused by an injected kill, and worker memory growth.
// The report goes to docs/reports/phase-8-soak.md. Run with `pnpm soak`.
//
// SOAK_FINAL=1 (P12-09, `pnpm soak:final`) runs the *production builds* (dist/, NODE_ENV=production)
// and adds browser task runs against the local fixture site and workflow runs; the report goes to
// docs/reports/final-soak.md. Build first with `pnpm build`.
import { type ChildProcess, fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateMasterKey } from '@triggerx/core';
import { createDatabase } from '@triggerx/db';
import { childProcessEnv, startTestReplSet } from '@triggerx/db/testing';
import { finalWorkloadChecks, setupFinalWorkload } from './final-workload';

const FINAL = process.env.SOAK_FINAL === '1';
const MINUTES = Number(process.env.SOAK_MINUTES ?? (FINAL ? 240 : 60));
const KILL_EVERY_MS = Number(process.env.SOAK_KILL_EVERY_MS ?? 7 * 60_000);
const API_PORT = 4020;
const API = `http://localhost:${API_PORT}`;
const ORIGIN = 'http://localhost:5199';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const apiDir = path.join(root, 'apps', 'api');
const workerDir = path.join(root, 'apps', 'worker');
const startedAt = new Date();
const log = (message: string, data: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ t: new Date().toISOString(), message, ...data }));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function spawnApp(dir: string, env: Record<string, string>, name: string) {
  // The final soak runs the bundles a deployment runs; the Phase 8 soak runs the sources.
  const child = fork(path.join(dir, FINAL ? 'dist/main.js' : 'src/main.ts'), [], {
    cwd: dir,
    execArgv: FINAL ? [] : ['--import', 'tsx'],
    env: childProcessEnv(env),
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  let tail = '';
  const keep = (chunk: Buffer) => (tail = (tail + chunk.toString()).slice(-4_000));
  child.stdout?.on('data', keep);
  child.stderr?.on('data', keep);
  const ready = new Promise<void>((resolve, reject) => {
    child.on('message', (m: { type?: string }) => m.type === 'ready' && resolve());
    child.once('exit', (code) => reject(new Error(`${name} exited (${code}):\n${tail}`)));
  });
  return { child, ready };
}

async function main() {
  const replSet = await startTestReplSet();
  const dbName = `soak_${randomBytes(4).toString('hex')}`;
  const masterKey = generateMasterKey('soak');
  const base = {
    NODE_ENV: FINAL ? 'production' : 'test',
    MONGODB_URI: replSet.uri,
    MONGODB_DB_NAME: dbName,
    LOG_LEVEL: 'warn',
    // Screenshots of the final soak's browser runs stay inside the project.
    ARTIFACTS_DIR: path.join(root, '.data', 'soak-artifacts', dbName),
  };

  // The local fixture website browser tasks open (final soak only; no third-party site is used).
  let site: ChildProcess | null = null;
  let siteUrl = '';
  if (FINAL) {
    site = fork(path.join(root, 'tests', 'e2e', 'fixtures', 'site-server.mjs'), [], {
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    siteUrl = await new Promise<string>((resolve, reject) => {
      site?.on(
        'message',
        (m: { type?: string; url?: string }) => m.type === 'ready' && m.url && resolve(m.url),
      );
      site?.once('exit', (code) => reject(new Error(`fixture site exited (${code})`)));
    });
  }

  const api = spawnApp(
    apiDir,
    {
      ...base,
      DB_AUTO_MIGRATE: 'true',
      API_PORT: String(API_PORT),
      WEB_ORIGINS: ORIGIN,
      PUBLIC_API_URL: API,
      SCHEDULE_MIN_INTERVAL_SECONDS: '5',
      AUTH_RATE_LIMIT_PER_15_MIN: '1000',
      API_RATE_LIMIT_PER_MINUTE: '100000',
      WEBHOOK_RATE_LIMIT_PER_MINUTE: '10000',
      TRIGGERX_MASTER_KEY: masterKey,
    },
    'api',
  );
  await api.ready;

  // ── Workers: w0 is never killed (memory reference); w1 and w2 are killed in turn. ──
  const workers = new Map<string, ChildProcess>();
  const kills: Array<{ workerId: string; at: string }> = [];
  let generation = 0;
  async function startWorker(slot: number) {
    generation += 1;
    const id = `soak-w${slot}-g${generation}`;
    const w = spawnApp(
      workerDir,
      {
        ...base,
        WORKER_ID: id,
        WORKER_HEALTH_PORT: '0',
        WORKER_CONCURRENCY: '8',
        JOB_LEASE_MS: '10000',
        RECOVERY_INTERVAL_MS: '2000',
        HEARTBEAT_INTERVAL_MS: '5000',
        TRIGGERX_MASTER_KEY: masterKey,
        PLAYWRIGHT_BROWSERS_PATH: path.join(root, '.cache', 'ms-playwright'),
      },
      id,
    );
    await w.ready;
    workers.set(`slot${slot}`, w.child);
    return id;
  }
  const slotIds = new Map<number, string>();
  for (const slot of [0, 1, 2]) slotIds.set(slot, await startWorker(slot));

  // ── Setup over the real API ──
  let cookie = '';
  let csrf = '';
  async function call<T>(
    method: string,
    route: string,
    body?: unknown,
  ): Promise<{ status: number; body: T }> {
    const res = await fetch(`${API}${route}`, {
      method,
      headers: {
        origin: ORIGIN,
        cookie,
        'x-csrf-token': csrf,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const setCookie = res.headers.getSetCookie();
    if (setCookie.length) cookie = setCookie.map((c) => c.split(';')[0]).join('; ');
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : null) as T };
  }
  const reg = await call<{ csrfToken: string }>('POST', '/api/auth/register', {
    name: 'Soak',
    email: 'soak@example.com',
    password: 'soak test password 2026',
  });
  csrf = reg.body.csrfToken;
  const provider = await call<{ id: string }>('POST', '/api/providers', {
    name: 'Mock',
    type: 'mock',
    defaultModel: 'mock-echo',
  });
  const prompt = async (name: string, model: string) =>
    (
      await call<{ id: string }>('POST', '/api/prompts', {
        name,
        description: '',
        tags: ['soak'],
        systemPrompt: '',
        template: 'Report on {{ topic }}',
        variables: [
          { name: 'topic', type: 'string', required: true, defaultValue: null, description: '', options: [] },
        ],
        settings: {
          connectionId: provider.body.id,
          model,
          temperature: null,
          maxTokens: null,
          topP: null,
          outputFormat: 'text',
          jsonSchema: null,
        },
        note: '',
      })
    ).body.id;
  const echo = await prompt('Echo', 'mock-echo');
  const slow = await prompt('Slow', 'mock-slow');
  const flaky = await prompt('Flaky', 'mock-error-provider_unavailable');
  const sleeper = await prompt('Sleeper', 'mock-sleep-15');

  const target = (id: string) => ({ type: 'prompt', id, versionPolicy: 'latest', version: null });
  const fixed = { topic: { source: 'static', value: 'the soak' } };
  const trigger = async (body: Record<string, unknown>) => {
    const res = await call<{ id: string; webhook: { url: string } | null }>('POST', '/api/triggers', body);
    if (res.status !== 201) throw new Error(`trigger create failed: ${JSON.stringify(res.body)}`);
    return res.body;
  };
  const schedule = (cron: string) => ({
    kind: 'cron',
    cron,
    timezone: 'UTC',
    startAt: null,
    endAt: null,
    maxRuns: null,
    misfirePolicy: 'fire_once',
    catchUpLimit: 10,
    jitterSeconds: 0,
  });
  const scheduleIds: string[] = [];
  for (let i = 0; i < 4; i += 1) {
    scheduleIds.push(
      (
        await trigger({
          name: `Every 10 s #${i}`,
          type: 'schedule',
          schedule: schedule('*/10 * * * * *'),
          target: target(echo),
          inputMapping: fixed,
        })
      ).id,
    );
  }
  scheduleIds.push(
    (
      await trigger({
        name: 'Slow every 15 s',
        type: 'schedule',
        schedule: schedule('*/15 * * * * *'),
        target: target(slow),
        inputMapping: fixed,
      })
    ).id,
  );
  const hook = await trigger({
    name: 'Inbound',
    type: 'webhook',
    webhook: { requireSignature: false },
    target: target(echo),
    inputMapping: { topic: { source: 'template', template: '{{ payload.subject }}' } },
  });
  await trigger({
    name: 'After inbound',
    type: 'event',
    event: { sourceTriggerId: hook.id, on: 'success' },
    target: target(echo),
    inputMapping: { topic: { source: 'template', template: 'follow-up {{ upstream.status }}' } },
  });
  const flakyTrigger = await trigger({
    name: 'Flaky',
    type: 'manual',
    target: target(flaky),
    inputMapping: fixed,
    retry: { maxAttempts: 2, backoff: 'fixed', initialDelaySeconds: 1, maxDelaySeconds: 1 },
  });
  const sleeperTrigger = await trigger({
    name: 'Sleeper',
    type: 'manual',
    target: target(sleeper),
    inputMapping: fixed,
    timeoutSeconds: 10,
    retry: { maxAttempts: 1, backoff: 'fixed', initialDelaySeconds: 1, maxDelaySeconds: 1 },
  });
  if (FINAL) scheduleIds.push(...(await setupFinalWorkload(call, siteUrl, echo)).scheduleIds);
  log('setup done', { minutes: MINUTES, final: FINAL });

  // ── Load ──
  const accepted = new Set<string>();
  const duplicates = { sent: 0, deduplicated: 0 };
  const manualRuns = new Set<string>();
  const hookPath = new URL(hook.webhook!.url).pathname;
  let stop = false;
  let n = 0;
  const loops = [
    (async () => {
      while (!stop) {
        n += 1;
        const key = `soak-${n}`;
        const send = () =>
          fetch(`${API}${hookPath}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'idempotency-key': key },
            body: JSON.stringify({ subject: `event ${n}` }),
          }).then((r) => r.json() as Promise<{ runId: string; duplicate: boolean }>);
        const first = await send().catch(() => null);
        if (first) accepted.add(first.runId);
        if (n % 10 === 0) {
          duplicates.sent += 1;
          const again = await send().catch(() => null);
          if (again?.duplicate && again.runId === first?.runId) duplicates.deduplicated += 1;
        }
        await sleep(3_000);
      }
    })(),
    (async () => {
      while (!stop) {
        const res = await call<{ run: { id: string } }>('POST', `/api/triggers/${flakyTrigger.id}/run`, {
          input: {},
        }).catch(() => null);
        if (res?.status === 201) manualRuns.add(res.body.run.id);
        await sleep(15_000);
      }
    })(),
    (async () => {
      while (!stop) {
        const res = await call<{ run: { id: string } }>('POST', `/api/triggers/${sleeperTrigger.id}/run`, {
          input: {},
        }).catch(() => null);
        if (res?.status === 201) manualRuns.add(res.body.run.id);
        await sleep(30_000);
      }
    })(),
  ];

  // ── Faults and memory sampling ──
  const db = createDatabase({ uri: replSet.uri, dbName });
  await db.connect();
  const rss: Array<{ minute: number; rssMb: number }> = [];
  const endAt = startedAt.getTime() + MINUTES * 60_000;
  let nextKill = Date.now() + KILL_EVERY_MS;
  let victimSlot = 1;
  let minute = 0;
  while (Date.now() < endAt) {
    await sleep(Math.min(60_000, endAt - Date.now()));
    minute += 1;
    const w0 = await db.models.Worker.findById(slotIds.get(0)).lean();
    if (w0) rss.push({ minute, rssMb: w0.rssMb });
    const runs = await db.models.Run.countDocuments({}).setOptions({ crossWorkspace: true });
    log('progress', { minute, runs, rssMb: w0?.rssMb ?? null, kills: kills.length });
    if (Date.now() >= nextKill) {
      const victim = workers.get(`slot${victimSlot}`);
      const victimId = slotIds.get(victimSlot) as string;
      // Kill mid-job: wait (up to 60 s) until the victim is executing a run, so every kill
      // exercises lease-expiry recovery rather than hitting an idle worker.
      const busyBy = Date.now() + 60_000;
      while (
        Date.now() < busyBy &&
        !(await db.models.Run.exists({ status: 'running', workerId: victimId }).setOptions({
          crossWorkspace: true,
        }))
      ) {
        await sleep(200);
      }
      victim?.kill('SIGKILL');
      kills.push({ workerId: victimId, at: new Date().toISOString() });
      log('killed worker', { workerId: victimId });
      await sleep(3_000);
      slotIds.set(victimSlot, await startWorker(victimSlot));
      victimSlot = victimSlot === 1 ? 2 : 1;
      nextKill = Date.now() + KILL_EVERY_MS;
    }
  }

  // ── Drain ──
  stop = true;
  await Promise.all(loops);
  for (const id of scheduleIds) await call('PUT', `/api/triggers/${id}/enabled`, { enabled: false });
  const terminal: string[] = ['succeeded', 'failed', 'timed_out', 'cancelled'];
  const drainDeadline = Date.now() + 5 * 60_000;
  let open: number;
  do {
    await sleep(5_000);
    open = await db.models.Run.countDocuments({
      status: db.mongoose.trusted({ $nin: terminal }) as never,
    }).setOptions({ crossWorkspace: true });
  } while (open > 0 && Date.now() < drainDeadline);

  // ── Checks ──
  const runs = await db.models.Run.find({}).setOptions({ crossWorkspace: true }).lean();
  const byStatus: Record<string, number> = {};
  for (const r of runs) byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
  const ids = new Set(runs.map((r) => r._id.toString()));
  const lost = [...accepted, ...manualRuns].filter((id) => !ids.has(id));
  const stuck = runs.filter((r) => !terminal.includes(r.status));
  const keys = new Map<string, number>();
  for (const r of runs) keys.set(r.idempotencyKey, (keys.get(r.idempotencyKey) ?? 0) + 1);
  const duplicateKeys = [...keys.values()].filter((c) => c > 1).length;
  const triggers = await db.models.Trigger.find({
    _id: db.mongoose.trusted({ $in: scheduleIds.map((id) => new db.mongoose.Types.ObjectId(id)) }),
  })
    .setOptions({ crossWorkspace: true })
    .lean();
  const scheduleMismatch = triggers.filter(
    (t) => runs.filter((r) => r.triggerId?.equals(t._id) && r.scheduledFor).length !== t.firedCount,
  ).length;
  const attempts = await db.models.RunAttempt.find({}).setOptions({ crossWorkspace: true }).lean();
  const attemptsPerRun = new Map<string, number>();
  for (const a of attempts)
    attemptsPerRun.set(a.runId.toString(), (attemptsPerRun.get(a.runId.toString()) ?? 0) + 1);
  const unrecorded = runs.filter((r) => (attemptsPerRun.get(r._id.toString()) ?? 0) !== r.attempt).length;
  const killed = new Set(kills.map((k) => k.workerId));
  const lostAttempts = attempts.filter((a) => a.error?.category === 'worker_lost');
  const unexplained = lostAttempts.filter((a) => !killed.has(a.workerId)).length;
  const reExecuted = new Set(lostAttempts.map((a) => a.runId.toString())).size;
  const warm = rss.find((s) => s.minute >= Math.max(1, Math.round(MINUTES / 6))) ?? rss[0];
  const last = rss.at(-1);
  const growth = warm && last ? (last.rssMb - warm.rssMb) / warm.rssMb : 0;

  const checks = [
    ['At least 3,000 runs', runs.length >= 3_000 || MINUTES < 60, `${runs.length}`],
    [
      'No lost runs (every accepted webhook and Run now has its run)',
      lost.length === 0,
      `${lost.length} missing`,
    ],
    ['No stuck runs after draining', stuck.length === 0, `${stuck.length} not finished`],
    [
      'No duplicate runs per idempotency key',
      duplicateKeys === 0,
      `${duplicateKeys} keys with more than one run`,
    ],
    [
      'Repeated webhooks returned the existing run',
      duplicates.deduplicated === duplicates.sent,
      `${duplicates.deduplicated} of ${duplicates.sent}`,
    ],
    [
      'One run per schedule slot (runs = firedCount per schedule trigger)',
      scheduleMismatch === 0,
      `${scheduleMismatch} triggers differ`,
    ],
    ['Every execution recorded as an attempt', unrecorded === 0, `${unrecorded} runs differ`],
    [
      'Every lost attempt belongs to a killed worker',
      unexplained === 0,
      `${lostAttempts.length} lost attempts, ${unexplained} unexplained`,
    ],
    [
      'Worker memory growth after warm-up < 20 %',
      growth < 0.2,
      `${warm?.rssMb ?? '?'} MB → ${last?.rssMb ?? '?'} MB (${(growth * 100).toFixed(1)} %)`,
    ],
    ...(FINAL ? finalWorkloadChecks(runs) : []),
  ] as const;
  const passed = checks.every(([, ok]) => ok);

  const report = `# ${FINAL ? 'Final soak test (P12-09)' : 'Phase 8 soak test'}

- **Date:** ${startedAt.toISOString().slice(0, 10)}
- **Result:** ${passed ? '✅ passed' : '❌ failed'}
- **Duration:** ${MINUTES} minutes of load, then draining (schedules turned off, in-flight runs finished)
- **Setup:** real API process + 3 worker processes (each WORKER_CONCURRENCY 8, lease 10 s), in-memory MongoDB replica set, Mock provider (no real AI calls)${FINAL ? '; **production builds** (`dist/main.js`, `NODE_ENV=production`)' : ''}
- **Workload:** 4 schedules every 10 s and 1 slow schedule every 15 s; an inbound webhook every 3 s (every 10th sent twice with the same Idempotency-Key) chained to an event trigger; a retryable failing prompt every 15 s (2 attempts); a 15 s prompt with a 10 s timeout every 30 s${FINAL ? '; a browser task (headless Chromium reading the local fixture shop) every 30 s; a workflow (transform → prompt → end) every 20 s' : ''}
- **Faults:** a worker hard-killed (SIGKILL) every ${Math.round(KILL_EVERY_MS / 60_000)} minutes and restarted 3 s later (${kills.length} kills); worker 0 was never killed and is the memory reference

## Checks

| Check | Result | Detail |
|---|---|---|
${checks.map(([name, ok, detail]) => `| ${name} | ${ok ? '✅' : '❌'} | ${detail} |`).join('\n')}

## Runs

| Status | Count |
|---|---|
${Object.entries(byStatus)
  .sort()
  .map(([status, count]) => `| ${status} | ${count} |`)
  .join('\n')}
| **total** | **${runs.length}** |

- Runs re-executed after a worker was killed: ${reExecuted} (each recorded as an extra attempt marked as a recovery)
- Dead-lettered runs (retryable failures out of attempts): ${runs.filter((r) => r.deadLettered).length}
- Attempts recorded: ${attempts.length}

## Injected kills

${kills.map((k) => `- ${k.at}: ${k.workerId}`).join('\n') || '- none'}

## Worker 0 memory (RSS, MB, sampled each minute)

${rss.map((s) => `${s.minute}:${s.rssMb}`).join(' · ')}
`;
  mkdirSync(path.join(root, 'docs', 'reports'), { recursive: true });
  const reportPath = path.join(
    root,
    'docs',
    'reports',
    process.env.SOAK_REPORT ?? (FINAL ? 'final-soak.md' : 'phase-8-soak.md'),
  );
  writeFileSync(reportPath, report);
  log('report written', { reportPath, passed });

  for (const child of workers.values()) child.send({ type: 'shutdown' });
  api.child.send({ type: 'shutdown' });
  site?.send({ type: 'shutdown' });
  await sleep(5_000);
  for (const child of [...workers.values(), api.child]) if (child.exitCode === null) child.kill('SIGKILL');
  await db.disconnect();
  await replSet.stop();
  process.exit(passed ? 0 : 1);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
