import { type RunDoc, type TriggerDoc, fireTrigger } from '@aivanta/db';
import { createTestDatabase, type TestDatabase } from '@aivanta/db/testing';
import { JOB_TYPES, runJob } from '@aivanta/queue';
import { Types } from 'mongoose';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import type { Engine } from './engine';
import {
  type Harness,
  createPrompt,
  eventTrigger,
  getRun,
  maintenanceFor,
  prepare,
  claimJob,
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

  it('a live worker whose lease renewals stall loses the run: the takeover finishes it once and the stale result is rejected', async () => {
    // Soak 2026-12-08: 3 attempts were marked worker_lost on workers that were never killed. This
    // is that path: worker A keeps executing while its renewals hang (a database write stall), the
    // lease expires, recovery hands the run to worker B. A's attempt is closed as worker_lost under
    // A's own ID (alive, not killed); everything A writes afterwards is refused.
    const h = await prepare(db);
    const run = await queueRun(h, { promptId: await createPrompt(h, 'mock-sleep-3') });
    let unstall: () => void = () => undefined;
    const stalled = new Promise<void>((resolve) => (unstall = resolve));
    const renewals = { attempted: 0, answered: [] as Array<boolean> };
    const stalledQueue = {
      ...h.queue,
      extendLease: async (...args: Parameters<typeof h.queue.extendLease>) => {
        renewals.attempted += 1;
        await stalled;
        const state = await h.queue.extendLease(...args);
        renewals.answered.push(state !== null);
        return state;
      },
    };
    start({ ...h, queue: stalledQueue }, { workerId: 'alive-a', concurrency: 1, leaseMs: 900 });
    await waitFor(
      () => getRun(h, run._id),
      (r) => r.status === 'running',
    );
    await new Promise((resolve) => setTimeout(resolve, 1_300));
    expect(renewals.attempted).toBeGreaterThan(0);
    expect(await maintenanceFor(h, 900).recover()).toBe(1);
    expect((await getRun(h, run._id)).status).toBe('retry_scheduled');

    start(h, { workerId: 'b', concurrency: 1 });
    const done = await waitFor(
      () => getRun(h, run._id),
      (r) => terminal(r.status),
      15_000,
    );
    expect(done).toMatchObject({ status: 'succeeded', attempt: 2, workerId: 'b' });
    // A's 3 s call has ended by now and its result was refused; then its renewals come back.
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    unstall();
    await waitFor(
      async () => renewals.answered.length,
      (n) => n > 0,
    );
    await stopAll();

    expect(renewals.answered.every((held) => !held)).toBe(true);
    const after = await getRun(h, run._id);
    expect(after).toMatchObject({ status: 'succeeded', attempt: 2, workerId: 'b' });
    expect(after.statusVersion).toBe(done.statusVersion);
    const attempts = await h.repos.execution.attempts(h.ctx, run._id);
    expect(attempts).toMatchObject([
      { number: 1, workerId: 'alive-a', status: 'failed', error: { category: 'worker_lost' } },
      { number: 2, workerId: 'b', status: 'succeeded', recovered: true },
    ]);
    expect(await h.queue.get(run._id.toString())).toMatchObject({ status: 'succeeded' });
  }, 30_000);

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

  it('emails the result for email output actions, once, and fails clearly without a mail server', async () => {
    const h = await prepare(db);
    const sent: Array<{ to: string[]; subject: string; text: string }> = [];
    const run = await queueRun(h, {
      promptId: await createPrompt(h),
      outputActions: [{ type: 'store' }, { type: 'email', to: ['owner@example.com'] }],
    });
    start(h, { workerId: 'w1' }, { mailer: { send: async (_ctx, message) => void sent.push(message) } });
    const [delivery] = await waitFor(
      () => h.repos.execution.deliveries(h.ctx, run._id),
      (d) => d[0]?.status === 'succeeded',
    );
    await stopAll();
    expect(delivery!.url).toBe('mailto:owner@example.com');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: ['owner@example.com'], subject: expect.stringMatching(/succeeded/) });
    expect(sent[0]!.text.length).toBeGreaterThan(0);

    // No mail server configured: the delivery fails at once (retrying would not fix it).
    const second = await queueRun(h, {
      promptId: await createPrompt(h),
      outputActions: [{ type: 'email', to: ['owner@example.com'] }],
    });
    start(h, { workerId: 'w2' });
    const [failed] = await waitFor(
      () => h.repos.execution.deliveries(h.ctx, second._id),
      (d) => d[0]?.status === 'failed',
    );
    await stopAll();
    expect(failed!.attempts).toHaveLength(1);
    expect(failed!.attempts[0]!.error).toMatch(/Email is not configured/);
  });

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

