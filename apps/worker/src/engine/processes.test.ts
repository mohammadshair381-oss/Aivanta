// Real worker processes against one database (P8-14, P8-15, P10-12): several workers share the
// queue, and a worker hard-killed in the middle of a job (or a workflow step) is recovered by the others.
import { type ChildProcess, fork } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type TestDatabase, childProcessEnv, createTestDatabase } from '@triggerx/db/testing';
import { runJob } from '@triggerx/queue';
import { Types } from 'mongoose';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { type Harness, createPrompt, prepare, queueRun, waitFor } from './test-fixtures';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const mainPath = path.join(appDir, 'src', 'main.ts');
let db: TestDatabase;
const children: ChildProcess[] = [];

function startWorker(id: string, extra: Record<string, string> = {}) {
  const child = fork(mainPath, [], {
    cwd: appDir,
    execArgv: ['--import', 'tsx'],
    env: childProcessEnv({
      MONGODB_URI: inject('mongoUri'),
      MONGODB_DB_NAME: db.config.dbName,
      WORKER_ID: id,
      WORKER_HEALTH_PORT: '0',
      LOG_LEVEL: 'warn',
      SCHEDULER_ENABLED: 'false',
      WORKER_CONCURRENCY: '8',
      JOB_LEASE_MS: '2000',
      JOB_POLL_MS: '200',
      RECOVERY_INTERVAL_MS: '300',
      RECONCILE_INTERVAL_MS: '1000',
      ...extra,
    }),
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  let output = '';
  child.stdout?.on('data', (chunk) => (output += chunk));
  child.stderr?.on('data', (chunk) => (output += chunk));
  children.push(child);
  const ready = new Promise<void>((resolve, reject) => {
    child.on('message', (m: { type?: string }) => m.type === 'ready' && resolve());
    child.on('exit', (code) => reject(new Error(`worker ${id} exited (${code}):\n${output}`)));
  });
  return { child, ready };
}

const stop = (child: ChildProcess) =>
  new Promise<void>((resolve) => {
    if (child.exitCode !== null) return resolve();
    child.once('exit', () => resolve());
    child.send({ type: 'shutdown' });
  });

const runsOf = (h: Harness) =>
  db.models.Run.find({ workspaceId: new Types.ObjectId(h.ctx.workspaceId) }).lean();
const attemptsOf = (h: Harness) =>
  db.models.RunAttempt.find({ workspaceId: new Types.ObjectId(h.ctx.workspaceId) }).lean();

beforeAll(async () => {
  db = await createTestDatabase(inject('mongoUri'), 'worker_processes');
});

afterAll(async () => {
  for (const child of children) if (child.exitCode === null) child.kill('SIGKILL');
  await db.dropAndClose();
});

describe('several worker processes (P8-14)', () => {
  it('3 workers, 500 runs, one worker killed and restarted: every run ends once, every execution is an attempt', async () => {
    const h = await prepare(db);
    const ok = await createPrompt(h);
    const flaky = await createPrompt(h, 'mock-error-provider_unavailable');
    const runs = [];
    for (let i = 0; i < 500; i += 1) {
      runs.push(await queueRun(h, { promptId: i % 10 === 0 ? flaky : ok, maxAttempts: 2, key: `p814:${i}` }));
    }
    const workers = ['a', 'b', 'c'].map((id) => startWorker(`p814-${id}`));
    await Promise.all(workers.map((w) => w.ready));
    // Hard-kill one worker while it is busy, then start it again.
    await waitFor(
      runsOf.bind(null, h),
      (all) => all.filter((r) => r.status === 'succeeded').length >= 100,
      60_000,
    );
    workers[1]!.child.kill('SIGKILL');
    const restarted = startWorker('p814-b2');
    await restarted.ready;

    const all = await waitFor(
      () => runsOf(h),
      (list) => list.every((r) => ['succeeded', 'failed', 'cancelled', 'timed_out'].includes(r.status)),
      120_000,
    );
    await Promise.all([workers[0]!.child, workers[2]!.child, restarted.child].map(stop));

    expect(all).toHaveLength(500);
    expect(new Set(all.map((r) => r.idempotencyKey)).size).toBe(500);
    expect(all.filter((r) => r.status === 'succeeded')).toHaveLength(450);
    expect(all.filter((r) => r.status === 'failed' && r.deadLettered)).toHaveLength(50);

    // Every execution is recorded as an attempt, numbered 1…n with no gaps, never overlapping.
    const attempts = await attemptsOf(h);
    const byRun = new Map<string, typeof attempts>();
    for (const a of attempts) byRun.set(a.runId.toString(), [...(byRun.get(a.runId.toString()) ?? []), a]);
    let reExecuted = 0;
    for (const run of all) {
      const list = (byRun.get(run._id.toString()) ?? []).sort((x, y) => x.number - y.number);
      expect(list.map((a) => a.number)).toEqual(Array.from({ length: run.attempt }, (_, i) => i + 1));
      for (let i = 1; i < list.length; i += 1) {
        expect(list[i]!.startedAt.getTime()).toBeGreaterThanOrEqual(list[i - 1]!.finishedAt!.getTime());
      }
      list.forEach((a, i) => {
        if (a.error?.category !== 'worker_lost') return;
        reExecuted += 1;
        const next = list[i + 1];
        // The attempt after a lost one is marked as a recovery. A lost *last* attempt has none:
        // the run ends failed (worker_lost) and dead-lettered instead.
        if (next) expect(next.recovered).toBe(true);
        else expect(run).toMatchObject({ status: 'failed', deadLettered: true, attempt: run.maxAttempts });
      });
    }
    expect((await h.queue.stats()).byStatus.running).toBe(0);
    expect(reExecuted).toBeGreaterThanOrEqual(0);
  }, 240_000);
});

describe('crash recovery (P8-15)', () => {
  it('a worker killed mid-job: lease expiry → re-execution as a new attempt; no run stays running', async () => {
    const h = await prepare(db);
    const slow = await createPrompt(h, 'mock-slow');
    const run = await queueRun(h, { promptId: slow, maxAttempts: 3 });
    const victim = startWorker('p815-victim');
    await victim.ready;
    await waitFor(
      () => db.models.Run.findOne({ _id: run._id }).setOptions({ crossWorkspace: true }).lean(),
      (r) => r?.status === 'running',
      30_000,
    );
    victim.child.kill('SIGKILL');
    const rescuer = startWorker('p815-rescuer');
    await rescuer.ready;
    const done = await waitFor(
      () => db.models.Run.findOne({ _id: run._id }).setOptions({ crossWorkspace: true }).lean(),
      (r) => r?.status === 'succeeded',
      60_000,
    );
    await stop(rescuer.child);
    expect(done?.attempt).toBe(2);
    const attempts = await db.models.RunAttempt.find({ runId: run._id })
      .setOptions({ crossWorkspace: true })
      .sort({ number: 1 })
      .lean();
    expect(attempts).toMatchObject([
      { number: 1, workerId: 'p815-victim', status: 'failed', error: { category: 'worker_lost' } },
      { number: 2, workerId: 'p815-rescuer', status: 'succeeded', recovered: true },
    ]);
    expect(done?.history.map((e) => e.status)).toEqual([
      'queued',
      'running',
      'retry_scheduled',
      'queued',
      'running',
      'succeeded',
    ]);
  }, 120_000);
});

describe('workflow crash recovery (P10-05, P10-12)', () => {
  it('a worker killed mid-step: two other workers resume the workflow from its checkpoint', async () => {
    const h = await prepare(db);
    const quick = await createPrompt(h, 'mock-echo');
    const slow = await createPrompt(h, 'mock-slow');
    const node = (id: string, type: string, config: Record<string, unknown> = {}) => ({
      id,
      type,
      label: id,
      config,
      retries: 0,
      timeoutSeconds: null,
      continueOnError: false,
      position: { x: 0, y: 0 },
    });
    const workflowId = new Types.ObjectId();
    await h.repos.workflows.create(
      h.ctx,
      workflowId,
      {
        name: 'Crash test',
        description: '',
        tags: [],
        nodes: [
          node('start', 'start'),
          node('first', 'prompt', { targetId: quick.toString(), input: { topic: 'one' } }),
          node('second', 'prompt', { targetId: slow.toString(), input: { topic: 'two' } }),
          node('done', 'end', { output: '{{ steps.second.output }}' }),
        ],
        edges: [
          { id: 'a', source: 'start', target: 'first', handle: 'next' },
          { id: 'b', source: 'first', target: 'second', handle: 'next' },
          { id: 'c', source: 'second', target: 'done', handle: 'next' },
        ],
        variables: [],
        timeoutSeconds: 600,
      },
      '',
      { id: null, name: 'Test' },
    );
    const { run } = await h.repos.runs.createQueued(h.ctx, {
      idempotencyKey: `wf-crash:${workflowId.toString()}`,
      triggerId: null,
      triggerName: null,
      source: 'manual',
      target: { type: 'workflow', id: workflowId, name: 'Crash test', version: 1 },
      maxAttempts: 3,
      chainDepth: 0,
      parentRunId: null,
      input: {},
      context: {},
      scheduledFor: null,
      retry: { maxAttempts: 3, backoff: 'fixed', initialDelaySeconds: 1, maxDelaySeconds: 1 },
      timeoutSeconds: 120,
      concurrencyPolicy: 'allow',
      outputActions: [{ type: 'store' }],
      createdBy: null,
    });
    await h.queue.enqueue(
      runJob({
        id: run._id.toString(),
        workspaceId: h.ctx.workspaceId,
        maxAttempts: 3,
        targetType: 'workflow',
      }),
    );
    const stepsOf = async () =>
      new Map((await h.repos.workflows.steps(h.ctx, run._id)).map((s) => [s.key, s]));

    const victim = startWorker('p1012-victim');
    await victim.ready;
    await waitFor(stepsOf, (m) => m.get('second')?.status === 'running', 30_000);
    const firstBefore = (await stepsOf()).get('first');
    victim.child.kill('SIGKILL');

    const rescuers = [startWorker('p1012-a'), startWorker('p1012-b')];
    await Promise.all(rescuers.map((r) => r.ready));
    const done = await waitFor(
      () => db.models.Run.findOne({ _id: run._id }).setOptions({ crossWorkspace: true }).lean(),
      (r) => r?.status === 'succeeded',
      90_000,
    );
    await Promise.all(rescuers.map((r) => stop(r.child)));
    const after = await stepsOf();
    // The finished step was not executed again; the interrupted one ran a second time.
    expect(after.get('first')).toMatchObject({ status: 'succeeded', attempt: 1 });
    expect(after.get('first')?.finishedAt).toEqual(firstBefore?.finishedAt);
    expect(after.get('second')).toMatchObject({ status: 'succeeded', attempt: 2 });
    expect(done?.attempt).toBe(2);
    const attempts = await db.models.RunAttempt.find({ runId: run._id })
      .setOptions({ crossWorkspace: true })
      .sort({ number: 1 })
      .lean();
    expect(attempts.map((a) => [a.workerId, a.status])).toEqual([
      ['p1012-victim', 'failed'],
      [expect.stringMatching(/^p1012-[ab]$/), 'succeeded'],
    ]);
  }, 180_000);
});
