import { createTestDatabase, type TestDatabase } from '@triggerx/db/testing';
import { Types } from 'mongoose';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { Engine } from './engine';
import {
  type Harness,
  createPrompt,
  eventTrigger,
  getRun,
  maintenanceFor,
  prepare,
  claimRunJob,
  queueRun,
  startEngine,
  waitFor,
} from './test-fixtures';

let db: TestDatabase;
const engines: Engine[] = [];
const start = (
  h: Harness,
  config: Parameters<typeof startEngine>[1],
  extra?: Parameters<typeof startEngine>[2],
) => {
  const engine = startEngine(h, config, extra);
  engines.push(engine);
  return engine;
};
const terminal = (status: string) => ['succeeded', 'failed', 'timed_out', 'cancelled'].includes(status);

beforeAll(async () => {
  db = await createTestDatabase(inject('mongoUri'), 'worker_engine');
});

afterAll(async () => {
  await Promise.all(engines.map((e) => e.stop(1_000)));
  await db.dropAndClose();
});

const stopAll = async () => {
  await Promise.all(engines.splice(0).map((e) => e.stop(2_000)));
};

describe('executing runs (P8-02, P8-03)', () => {
  it('runs a prompt and records output, usage, cost, attempt, logs and timeline', async () => {
    const h = await prepare(db);
    const run = await queueRun(h, { promptId: await createPrompt(h) });
    start(h, { workerId: 'w1' });
    const done = await waitFor(
      () => getRun(h, run._id),
      (r) => terminal(r.status),
    );
    await stopAll();
    expect(done).toMatchObject({
      status: 'succeeded',
      attempt: 1,
      error: null,
      output: { format: 'text', text: 'Mock response: Summarise the news' },
      renderedPrompt: { system: 'Be brief.', user: 'Summarise the news' },
      model: 'mock-echo',
      provider: { type: 'mock' },
      leaseToken: null,
    });
    expect(done.inputTokens).toBeGreaterThan(0);
    expect(done.costMicroUsd).toBeGreaterThan(0);
    expect(done.durationMs).toBeGreaterThanOrEqual(0);
    expect(done.history.map((e) => e.status)).toEqual(['queued', 'running', 'succeeded']);
    const attempts = await h.repos.execution.attempts(h.ctx, run._id);
    expect(attempts).toMatchObject([{ number: 1, status: 'succeeded', workerId: 'w1', recovered: false }]);
    const logs = await h.repos.execution.logs(h.ctx, run._id);
    expect(logs.map((l) => l.message)).toContain('Run succeeded');
    expect((await h.queue.get(run._id.toString()))?.status).toBe('succeeded');
  });

  it('validates JSON output against the prompt schema', async () => {
    const h = await prepare(db);
    const run = await queueRun(h, { promptId: await createPrompt(h, 'mock-json', 'json') });
    start(h, { workerId: 'w1' });
    const done = await waitFor(
      () => getRun(h, run._id),
      (r) => terminal(r.status),
    );
    await stopAll();
    expect(done.output).toMatchObject({ format: 'json' });
    expect(typeof done.output?.json).toBe('object');
  });
});

describe('retries and failures (P8-04)', () => {
  it('retries retryable errors with backoff, then dead-letters', async () => {
    const h = await prepare(db);
    const run = await queueRun(h, {
      promptId: await createPrompt(h, 'mock-error-provider_unavailable'),
      maxAttempts: 2,
    });
    start(h, { workerId: 'w1' });
    const done = await waitFor(
      () => getRun(h, run._id),
      (r) => terminal(r.status),
    );
    await stopAll();
    expect(done).toMatchObject({
      status: 'failed',
      deadLettered: true,
      attempt: 2,
      error: { category: 'provider_unavailable' },
    });
    expect(done.history.map((e) => e.status)).toEqual([
      'queued',
      'running',
      'retry_scheduled',
      'queued',
      'running',
      'failed',
    ]);
    const attempts = await h.repos.execution.attempts(h.ctx, run._id);
    expect(attempts.map((a) => a.status)).toEqual(['retry_scheduled', 'failed']);
    // The second attempt waited for the backoff (1 s ± 20 %).
    expect(attempts[1]!.startedAt.getTime() - attempts[0]!.finishedAt!.getTime()).toBeGreaterThanOrEqual(700);
    expect((await h.queue.get(run._id.toString()))?.status).toBe('dead_lettered');
  });

  it('fails non-retryable errors at once', async () => {
    const h = await prepare(db);
    const run = await queueRun(h, { promptId: await createPrompt(h, 'mock-error-auth'), maxAttempts: 3 });
    start(h, { workerId: 'w1' });
    const done = await waitFor(
      () => getRun(h, run._id),
      (r) => terminal(r.status),
    );
    await stopAll();
    expect(done).toMatchObject({
      status: 'failed',
      deadLettered: false,
      attempt: 1,
      error: { category: 'auth' },
    });
    expect((await h.queue.get(run._id.toString()))?.status).toBe('failed');
  });
});

