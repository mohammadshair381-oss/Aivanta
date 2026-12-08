// Execution repository (Phase 8): every write is a compare-and-set on the run's status and lease,
// attempts are numbered by the run, and stale writers are rejected.
import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { ensureIndexes } from '../indexes';
import type { RunDoc } from '../models';
import { type TestDatabase, createTestDatabase } from '../testing';
import { createRepositories } from './index';

let db: TestDatabase;
let repos: ReturnType<typeof createRepositories>;
let ctx: { workspaceId: string };
const T0 = new Date('2099-01-01T09:00:00Z');
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);

async function queued(maxAttempts = 3): Promise<RunDoc> {
  const { run } = await repos.runs.createQueued(ctx, {
    idempotencyKey: `test:${new Types.ObjectId().toString()}`,
    triggerId: null,
    triggerName: null,
    source: 'manual',
    target: { type: 'prompt', id: new Types.ObjectId(), name: 'Prompt', version: 1 },
    maxAttempts,
    chainDepth: 0,
    parentRunId: null,
    input: { topic: 'news' },
    context: {},
    scheduledFor: null,
    retry: { maxAttempts, backoff: 'fixed', initialDelaySeconds: 1, maxDelaySeconds: 1 },
    timeoutSeconds: 30,
    concurrencyPolicy: 'allow',
    outputActions: [{ type: 'store' }],
    createdBy: null,
  });
  return run;
}

const ex = () => repos.execution;
const fresh = async (run: RunDoc) => (await ex().get(ctx, run._id)) as RunDoc;
const start = async (run: RunDoc, token: string, seconds = 0) => {
  const result = await ex().startAttempt(
    ctx,
    await fresh(run),
    { token, workerId: `w-${token}` },
    at(seconds),
  );
  return { ...result, run: await fresh(run) };
};

beforeAll(async () => {
  db = await createTestDatabase(inject('mongoUri'), 'execution');
  await ensureIndexes(db);
  repos = createRepositories(db);
});

afterAll(async () => {
  await db.dropAndClose();
});

beforeEach(async () => {
  await Promise.all(Object.values(db.connection.collections).map((c) => c.deleteMany({})));
  const w = await db.models.Workspace.create({ name: 'A', slug: 'a' });
  ctx = { workspaceId: w._id.toString() };
});