describe('runs whose job ended before they started (P8-07)', () => {
  /** The reconciler only acts on runs untouched for 10 s: look 20 s ahead. */
  const later = () => new Date(Date.now() + 20_000);
  const manualTrigger = (h: Harness, promptId: Types.ObjectId, maxAttempts: number) =>
    h.repos.triggers.create(
      h.ctx,
      new Types.ObjectId(),
      {
        ...eventTrigger(new Types.ObjectId(), promptId),
        name: `Unstarted ${new Types.ObjectId().toString()}`,
        type: 'manual',
        event: null,
        inputMapping: { topic: { source: 'static', value: 'the news' } },
        retry: { maxAttempts, backoff: 'fixed', initialDelaySeconds: 1, maxDelaySeconds: 1 },
      } as never,
      null,
    );
  async function fired(h: Harness, maxAttempts: number) {
    const trigger = await manualTrigger(h, await createPrompt(h), maxAttempts);
    const { run } = await fireTrigger(h.repos, h.ctx, {
      trigger,
      source: 'manual',
      idempotencyKey: `manual:${new Types.ObjectId().toString()}`,
      firedAt: new Date(),
    });
    await h.queue.enqueue(
      runJob({
        id: run._id.toString(),
        workspaceId: h.ctx.workspaceId,
        maxAttempts: run.maxAttempts,
        targetType: run.target.type,
      }),
    );
    return { trigger, run };
  }
  const triggerOf = async (h: Harness, trigger: TriggerDoc) =>
    (await h.repos.triggers.get(h.ctx, trigger._id.toString())) as TriggerDoc;

  it('a worker that dies after claiming the last attempt, before starting: the run fails, the trigger follows', async () => {
    const h = await prepare(db);
    const { trigger, run } = await fired(h, 1);
    // Claimed (the job's only attempt) and never started: the worker is killed here.
    await claimRunJob(h, run._id, 'dead', 300);
    await new Promise((resolve) => setTimeout(resolve, 400));
    const maintenance = maintenanceFor(h, undefined, later);
    await maintenance.recover();
    expect((await h.queue.get(run._id.toString()))?.status).toBe('dead_lettered');
    // Recovery only handles running runs: this one is still queued.
    expect((await getRun(h, run._id)).status).toBe('queued');

    await maintenance.reconcile();
    expect(await getRun(h, run._id)).toMatchObject({
      status: 'failed',
      deadLettered: true,
      error: { category: 'worker_lost' },
      attempt: 0,
    });
    expect((await getRun(h, run._id)).history.map((e) => e.status)).toEqual(['queued', 'failed']);
    expect(await triggerOf(h, trigger)).toMatchObject({ lastRunId: run._id, lastRunStatus: 'failed' });
  });

  it('a worker error before the start on the final attempt (after an earlier retry): the waiting run fails', async () => {
    const h = await prepare(db);
    const { trigger, run } = await fired(h, 2);
    // Attempt 1 runs and asks for a retry.
    const first = await claimRunJob(h, run._id, 'w1', 30_000);
    await h.repos.execution.startAttempt(h.ctx, run, { token: first.leaseToken, workerId: 'w1' }, new Date());
    const started = await getRun(h, run._id);
    const error = { category: 'provider_unavailable', message: 'busy' };
    await h.repos.execution.scheduleRetry(h.ctx, started, first.leaseToken, new Date(), error, new Date());
    await h.queue.fail(run._id.toString(), first.leaseToken, { error: 'busy', retryAt: new Date() });
    // Attempt 2 is claimed, then the worker fails before starting it (the engine's catch-all).
    const second = await claimRunJob(h, run._id, 'w2', 30_000);
    expect(
      await h.queue.fail(run._id.toString(), second.leaseToken, {
        error: 'database unavailable',
        retryAt: new Date(Date.now() + 30_000),
      }),
    ).toBe('dead_lettered');
    expect((await getRun(h, run._id)).status).toBe('retry_scheduled');

    await maintenanceFor(h, undefined, later).reconcile();
    expect(await getRun(h, run._id)).toMatchObject({ status: 'failed', deadLettered: true, attempt: 1 });
    expect((await triggerOf(h, trigger)).lastRunStatus).toBe('failed');
  });

  it('several workers reconciling at once fail the run exactly once', async () => {
    const h = await prepare(db);
    const { trigger, run } = await fired(h, 1);
    const job = await claimRunJob(h, run._id, 'dead', 30_000);
    await h.queue.fail(run._id.toString(), job.leaseToken, { error: 'boom', retryAt: new Date() });
    const results = await Promise.all(
      [1, 2, 3, 4].map(() => maintenanceFor(h, undefined, later).reconcile()),
    );
    const done = await getRun(h, run._id);
    expect(done.history.filter((e) => e.status === 'failed')).toHaveLength(1);
    expect(done.statusVersion).toBe(1);
    expect(results.reduce((sum, r) => sum + r.unstarted, 0)).toBeGreaterThanOrEqual(1);
    // Another pass changes nothing.
    await maintenanceFor(h, undefined, later).reconcile();
    expect((await getRun(h, run._id)).statusVersion).toBe(1);
    expect((await triggerOf(h, trigger)).lastRunStatus).toBe('failed');
  });

  it('leaves runs whose job can still run alone (attempts left, or held by a live worker)', async () => {
    const h = await prepare(db);
    const { run: waiting } = await fired(h, 2);
    // A failure before the start with an attempt left: the job is queued again.
    const job = await claimRunJob(h, waiting._id, 'w1', 30_000);
    expect(
      await h.queue.fail(waiting._id.toString(), job.leaseToken, { error: 'boom', retryAt: new Date() }),
    ).toBe('retry_scheduled');
    const { run: held } = await fired(h, 1);
    await claimRunJob(h, held._id, 'alive', 60_000);

    await maintenanceFor(h, undefined, later).reconcile();
    expect((await getRun(h, waiting._id)).status).toBe('queued');
    expect((await getRun(h, held._id)).status).toBe('queued');

    // After a restart the recoverable run still executes normally.
    start(h, { workerId: 'w-restarted' });
    const done = await waitFor(
      () => getRun(h, waiting._id),
      (r) => terminal(r.status),
    );
    await stopAll();
    expect(done.status).toBe('succeeded');
  });

  it('after a restart, a run failed this way stays failed and gets its post-run step', async () => {
    const h = await prepare(db);
    const { run } = await fired(h, 1);
    const job = await claimRunJob(h, run._id, 'dead', 30_000);
    await h.queue.fail(run._id.toString(), job.leaseToken, { error: 'boom', retryAt: new Date() });
    // The reconciler fails it and enqueues its post-run step; a restarted worker runs that step.
    await maintenanceFor(h, undefined, later).reconcile();
    start(h, { workerId: 'w-restarted' });
    const done = await waitFor(
      () => getRun(h, run._id),
      (r) => r.postProcessedAt !== null,
    );
    await stopAll();
    expect(done).toMatchObject({ status: 'failed', deadLettered: true });
    expect(done.history.map((e) => e.status)).toEqual(['queued', 'failed']);
  });
});