describe('timeouts and cancellation (P8-05)', () => {
  it('times out a run that takes too long', async () => {
    const h = await prepare(db);
    const run = await queueRun(h, { promptId: await createPrompt(h, 'mock-slow'), timeoutSeconds: 1 });
    start(h, { workerId: 'w1' });
    const done = await waitFor(
      () => getRun(h, run._id),
      (r) => terminal(r.status),
    );
    await stopAll();
    expect(done).toMatchObject({ status: 'timed_out', error: { category: 'timeout' } });
    expect(done.durationMs).toBeLessThan(1_900);
  });

  it('cancels a running run within 5 s, and a queued run at once', async () => {
    const h = await prepare(db);
    const slow = await queueRun(h, { promptId: await createPrompt(h, 'mock-slow') });
    start(h, { workerId: 'w1', concurrency: 1, leaseMs: 1_500 });
    await waitFor(
      () => getRun(h, slow._id),
      (r) => r.status === 'running',
    );
    const queued = await queueRun(h, { promptId: await createPrompt(h) });

    const requestedAt = Date.now();
    expect(await h.repos.execution.cancel(h.ctx, await getRun(h, slow._id), new Date())).toBe('requested');
    expect(await h.queue.cancel(slow._id.toString())).toBe('requested');
    expect(await h.repos.execution.cancel(h.ctx, await getRun(h, queued._id), new Date())).toBe('cancelled');
    expect(await h.queue.cancel(queued._id.toString())).toBe('cancelled');

    const cancelled = await waitFor(
      () => getRun(h, slow._id),
      (r) => terminal(r.status),
    );
    expect(Date.now() - requestedAt).toBeLessThan(5_000);
    await stopAll();
    expect(cancelled.status).toBe('cancelled');
    expect((await getRun(h, queued._id)).status).toBe('cancelled');
  });
});