describe('attempts and transitions (P8-02, P8-07)', () => {
  it('starts, finishes and records the attempt; a stale lease cannot finish', async () => {
    const run = await queued();
    const started = await start(run, 'a');
    expect(started).toMatchObject({ started: true, recovered: false, attempt: 1 });
    expect(started.run).toMatchObject({ status: 'running', leaseToken: 'a', attempt: 1 });
    expect(await ex().finish(ctx, started.run, 'stale', { status: 'succeeded' }, at(5))).toBe(false);
    expect(
      await ex().finish(
        ctx,
        started.run,
        'a',
        { status: 'succeeded', output: { format: 'text', text: 'ok' } },
        at(5),
      ),
    ).toBe(true);
    const done = await fresh(run);
    expect(done).toMatchObject({ status: 'succeeded', durationMs: 5_000, leaseToken: null });
    expect(done.history.map((h) => h.status)).toEqual(['queued', 'running', 'succeeded']);
    expect(await ex().attempts(ctx, run._id)).toMatchObject([
      { number: 1, status: 'succeeded', durationMs: 5_000, workerId: 'w-a' },
    ]);
    // A finished run cannot be started again.
    expect((await start(run, 'b')).started).toBe(false);
  });

  it('schedules a retry, then starts the next attempt from retry_scheduled', async () => {
    const run = await queued();
    const first = await start(run, 'a');
    const error = { category: 'rate_limited', message: 'HTTP 429' };
    expect(await ex().scheduleRetry(ctx, first.run, 'a', at(30), error, at(1))).toBe(true);
    expect(await fresh(run)).toMatchObject({ status: 'retry_scheduled', nextAttemptAt: at(30), error });
    const second = await start(run, 'b', 30);
    expect(second).toMatchObject({ started: true, attempt: 2, recovered: false });
    expect((await ex().attempts(ctx, run._id)).map((a) => a.status)).toEqual(['retry_scheduled', 'running']);
  });

  it('recovers a lost worker: the old attempt closes as lost and the next is marked recovered', async () => {
    const run = await queued();
    const first = await start(run, 'a');
    expect(await ex().markLost(ctx, first.run, 'retry', at(40))).toBe(true);
    expect(await fresh(run)).toMatchObject({ status: 'retry_scheduled', error: { category: 'worker_lost' } });
    const second = await start(run, 'b', 41);
    expect(second).toMatchObject({ started: true, recovered: true, attempt: 2 });
    expect(await ex().attempts(ctx, run._id)).toMatchObject([
      { number: 1, status: 'failed', error: { category: 'worker_lost' } },
      { number: 2, status: 'running', recovered: true },
    ]);
  });

  it('a worker that stopped after saving a retry but before closing its attempt: the next start is a recovery', async () => {
    // Regression (flaky P8-14 crash test): the lost attempt was closed as lost by the next start,
    // which was not marked as a recovery because the run itself showed an ordinary retry.
    const run = await queued();
    const first = await start(run, 'a');
    await db.models.Run.updateOne(
      { workspaceId: first.run.workspaceId, _id: run._id },
      {
        $set: {
          status: 'retry_scheduled',
          leaseToken: null,
          error: { category: 'provider_unavailable', message: 'busy' },
        },
      },
    );
    const second = await start(run, 'b', 41);
    expect(second).toMatchObject({ started: true, recovered: true, attempt: 2 });
    expect(await ex().attempts(ctx, run._id)).toMatchObject([
      { number: 1, status: 'failed', error: { category: 'worker_lost' } },
      { number: 2, status: 'running', recovered: true },
    ]);
  });

  it('an attempt closed as lost while its worker saved a retry: the next start is a recovery', async () => {
    const run = await queued();
    const first = await start(run, 'a');
    // Recovery closes the attempt as lost; meanwhile the slow worker saves a retry (its lease token
    // still matches), so recovery's own run update finds the run moved on.
    await ex().closeAttempt(
      ctx,
      run._id,
      1,
      'a',
      'failed',
      { category: 'worker_lost', message: 'lost' },
      at(30),
    );
    const error = { category: 'provider_unavailable', message: 'busy' };
    expect(await ex().scheduleRetry(ctx, first.run, 'a', at(31), error, at(30))).toBe(true);
    const second = await start(run, 'b', 41);
    expect(second).toMatchObject({ started: true, recovered: true, attempt: 2 });
  });

  it('starting a run still marked running (not yet swept) closes the open attempt', async () => {
    const run = await queued();
    await start(run, 'a');
    const again = await start(run, 'b', 60);
    expect(again).toMatchObject({ started: true, recovered: true, attempt: 2 });
    expect((await ex().attempts(ctx, run._id))[0]).toMatchObject({
      status: 'failed',
      error: { category: 'worker_lost' },
    });
  });

  it('fails a lost run with no attempts left and dead-letters it', async () => {
    const run = await queued(1);
    const first = await start(run, 'a');
    expect(await ex().markLost(ctx, first.run, 'failed', at(40))).toBe(true);
    expect(await fresh(run)).toMatchObject({ status: 'failed', deadLettered: true });
    expect(await ex().markLost(ctx, await fresh(run), 'failed', at(41))).toBe(false);
  });

  it('defers an attempt without counting it', async () => {
    const run = await queued();
    const first = await start(run, 'a');
    expect(await ex().deferAttempt(ctx, first.run, 'a', at(10), 'Limit full', at(1))).toBe(true);
    expect(await fresh(run)).toMatchObject({ status: 'retry_scheduled', attempt: 0, nextAttemptAt: at(10) });
    expect(await ex().attempts(ctx, run._id)).toEqual([]);
    expect((await start(run, 'b', 10)).attempt).toBe(1);
  });

  it('fails a run whose job ended before it started, once, and never a started or finished run', async () => {
    const run = await queued();
    expect(await ex().failUnstarted(ctx, run, 'dead_lettered', at(30))).toBe(true);
    expect(await fresh(run)).toMatchObject({
      status: 'failed',
      deadLettered: true,
      finishedAt: at(30),
      error: { category: 'worker_lost' },
      statusVersion: 1,
    });
    // A second caller (another worker's reconciler) with the run as it read it changes nothing.
    expect(await ex().failUnstarted(ctx, run, 'dead_lettered', at(31))).toBe(false);
    expect((await fresh(run)).history.map((e) => e.status)).toEqual(['queued', 'failed']);

    // A waiting run (after a retry) whose job failed for good: failed, not dead-lettered.
    const waiting = await queued();
    const first = await start(waiting, 'a');
    await ex().scheduleRetry(ctx, first.run, 'a', at(20), { category: 'network', message: 'reset' }, at(10));
    expect(await ex().failUnstarted(ctx, await fresh(waiting), 'failed', at(40))).toBe(true);
    expect(await fresh(waiting)).toMatchObject({ status: 'failed', deadLettered: false, attempt: 1 });

    // A run that started (or finished) meanwhile is left alone.
    const started = await queued();
    const stale = await fresh(started);
    await start(started, 'b');
    expect(await ex().failUnstarted(ctx, stale, 'dead_lettered', at(50))).toBe(false);
    expect(await ex().failUnstarted(ctx, await fresh(started), 'dead_lettered', at(50))).toBe(false);
    expect((await fresh(started)).status).toBe('running');
  });

  it('cancels queued runs at once and asks running runs to stop', async () => {
    const waiting = await queued();
    expect(await ex().cancel(ctx, waiting, at(1))).toBe('cancelled');
    expect((await fresh(waiting)).history.at(-1)).toMatchObject({
      status: 'cancelled',
      note: 'Cancelled by a user',
    });
    expect(await ex().cancel(ctx, await fresh(waiting), at(2))).toBeNull();
    const running = (await start(await queued(), 'a')).run;
    expect(await ex().cancel(ctx, running, at(3))).toBe('requested');
    expect((await fresh(running)).cancelRequestedAt).toEqual(at(3));
  });
});