describe("a trigger's last run follows its runs (stale status regression)", () => {
  /** A manual trigger, fired the way "Run now" does, with its run's job enqueued. */
  async function fireManual(h: Harness, promptId: Types.ObjectId, maxAttempts = 3) {
    const trigger = await h.repos.triggers.create(
      h.ctx,
      new Types.ObjectId(),
      {
        ...eventTrigger(new Types.ObjectId(), promptId),
        name: 'Release notes',
        type: 'manual',
        event: null,
        inputMapping: { topic: { source: 'static', value: 'the news' } },
        retry: { maxAttempts, backoff: 'fixed', initialDelaySeconds: 1, maxDelaySeconds: 1 },
      } as never,
      null,
    );
    const { run } = await fireTrigger(h.repos, h.ctx, {
      trigger,
      source: 'manual',
      idempotencyKey: `manual:${new Types.ObjectId().toString()}`,
      firedAt: new Date(),
    });
    await h.queue.enqueue(
      runJob({
        id: run._id.toString(),
        workspaceId: h.ctx.workspaceId,
        maxAttempts: run.maxAttempts,
        targetType: run.target.type,
      }),
    );
    return { trigger, run };
  }
  const lastRunOf = async (h: Harness, trigger: TriggerDoc) =>
    (await h.repos.triggers.get(h.ctx, trigger._id.toString())) as TriggerDoc;

  it('shows running while the run executes, then succeeded', async () => {
    const h = await prepare(db);
    const { trigger, run } = await fireManual(h, await createPrompt(h, 'mock-slow'));
    expect(await lastRunOf(h, trigger)).toMatchObject({ lastRunId: run._id, lastRunStatus: 'queued' });
    start(h, { workerId: 'w1' });
    await waitFor(
      () => lastRunOf(h, trigger),
      (t) => t.lastRunStatus === 'running',
    );
    const done = await waitFor(
      () => getRun(h, run._id),
      (r) => terminal(r.status),
    );
    await stopAll();
    expect(done.status).toBe('succeeded');
    expect(await lastRunOf(h, trigger)).toMatchObject({ lastRunId: run._id, lastRunStatus: 'succeeded' });
  });

  it('shows failed after the last retry fails', async () => {
    const h = await prepare(db);
    const { trigger, run } = await fireManual(h, await createPrompt(h, 'mock-error-provider_unavailable'), 2);
    start(h, { workerId: 'w1' });
    const done = await waitFor(
      () => getRun(h, run._id),
      (r) => terminal(r.status),
    );
    await stopAll();
    expect(done).toMatchObject({ status: 'failed', attempt: 2 });
    expect(await lastRunOf(h, trigger)).toMatchObject({ lastRunStatus: 'failed' });
  });

  it('the reconciler repairs a trigger left on an unfinished status (run finished by older code)', async () => {
    const h = await prepare(db);
    const { trigger, run } = await fireManual(h, await createPrompt(h));
    // A worker from before this fix finishes the run: no version bump, no trigger update.
    await db.models.Run.updateOne(
      { workspaceId: run.workspaceId, _id: run._id },
      { $set: { status: 'succeeded', finishedAt: new Date(), postProcessedAt: new Date() } },
    );
    expect((await lastRunOf(h, trigger)).lastRunStatus).toBe('queued');
    const result = await maintenanceFor(h).reconcile();
    expect(result.triggers).toBeGreaterThanOrEqual(1);
    expect(await lastRunOf(h, trigger)).toMatchObject({ lastRunId: run._id, lastRunStatus: 'succeeded' });
  });

  it('the post-run job repairs the trigger when the final copy was lost', async () => {
    const h = await prepare(db);
    const { trigger, run } = await fireManual(h, await createPrompt(h));
    // The trigger write right after "succeeded" fails once, as if the worker had stopped there.
    const Trigger = db.models.Trigger;
    const original = Trigger.updateOne.bind(Trigger);
    let dropped = false;
    const spy = vi.spyOn(Trigger, 'updateOne').mockImplementation(((
      filter: never,
      update: { $set?: { lastRunStatus?: string } },
      options: never,
    ) => {
      if (!dropped && update.$set?.lastRunStatus === 'succeeded') {
        dropped = true;
        return Promise.reject(new Error('connection reset'));
      }
      return original(filter, update as never, options);
    }) as never);
    try {
      start(h, { workerId: 'w1' });
      await waitFor(
        () => getRun(h, run._id),
        (r) => r.postProcessedAt !== null,
      );
      await stopAll();
    } finally {
      spy.mockRestore();
    }
    expect(dropped).toBe(true);
    expect(await lastRunOf(h, trigger)).toMatchObject({ lastRunId: run._id, lastRunStatus: 'succeeded' });
  });
});