describe('concurrency controls (P8-06)', () => {
  it("skips a trigger's run while its previous run is still going (skip_if_running)", async () => {
    const h = await prepare(db);
    const promptId = await createPrompt(h, 'mock-slow');
    const triggerId = new Types.ObjectId();
    const first = await queueRun(h, { promptId, triggerId, concurrencyPolicy: 'skip_if_running' });
    start(h, { workerId: 'w1', concurrency: 2 });
    await waitFor(
      () => getRun(h, first._id),
      (r) => r.status === 'running',
    );
    const second = await queueRun(h, { promptId, triggerId, concurrencyPolicy: 'skip_if_running' });
    const skipped = await waitFor(
      () => getRun(h, second._id),
      (r) => terminal(r.status),
    );
    expect(skipped.status).toBe('cancelled');
    expect(skipped.history.at(-1)?.note).toMatch(/Skipped/);
    expect(
      (
        await waitFor(
          () => getRun(h, first._id),
          (r) => terminal(r.status),
        )
      ).status,
    ).toBe('succeeded');
    await stopAll();
  });

  it('runs one at a time per trigger with the queue policy, and per connection limit', async () => {
    const h = await prepare(db, { maxConcurrent: 1, requestsPerMinute: null });
    const promptId = await createPrompt(h, 'mock-slow');
    const runs = await Promise.all([1, 2, 3].map(() => queueRun(h, { promptId })));
    start(h, { workerId: 'w1', concurrency: 3 });
    start(h, { workerId: 'w2', concurrency: 3 });
    const done = await Promise.all(
      runs.map((r) =>
        waitFor(
          () => getRun(h, r._id),
          (x) => terminal(x.status),
          30_000,
        ),
      ),
    );
    await stopAll();
    expect(done.map((r) => r.status)).toEqual(['succeeded', 'succeeded', 'succeeded']);
    // With one slot on the connection, provider calls never overlapped.
    const spans = done
      .map(
        (r) =>
          [r.history.findLast((e) => e.status === 'running')!.at.getTime(), r.finishedAt!.getTime()] as const,
      )
      .sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < spans.length; i += 1)
      expect(spans[i]![0]).toBeGreaterThanOrEqual(spans[i - 1]![1] - 50);
    // Waiting for the limit does not use up attempts.
    expect(done.map((r) => r.attempt)).toEqual([1, 1, 1]);
  }, 40_000);

  it('enforces requests per minute', async () => {
    const h = await prepare(db, { maxConcurrent: null, requestsPerMinute: 2 });
    const promptId = await createPrompt(h);
    const runs = await Promise.all([1, 2, 3].map(() => queueRun(h, { promptId })));
    start(h, { workerId: 'w1', concurrency: 3 });
    await waitFor(
      async () => Promise.all(runs.map((r) => getRun(h, r._id))),
      (all) => all.filter((r) => r.status === 'succeeded').length === 2,
    );
    await new Promise((resolve) => setTimeout(resolve, 500));
    const all = await Promise.all(runs.map((r) => getRun(h, r._id)));
    await stopAll();
    const waiting = all.find((r) => r.status !== 'succeeded');
    expect(waiting?.status).toBe('retry_scheduled');
    expect(waiting?.history.at(-1)?.note).toMatch(/2 requests per minute/);
  });
});

describe('leases and recovery (P8-07)', () => {
  it('recovers a job whose worker stopped renewing its lease, recording the re-execution', async () => {
    const h = await prepare(db);
    const run = await queueRun(h, { promptId: await createPrompt(h) });
    // A worker claims the job and starts the run, then dies (no heartbeats).
    const job = await claimRunJob(h, run._id, 'dead', 500);
    await h.repos.execution.startAttempt(h.ctx, run, { token: job.leaseToken, workerId: 'dead' }, new Date());
    await new Promise((resolve) => setTimeout(resolve, 600));
    const maintenance = maintenanceFor(h);
    expect(await maintenance.recover()).toBe(1);
    expect((await getRun(h, run._id)).status).toBe('retry_scheduled');
    start(h, { workerId: 'w1' });
    const done = await waitFor(
      () => getRun(h, run._id),
      (r) => terminal(r.status),
    );
    await stopAll();
    expect(done.status).toBe('succeeded');
    const attempts = await h.repos.execution.attempts(h.ctx, run._id);
    expect(attempts).toMatchObject([
      { number: 1, workerId: 'dead', status: 'failed', error: { category: 'worker_lost' } },
      { number: 2, workerId: 'w1', status: 'succeeded', recovered: true },
    ]);
    // The dead worker's late result is rejected.
    expect(await h.queue.complete(run._id.toString(), job.leaseToken)).toBe(false);
    expect(
      await h.repos.execution.finish(h.ctx, done, job.leaseToken, { status: 'failed' }, new Date()),
    ).toBe(false);
  });

  it('fails a lost run with worker_lost when no attempts are left', async () => {
    const h = await prepare(db);
    const run = await queueRun(h, { promptId: await createPrompt(h), maxAttempts: 1 });
    const job = await claimRunJob(h, run._id, 'dead', 300);
    await h.repos.execution.startAttempt(h.ctx, run, { token: job.leaseToken, workerId: 'dead' }, new Date());
    await new Promise((resolve) => setTimeout(resolve, 400));
    await maintenanceFor(h).recover();
    expect(await getRun(h, run._id)).toMatchObject({
      status: 'failed',
      error: { category: 'worker_lost' },
      deadLettered: true,
    });
  });

  it('the reconciler gives a queued run without a job its job', async () => {
    const h = await prepare(db);
    // Simulates a crash between creating the run and enqueueing its job.
    const run = await queueRun(h, { promptId: await createPrompt(h), enqueue: false });
    await db.models.Run.collection.updateOne(
      { _id: run._id },
      { $set: { updatedAt: new Date(Date.now() - 60_000) } },
    );
    expect(await maintenanceFor(h).reconcile()).toMatchObject({ enqueued: 1 });
    start(h, { workerId: 'w1' });
    expect(
      (
        await waitFor(
          () => getRun(h, run._id),
          (r) => terminal(r.status),
        )
      ).status,
    ).toBe('succeeded');
    await stopAll();
  });
});