describe('logs, deliveries and post-processing (P8-10, P8-12)', () => {
  it('stores logs in order with an expiry, and deliveries once per action', async () => {
    const run = await queued();
    await ex().log(ctx, run._id, 1, [], at(0), 30);
    await ex().log(
      ctx,
      run._id,
      1,
      [
        { level: 'info', message: 'one' },
        { level: 'warn', message: 'two', data: { n: 2 } },
      ],
      at(0),
      30,
    );
    const logs = await ex().logs(ctx, run._id);
    expect(logs.map((l) => l.message)).toEqual(['one', 'two']);
    expect(logs[0]?.expiresAt).toEqual(new Date(at(0).getTime() + 30 * 86_400_000));

    const input = {
      runId: run._id,
      actionIndex: 0,
      url: 'https://hooks.example.com/x',
      idempotencyKey: `${run._id.toString()}:0`,
    };
    const delivery = await ex().ensureDelivery(ctx, input, 30, at(0));
    expect(
      (await ex().ensureDelivery(ctx, { ...input, url: 'https://changed.example.com' }, 30, at(1)))._id,
    ).toEqual(delivery._id);
    await ex().recordDeliveryAttempt(
      ctx,
      delivery._id,
      { at: at(2), httpStatus: 200, error: null, durationMs: 12 },
      'succeeded',
    );
    expect(await ex().getDelivery(ctx, delivery._id)).toMatchObject({
      status: 'succeeded',
      url: input.url,
      attempts: [{ httpStatus: 200 }],
    });
    expect(await ex().deliveries(ctx, run._id)).toHaveLength(1);

    const started = await start(run, 'a');
    await ex().finish(ctx, started.run, 'a', { status: 'succeeded' }, at(5));
    expect((await ex().pendingPostProcessing(at(10), 10)).map((r) => r._id)).toEqual([run._id]);
    await ex().markPostProcessed(ctx, run._id, at(11));
    expect(await ex().pendingPostProcessing(at(20), 10)).toEqual([]);
  });
});

describe('run lists read summaries only (P12-10)', () => {
  it('returns the summary fields without inputs, context or history', async () => {
    await queued();
    const { items, total } = await repos.runs.list(ctx, { page: 1, pageSize: 10 });
    expect(total).toBe(1);
    const run = items[0] as unknown as Record<string, unknown>;
    expect(run).toMatchObject({ status: 'queued', target: { name: 'Prompt' }, attempt: 0, maxAttempts: 3 });
    for (const heavy of ['input', 'context', 'history', 'outputActions', 'renderedPrompt', 'output']) {
      expect(run[heavy], heavy).toBeUndefined();
    }
  });
});