describe('after-run steps and webhooks whose job ended for good (P8-10)', () => {
  /** The reconciler only acts on work untouched for 10 s: look 20 s ahead. No revival back-off. */
  const later = () => new Date(Date.now() + 20_000);
  const NOW_AGAIN = { baseDelayMs: 0, maxDelayMs: 0 };
  const reconcile = (h: Harness) => maintenanceFor(h, undefined, later, NOW_AGAIN).reconcile();
  const resolveHost = async () => ['93.184.216.34'];
  const receiver = () => {
    const calls: string[] = [];
    const fakeFetch = (async (_url: string, init: RequestInit) => {
      calls.push((init.headers as Record<string, string>)['idempotency-key'] ?? '');
      return new Response('', { status: 200 });
    }) as unknown as typeof fetch;
    return { calls, fakeFetch };
  };
  const childrenOf = (h: Harness, runId: Types.ObjectId) =>
    db.models.Run.find({ workspaceId: new Types.ObjectId(h.ctx.workspaceId), parentRunId: runId }).lean();

  /** A run of a trigger with a follow-up trigger (on success) and a webhook action. */
  async function chainedRun(h: Harness) {
    const promptId = await createPrompt(h);
    const source = new Types.ObjectId();
    await h.repos.triggers.create(h.ctx, new Types.ObjectId(), eventTrigger(source, promptId) as never, null);
    const run = await queueRun(h, {
      promptId,
      triggerId: source,
      outputActions: [
        { type: 'store' },
        { type: 'webhook', url: 'https://hooks.example.com/in', headers: {}, bodyTemplate: null },
      ],
    });
    return run;
  }
  const postId = (run: RunDoc) => `post:${run._id.toString()}`;

  /**
   * The run's after-run job is created with one attempt and used up (claimed, then failed) before
   * the run executes, so the run finishes with its after-run step dead-lettered and never done.
   */
  async function finishWithDeadPostJob(h: Harness, run: RunDoc) {
    await h.queue.enqueue({
      id: postId(run),
      workspaceId: h.ctx.workspaceId,
      type: JOB_TYPES.postRun,
      maxAttempts: 1,
    });
    const job = await claimJob(h, postId(run), 'doomed', 30_000);
    await h.queue.fail(postId(run), job.leaseToken, { error: 'database unavailable', retryAt: new Date() });
    expect((await h.queue.get(postId(run)))?.status).toBe('dead_lettered');
    start(h, { workerId: 'w1' });
    await waitFor(
      () => getRun(h, run._id),
      (r) => terminal(r.status),
    );
    await stopAll();
    const done = await getRun(h, run._id);
    expect(done.postProcessedAt).toBeNull();
    return done;
  }

  it('revives a dead-lettered after-run step: the chained run starts and the webhook is sent, once each', async () => {
    const h = await prepare(db);
    const { calls, fakeFetch } = receiver();
    const run = await chainedRun(h);
    await finishWithDeadPostJob(h, run);
    expect(await childrenOf(h, run._id)).toHaveLength(0);
    expect(await h.repos.execution.deliveries(h.ctx, run._id)).toHaveLength(0);

    expect((await reconcile(h)).revivedPostRuns).toBeGreaterThanOrEqual(1);
    expect(await h.queue.get(postId(run))).toMatchObject({ status: 'queued', revivals: 1, attempt: 0 });
    start(h, { workerId: 'w2' }, { fetch: fakeFetch, resolveHost });
    await waitFor(
      () => getRun(h, run._id),
      (r) => r.postProcessedAt !== null,
    );
    await waitFor(
      () => h.repos.execution.deliveries(h.ctx, run._id),
      (d) => d[0]?.status === 'succeeded',
    );
    await stopAll();
    expect(await childrenOf(h, run._id)).toHaveLength(1);
    expect(calls).toEqual([`${run._id.toString()}:1`]);
    expect((await h.queue.get(postId(run)))?.status).toBe('succeeded');
    const logs = (await h.repos.execution.logs(h.ctx, run._id)).map((l) => l.message).join('\n');
    expect(logs).toMatch(
      /after-run steps \(chained runs, webhooks\) stopped after 1 attempt \(last error: database unavailable\); trying again/,
    );
  }, 40_000);

  it('several workers reconciling at once revive the job once, and a second pass leaves it alone', async () => {
    const h = await prepare(db);
    const run = await chainedRun(h);
    await finishWithDeadPostJob(h, run);
    const results = await Promise.all([1, 2, 3, 4].map(() => reconcile(h)));
    expect(await h.queue.get(postId(run))).toMatchObject({ status: 'queued', revivals: 1 });
    expect(results.filter((r) => r.revivedPostRuns > 0).length).toBeGreaterThanOrEqual(1);
    await reconcile(h);
    expect((await h.queue.get(postId(run)))?.revivals).toBe(1);
  }, 40_000);

  it('leaves after-run jobs that succeeded or can still retry alone', async () => {
    const h = await prepare(db);
    const done = await queueRun(h, { promptId: await createPrompt(h) });
    start(h, { workerId: 'w1' });
    await waitFor(
      () => getRun(h, done._id),
      (r) => r.postProcessedAt !== null,
    );
    await stopAll();
    // A finished run whose after-run job failed once and is waiting to retry (attempts left).
    const retrying = await queueRun(h, { promptId: await createPrompt(h) });
    await h.queue.enqueue({
      id: postId(retrying),
      workspaceId: h.ctx.workspaceId,
      type: JOB_TYPES.postRun,
      maxAttempts: 5,
    });
    const job = await claimJob(h, postId(retrying), 'w', 30_000);
    await h.queue.fail(postId(retrying), job.leaseToken, {
      error: 'busy',
      retryAt: new Date(Date.now() + 60_000),
    });

    await reconcile(h);
    expect(await h.queue.get(postId(done))).toMatchObject({ status: 'succeeded', revivals: 0 });
    expect(await h.queue.get(postId(retrying))).toMatchObject({ status: 'queued', revivals: 0, attempt: 1 });
  }, 40_000);

  it('a worker that crashes during the after-run step: the job is recovered, revived and finished after a restart', async () => {
    const h = await prepare(db);
    const { calls, fakeFetch } = receiver();
    const run = await chainedRun(h);
    await h.queue.enqueue({
      id: postId(run),
      workspaceId: h.ctx.workspaceId,
      type: JOB_TYPES.postRun,
      maxAttempts: 1,
    });
    // A worker takes the after-run job and dies in the middle (no heartbeats, no result).
    await claimJob(h, postId(run), 'crashed', 300);
    start(h, { workerId: 'w1' });
    await waitFor(
      () => getRun(h, run._id),
      (r) => terminal(r.status),
    );
    await stopAll();
    await new Promise((resolve) => setTimeout(resolve, 400));
    const maintenance = maintenanceFor(h, undefined, later, NOW_AGAIN);
    const recovered = await maintenance.recover();
    expect(recovered).toBeGreaterThanOrEqual(1);
    expect((await h.queue.get(postId(run)))?.status).toBe('dead_lettered');
    await maintenance.reconcile();

    // A completely new worker process picks it up.
    start(h, { workerId: 'w-restarted' }, { fetch: fakeFetch, resolveHost });
    await waitFor(
      () => getRun(h, run._id),
      (r) => r.postProcessedAt !== null,
    );
    await waitFor(
      () => h.repos.execution.deliveries(h.ctx, run._id),
      (d) => d[0]?.status === 'succeeded',
    );
    await stopAll();
    expect(await childrenOf(h, run._id)).toHaveLength(1);
    expect(calls).toHaveLength(1);
  }, 40_000);

  it('repeating an after-run step that had partly run starts no second chained run and sends no second webhook', async () => {
    const h = await prepare(db);
    const { calls, fakeFetch } = receiver();
    const run = await chainedRun(h);
    // One attempt, available once the run has finished: it starts the follow-up and the webhook,
    // then fails before recording that it is done.
    await h.queue.enqueue({
      id: postId(run),
      workspaceId: h.ctx.workspaceId,
      type: JOB_TYPES.postRun,
      maxAttempts: 1,
      availableAt: new Date(Date.now() + 3_000),
    });
    const original = h.repos.execution.markPostProcessed;
    let failedOnce = false;
    const spy = vi.spyOn(h.repos.execution, 'markPostProcessed').mockImplementation((ctx, runId, at) => {
      // Only this run's first attempt fails (other tests' leftover jobs run on this worker too).
      if (!failedOnce && runId.equals(run._id)) {
        failedOnce = true;
        return Promise.reject(new Error('connection reset')) as never;
      }
      return original(ctx, runId, at);
    });
    try {
      start(h, { workerId: 'w1' }, { fetch: fakeFetch, resolveHost });
      await waitFor(
        () => h.queue.get(postId(run)),
        (j) => j?.status === 'dead_lettered',
      );
      await waitFor(
        () => h.repos.execution.deliveries(h.ctx, run._id),
        (d) => d[0]?.status === 'succeeded',
      );
      expect(await childrenOf(h, run._id)).toHaveLength(1);
      expect((await getRun(h, run._id)).postProcessedAt).toBeNull();

      await reconcile(h);
      await waitFor(
        () => getRun(h, run._id),
        (r) => r.postProcessedAt !== null,
      );
      await stopAll();
    } finally {
      spy.mockRestore();
    }
    expect(await childrenOf(h, run._id)).toHaveLength(1);
    expect(calls).toHaveLength(1);
    expect(await h.repos.execution.deliveries(h.ctx, run._id)).toHaveLength(1);
  }, 40_000);

  it('stress: 3 workers, 30 runs, a third of after-run steps fail midway, a worker replaced: every chain starts exactly once', async () => {
    const h = await prepare(db);
    const promptId = await createPrompt(h);
    const source = new Types.ObjectId();
    await h.repos.triggers.create(h.ctx, new Types.ObjectId(), eventTrigger(source, promptId) as never, null);
    const runs: RunDoc[] = [];
    for (let i = 0; i < 30; i += 1) runs.push(await queueRun(h, { promptId, triggerId: source }));
    // One attempt each, available after the run has finished: a failure dead-letters it at once.
    for (const run of runs)
      await h.queue.enqueue({
        id: postId(run),
        workspaceId: h.ctx.workspaceId,
        type: JOB_TYPES.postRun,
        maxAttempts: 1,
        availableAt: new Date(Date.now() + 2_000),
      });
    // Every third run's after-run step fails once, after starting its follow-up run.
    const failing = new Set(runs.filter((_, i) => i % 3 === 0).map((r) => r._id.toString()));
    const original = h.repos.execution.markPostProcessed;
    const spy = vi.spyOn(h.repos.execution, 'markPostProcessed').mockImplementation((ctx, runId, at) => {
      if (failing.delete(runId.toString())) return Promise.reject(new Error('connection reset')) as never;
      return original(ctx, runId, at);
    });
    // Two maintenance loops (as on two workers) recovering and reconciling all the time.
    let stopped = false;
    const loops = [1, 2].map(async () => {
      const maintenance = maintenanceFor(h, undefined, later, NOW_AGAIN);
      while (!stopped) {
        await maintenance.recover();
        await maintenance.reconcile();
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
    });
    try {
      start(h, { workerId: 's1' });
      const replaced = start(h, { workerId: 's2' });
      start(h, { workerId: 's3' });
      await new Promise((resolve) => setTimeout(resolve, 2_500));
      await replaced.stop(500);
      start(h, { workerId: 's2-restarted' });
      await waitFor(
        async () => Promise.all(runs.map((r) => getRun(h, r._id))),
        (all) => all.every((r) => r.postProcessedAt !== null),
        60_000,
      );
    } finally {
      stopped = true;
      await Promise.all(loops);
      await stopAll();
      spy.mockRestore();
    }
    expect(failing.size).toBe(0);
    for (const run of runs) expect(await childrenOf(h, run._id), run._id.toString()).toHaveLength(1);
    const revived = await Promise.all(runs.map((r) => h.queue.get(postId(r))));
    expect(revived.filter((j) => (j?.revivals ?? 0) > 0)).toHaveLength(10);
    expect(revived.every((j) => j?.status === 'succeeded')).toBe(true);
  }, 90_000);

  it('a pending webhook whose job died while sending is revived and sent, also after a restart', async () => {
    const h = await prepare(db);
    const { calls, fakeFetch } = receiver();
    const run = await queueRun(h, { promptId: await createPrompt(h) });
    start(h, { workerId: 'w1' });
    await waitFor(
      () => getRun(h, run._id),
      (r) => r.postProcessedAt !== null,
    );
    await stopAll();
    // Its webhook job was taken by a worker that died before recording any result.
    const delivery = await h.repos.execution.ensureDelivery(
      h.ctx,
      {
        runId: run._id,
        actionIndex: 1,
        url: 'https://hooks.example.com/in',
        idempotencyKey: `${run._id.toString()}:1`,
      },
      30,
      new Date(),
    );
    const deliveryJob = `delivery:${delivery._id.toString()}`;
    await h.queue.enqueue({
      id: deliveryJob,
      workspaceId: h.ctx.workspaceId,
      type: JOB_TYPES.delivery,
      maxAttempts: 1,
    });
    await claimJob(h, deliveryJob, 'crashed', 300);
    await new Promise((resolve) => setTimeout(resolve, 400));
    const maintenance = maintenanceFor(h, undefined, later, NOW_AGAIN);
    await maintenance.recover();
    expect((await h.queue.get(deliveryJob))?.status).toBe('dead_lettered');

    expect((await maintenance.reconcile()).revivedDeliveries).toBeGreaterThanOrEqual(1);
    start(h, { workerId: 'w-restarted' }, { fetch: fakeFetch, resolveHost });
    await waitFor(
      () => h.repos.execution.deliveries(h.ctx, run._id),
      (d) => d[0]?.status === 'succeeded',
    );
    await stopAll();
    expect(calls).toEqual([`${run._id.toString()}:1`]);
    const logs = (await h.repos.execution.logs(h.ctx, run._id)).map((l) => l.message).join('\n');
    expect(logs).toMatch(/The webhook to https:\/\/hooks\.example\.com\/in stopped after 1 attempt/);
    // A sent webhook is never revived again.
    await maintenance.reconcile();
    expect((await h.queue.get(deliveryJob))?.status).toBe('succeeded');
  }, 40_000);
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
        .sort({ updatedAt: 1, _id: 1 })
        .limit(200)
        .explain('queryPlanner'),
      // The next page of the same scan.
      db.models.Run.find({
        status: trusted({ $in: ['queued', 'retry_scheduled'] }),
        updatedAt: trusted({ $lte: before }),
        $or: trusted([
          { updatedAt: trusted({ $gt: before }) },
          { updatedAt: before, _id: trusted({ $gt: new Types.ObjectId() }) },
        ]),
      })
        .setOptions({ crossWorkspace: true })
        .sort({ updatedAt: 1, _id: 1 })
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
      // The next page of runs waiting for their after-run step.
      db.models.Run.find({
        postProcessedAt: trusted({ $type: 'null' }),
        finishedAt: trusted({ $lte: before }),
        $or: trusted([
          { finishedAt: trusted({ $gt: before }) },
          { finishedAt: before, _id: trusted({ $gt: new Types.ObjectId() }) },
        ]),
      })
        .setOptions({ crossWorkspace: true })
        .sort({ finishedAt: 1, _id: 1 })
        .limit(200)
        .explain('queryPlanner'),
      // Pending webhooks whose job may have ended (the reconciler's webhook scan).
      db.models.Delivery.find({ status: 'pending', updatedAt: trusted({ $lte: before }) })
        .setOptions({ crossWorkspace: true })
        .sort({ updatedAt: 1, _id: 1 })
        .limit(200)
        .explain('queryPlanner'),
      // Triggers still showing an unfinished last run (the reconciler's repair scan).
      db.models.Trigger.find({
        lastRunStatus: trusted({ $in: ['queued', 'running', 'retry_scheduled'] }),
        lastRunId: trusted({ $ne: null }),
      })
        .setOptions({ crossWorkspace: true })
        .limit(200)
        .explain('queryPlanner'),
    ]);
    for (const plan of plans) {
      const text = JSON.stringify(plan);
      expect(text).toContain('IXSCAN');
      expect(text).not.toContain('COLLSCAN');
    }
  });
});