describe('graceful shutdown (P8-08)', () => {
  it('finishes in-flight runs within the grace period and stops claiming', async () => {
    const h = await prepare(db);
    const run = await queueRun(h, { promptId: await createPrompt(h, 'mock-slow') });
    const engine = startEngine(h, { workerId: 'w1' });
    await waitFor(
      () => getRun(h, run._id),
      (r) => r.status === 'running',
    );
    // Stop first: a job enqueued while stopping must not be claimed.
    const laterPrompt = await createPrompt(h);
    const stopping = engine.stop(10_000);
    const later = await queueRun(h, { promptId: laterPrompt });
    await stopping;
    expect((await getRun(h, run._id)).status).toBe('succeeded');
    expect(engine.status()).toMatchObject({ active: 0, claiming: false });
    expect((await getRun(h, later._id)).status).toBe('queued');
  });

  it('hands unfinished runs back when the grace period ends', async () => {
    const h = await prepare(db);
    const run = await queueRun(h, { promptId: await createPrompt(h, 'mock-slow') });
    const engine = startEngine(h, { workerId: 'w1' });
    await waitFor(
      () => getRun(h, run._id),
      (r) => r.status === 'running',
    );
    await engine.stop(200);
    const handedBack = await getRun(h, run._id);
    expect(handedBack.status).toBe('retry_scheduled');
    expect(handedBack.attempt).toBe(0);
    expect((await h.queue.get(run._id.toString()))?.status).toBe('queued');
  });
});