describe('secret redaction in run logs and errors (P11-09)', () => {
  it('masks secrets in log messages, log data and stored run errors', async () => {
    const run = await queued();
    await ex().log(
      ctx,
      run._id,
      1,
      [
        { level: 'info', message: 'calling with Authorization: Bearer abcdefghijklmnopqrstuv' },
        {
          level: 'info',
          message: 'db',
          data: { uri: 'mongodb+srv://admin:pw@c.example.net', apiKey: 'sk-zzz' },
        },
      ],
      at(0),
      30,
    );
    const logs = await ex().logs(ctx, run._id);
    expect(logs[0]?.message).toBe('calling with Authorization: Bearer ***');
    expect(logs[1]?.data).toEqual({ uri: 'mongodb+srv://***:***@c.example.net', apiKey: '***' });

    const started = await start(run, 'a');
    await ex().scheduleRetry(
      ctx,
      started.run,
      'a',
      at(10),
      { category: 'auth', message: 'Invalid key sk-proj-ABCDEFGHIJKLMNOPQRSTUV' },
      at(1),
    );
    expect((await fresh(run)).error?.message).toBe('Invalid key sk-***');
    const second = await start(run, 'b', 11);
    await ex().finish(
      ctx,
      second.run,
      'b',
      { status: 'failed', error: { category: 'network', message: 'connect mongodb://u:p@h:27017 failed' } },
      at(12),
    );
    expect((await fresh(run)).error?.message).toBe('connect mongodb://***:***@h:27017 failed');
    const attempts = await ex().attempts(ctx, run._id);
    expect(attempts.map((a) => a.error?.message)).toEqual([
      'Invalid key sk-***',
      'connect mongodb://***:***@h:27017 failed',
    ]);
  });
});

describe('reconciler scans and retention (P8-13)', () => {
  it('pages through every stale queued run, oldest first', async () => {
    const runs = [await queued(), await queued(), await queued()];
    const before = new Date(Date.now() + 60_000);
    const first = await ex().staleQueued(before, 2);
    const second = await ex().staleQueued(before, 2, first.at(-1));
    const mine = (list: RunDoc[]) =>
      list.filter((r) => r.workspaceId.toString() === ctx.workspaceId).map((r) => r._id.toString());
    expect([...mine(first), ...mine(second)]).toEqual(runs.map((r) => r._id.toString()));
  });

  it('finds stale queued and running runs, and purges old payloads in batches', async () => {
    const a = await queued();
    const b = (await start(await queued(), 'b')).run;
    const later = new Date(Date.now() + 60_000);
    expect((await ex().staleQueued(later, 10)).map((r) => r._id)).toEqual([a._id]);
    expect((await ex().staleRunning(later, 10)).map((r) => r._id)).toEqual([b._id]);

    await ex().finish(ctx, b, 'b', { status: 'succeeded', output: { format: 'text', text: 'x' } }, at(1));
    const c = (await start(await queued(), 'c')).run;
    await ex().finish(ctx, c, 'c', { status: 'failed' }, at(2));
    expect(await ex().purgePayloads(at(3), 1, at(100))).toBe(1);
    expect(await ex().purgePayloads(at(3), 10, at(100))).toBe(1);
    expect(await ex().purgePayloads(at(3), 10, at(100))).toBe(0);
    expect(await fresh(b)).toMatchObject({
      status: 'succeeded',
      input: {},
      output: null,
      payloadsPurgedAt: at(100),
    });
  });
});

describe('workers and limiter slots (P8-06, P8-07)', () => {
  it('registers worker heartbeats with an expiry and removes them', async () => {
    const base = {
      _id: 'w1',
      hostname: 'host',
      pid: 1,
      version: 'test',
      startedAt: at(0),
      lastHeartbeatAt: at(5),
      activeJobs: 3,
      rssMb: 90,
      status: 'running' as const,
    };
    await ex().heartbeatWorker(base, 15_000);
    expect(await ex().workers()).toMatchObject([{ _id: 'w1', activeJobs: 3, expiresAt: at(20) }]);
    await ex().removeWorker('w1');
    expect(await ex().workers()).toEqual([]);
  });

  it('hands out at most `limit` slots, frees expired ones and released ones', async () => {
    expect(await ex().acquireSlot('k', 2, 't1', 1_000, at(0))).toBe(true);
    expect(await ex().acquireSlot('k', 2, 't2', 1_000, at(0))).toBe(true);
    expect(await ex().acquireSlot('k', 2, 't3', 1_000, at(0))).toBe(false);
    await ex().releaseSlot('k', 't1');
    expect(await ex().acquireSlot('k', 2, 't3', 1_000, at(0))).toBe(true);
    // Both holders crashed: their slots expire.
    expect(await ex().acquireSlot('k', 2, 't4', 1_000, at(5))).toBe(true);
  });
});