describe('post-run actions (P8-10)', () => {
  it('delivers outbound webhooks with a stable Idempotency-Key, retrying failures', async () => {
    const h = await prepare(db);
    const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, headers: init.headers as Record<string, string>, body: String(init.body) });
      return new Response('', { status: calls.length === 1 ? 503 : 200 });
    }) as unknown as typeof fetch;
    const run = await queueRun(h, {
      promptId: await createPrompt(h),
      outputActions: [
        { type: 'store' },
        {
          type: 'webhook',
          url: 'https://hooks.example.com/in',
          headers: { 'X-Team': 'ops' },
          bodyTemplate: null,
        },
      ],
    });
    start(h, { workerId: 'w1' }, { fetch: fakeFetch, resolveHost: async () => ['93.184.216.34'] });
    const [delivery] = await waitFor(
      () => h.repos.execution.deliveries(h.ctx, run._id),
      (d) => d[0]?.status === 'succeeded',
      30_000,
    );
    await stopAll();
    expect(calls).toHaveLength(2);
    expect(new Set(calls.map((c) => c.headers['idempotency-key']))).toEqual(
      new Set([`${run._id.toString()}:1`]),
    );
    expect(calls[0]!.headers['X-Team']).toBe('ops');
    expect(JSON.parse(calls[1]!.body)).toMatchObject({ runId: run._id.toString(), status: 'succeeded' });
    expect(delivery!.attempts.map((a) => a.httpStatus)).toEqual([503, 200]);
  }, 40_000);

  it('refuses private delivery targets (SSRF guard)', async () => {
    const h = await prepare(db);
    const run = await queueRun(h, {
      promptId: await createPrompt(h),
      outputActions: [{ type: 'webhook', url: 'http://127.0.0.1:9/hook', headers: {}, bodyTemplate: null }],
    });
    start(h, { workerId: 'w1' });
    const [delivery] = await waitFor(
      () => h.repos.execution.deliveries(h.ctx, run._id),
      (d) => d[0]?.status === 'failed',
    );
    await stopAll();
    expect(delivery!.attempts[0]!.error).toMatch(/private|loopback|not allowed/i);
  });

  it('starts event triggers once per parent run, and stops at the maximum chain depth', async () => {
    const h = await prepare(db);
    const promptId = await createPrompt(h);
    const source = new Types.ObjectId();
    const listenerId = new Types.ObjectId();
    await h.repos.triggers.create(h.ctx, listenerId, eventTrigger(source, promptId) as never, null);
    const parent = await queueRun(h, { promptId, triggerId: source });
    const deep = await queueRun(h, { promptId, triggerId: source, chainDepth: 5 });
    start(h, { workerId: 'w1' });
    await waitFor(
      () => getRun(h, parent._id),
      (r) => r.postProcessedAt !== null,
    );
    await waitFor(
      () => getRun(h, deep._id),
      (r) => r.postProcessedAt !== null,
    );
    const children = await db.models.Run.find({
      workspaceId: new Types.ObjectId(h.ctx.workspaceId),
      parentRunId: parent._id,
    }).lean();
    expect(children).toHaveLength(1);
    expect(children[0]).toMatchObject({ source: 'event', chainDepth: 1, triggerId: listenerId });
    expect(children[0]!.input).toEqual({ topic: 'follow-up of Mock response: Summarise the news' });
    expect(
      await db.models.Run.countDocuments({ parentRunId: deep._id }).setOptions({ crossWorkspace: true }),
    ).toBe(0);
    const deepLogs = await h.repos.execution.logs(h.ctx, deep._id);
    expect(deepLogs.map((l) => l.message).join('\n')).toMatch(/chain is already 6 runs deep \(limit 5\)/);
    await waitFor(
      () => getRun(h, children[0]!._id),
      (r) => terminal(r.status),
    );
    await stopAll();
  });
});

describe('retention (P8-13)', () => {
  it('removes payloads of old runs and keeps the summary', async () => {
    const h = await prepare(db);
    const run = await queueRun(h, { promptId: await createPrompt(h) });
    start(h, { workerId: 'w1' });
    await waitFor(
      () => getRun(h, run._id),
      (r) => terminal(r.status),
    );
    await stopAll();
    await db.models.Run.collection.updateOne(
      { _id: run._id },
      { $set: { finishedAt: new Date(Date.now() - 40 * 86_400_000) } },
    );
    expect(await maintenanceFor(h).purge()).toBe(1);
    expect(await getRun(h, run._id)).toMatchObject({
      status: 'succeeded',
      input: {},
      output: null,
      renderedPrompt: null,
      payloadsPurgedAt: expect.any(Date),
    });
  });
});

describe('maintenance queries use indexes (P8-01, P8-13)', () => {
  it('scans stale, unprocessed and purgeable runs without a COLLSCAN', async () => {
    await prepare(db);
    const trusted = <T>(value: T) => db.mongoose.trusted(value) as T;
    const before = new Date();
    const plans = await Promise.all([
      db.models.Run.find({
        status: trusted({ $in: ['queued', 'retry_scheduled'] }),
        updatedAt: trusted({ $lte: before }),
      })
        .setOptions({ crossWorkspace: true })
        .sort({ updatedAt: 1 })
        .limit(200)
        .explain('queryPlanner'),
      db.models.Run.find({
        postProcessedAt: trusted({ $type: 'null' }),
        finishedAt: trusted({ $lte: before }),
      })
        .setOptions({ crossWorkspace: true })
        .limit(200)
        .explain('queryPlanner'),
      db.models.Run.find({
        payloadsPurgedAt: trusted({ $type: 'null' }),
        finishedAt: trusted({ $lte: before }),
      })
        .setOptions({ crossWorkspace: true })
        .limit(500)
        .explain('queryPlanner'),
    ]);
    for (const plan of plans) {
      const text = JSON.stringify(plan);
      expect(text).toContain('IXSCAN');
      expect(text).not.toContain('COLLSCAN');
    }
  });
});
