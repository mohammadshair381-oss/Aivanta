// Workflows through the real engine and database (P10-05…P10-07, P10-12): node steps are
// checkpointed in `runSteps`, a crash mid-step with two other workers resumes from the checkpoint
// (finished steps are not re-run, the interrupted one runs again), long delays park the run
// without holding a slot, and cancellation stops in-flight steps.
import { createTestDatabase, type TestDatabase } from '@triggerx/db/testing';
import { runJob } from '@triggerx/queue';
import { Types } from 'mongoose';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { type Engine, createEngine } from '../engine/engine';
import type { Executor } from '../engine/executor';
import { createPromptExecutor } from '../engine/prompt-executor';
import {
  ENGINE_DEFAULTS,
  type Harness,
  claimRunJob,
  createPrompt,
  getRun,
  maintenanceFor,
  prepare,
  silent,
  waitFor,
} from '../engine/test-fixtures';
import { createWorkflowRunExecutor } from './factory';

let db: TestDatabase;
const engines: Engine[] = [];
const terminal = (status: string) => ['succeeded', 'failed', 'timed_out', 'cancelled'].includes(status);
const dns = async (host: string) => (host.endsWith('example.com') ? ['93.184.216.34'] : []);

beforeAll(async () => {
  db = await createTestDatabase(inject('mongoUri'), 'worker_workflows');
});

afterAll(async () => {
  await Promise.all(engines.splice(0).map((e) => e.stop(1_000)));
  await db.dropAndClose();
});

/** A fake network: `/slow` hangs until aborted while `hang.on`, every call is counted. */
function network() {
  const calls: string[] = [];
  const hang = { on: false };
  const fetchFake: typeof fetch = async (url, init) => {
    calls.push(String(url));
    if (String(url).endsWith('/slow') && hang.on) {
      await new Promise((_, reject) =>
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
      );
    }
    return Response.json({ ok: true });
  };
  return { calls, hang, fetch: fetchFake };
}

function workflowExecutor(h: Harness, net: ReturnType<typeof network>, counted: { prompt: number }) {
  const prompt = createPromptExecutor({ repos: h.repos, keyring: null });
  const countingPrompt: Executor = {
    execute: (c) => {
      counted.prompt += 1;
      return prompt.execute(c);
    },
  };
  return createWorkflowRunExecutor({
    repos: h.repos,
    keyring: null,
    retentionDays: 30,
    executors: { prompt: countingPrompt },
    resolveHost: dns,
    fetch: net.fetch,
    inlineDelayMs: 50,
    retryBaseMs: 1,
  });
}

function startEngine(h: Harness, workerId: string, executor: Executor, leaseMs = ENGINE_DEFAULTS.leaseMs) {
  const engine = createEngine({
    config: { ...ENGINE_DEFAULTS, workerId, leaseMs },
    queue: h.queue,
    repos: h.repos,
    executors: { workflow: executor },
    logger: silent,
    random: () => 0.5,
  });
  engine.start();
  engines.push(engine);
  return engine;
}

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
const edge = (source: string, target: string, handle = 'next') => ({
  id: `${source}-${target}`,
  source,
  target,
  handle,
});

async function createWorkflow(
  h: Harness,
  nodes: ReturnType<typeof node>[],
  edges: ReturnType<typeof edge>[],
) {
  const id = new Types.ObjectId();
  await h.repos.workflows.create(
    h.ctx,
    id,
    {
      name: `Flow ${id.toString().slice(-6)}`,
      description: '',
      tags: [],
      nodes,
      edges,
      variables: [],
      timeoutSeconds: 600,
    },
    '',
    { id: null, name: 'Test' },
  );
  return id;
}

async function queueWorkflow(h: Harness, workflowId: Types.ObjectId, input: Record<string, unknown> = {}) {
  const { run } = await h.repos.runs.createQueued(h.ctx, {
    idempotencyKey: `wf:${new Types.ObjectId().toString()}`,
    triggerId: null,
    triggerName: null,
    source: 'manual',
    target: { type: 'workflow', id: workflowId, name: 'Flow', version: 1 },
    maxAttempts: 3,
    chainDepth: 0,
    parentRunId: null,
    input,
    context: {},
    scheduledFor: null,
    retry: { maxAttempts: 3, backoff: 'fixed', initialDelaySeconds: 1, maxDelaySeconds: 1 },
    timeoutSeconds: 60,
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
  return run;
}

async function graphWithSlowStep(h: Harness) {
  const promptId = await createPrompt(h);
  return createWorkflow(
    h,
    [
      node('start', 'start'),
      node('classify', 'prompt', { targetId: promptId.toString(), input: { topic: '{{ input.topic }}' } }),
      node('slow', 'http', { method: 'GET', url: 'https://api.example.com/slow' }),
      node('done', 'end', { output: '{{ steps.classify.output }}' }),
    ],
    [edge('start', 'classify'), edge('classify', 'slow'), edge('slow', 'done')],
  );
}

const steps = async (h: Harness, runId: Types.ObjectId) =>
  new Map((await h.repos.workflows.steps(h.ctx, runId)).map((s) => [s.key, s]));

describe('workflow runs on the engine (P10-05, P10-09)', () => {
  it('runs end to end, checkpoints every node and records the last run status', async () => {
    const h = await prepare(db);
    const net = network();
    const counted = { prompt: 0 };
    const workflowId = await graphWithSlowStep(h);
    const run = await queueWorkflow(h, workflowId, { topic: 'tides' });
    startEngine(h, 'w1', workflowExecutor(h, net, counted));
    const done = await waitFor(
      () => getRun(h, run._id),
      (r) => terminal(r.status),
    );
    expect(done.status, JSON.stringify(done.error)).toBe('succeeded');
    expect(String(done.output?.json)).toContain('tides');
    const byKey = await steps(h, run._id);
    expect([...byKey.values()].map((s) => [s.key, s.status])).toEqual([
      ['start', 'succeeded'],
      ['classify', 'succeeded'],
      ['slow', 'succeeded'],
      ['done', 'succeeded'],
    ]);
    expect(byKey.get('slow')?.input).toMatchObject({ method: 'GET', url: 'https://api.example.com/slow' });
    await waitFor(
      () => h.repos.workflows.get(h.ctx, workflowId.toString()),
      (w) => w?.lastRunStatus === 'succeeded',
    );
    await Promise.all(engines.splice(0).map((e) => e.stop(2_000)));
  });
});

describe('crash recovery (P10-05, P10-12)', () => {
  it('a worker dies mid-step; two other workers resume from the checkpoint without re-running finished steps', async () => {
    const h = await prepare(db);
    const net = network();
    net.hang.on = true;
    const counted = { prompt: 0 };
    const workflowId = await graphWithSlowStep(h);
    const run = await queueWorkflow(h, workflowId, { topic: 'tides' });

    // Worker "dead" claims the run and gets as far as the slow HTTP step, then stops (no more
    // heartbeats, no more writes): what a hard kill looks like from the database.
    const job = await claimRunJob(h, run._id, 'dead', 800);
    await h.repos.execution.startAttempt(h.ctx, run, { token: job.leaseToken, workerId: 'dead' }, new Date());
    const crashed = new AbortController();
    const pending = workflowExecutor(h, net, counted)
      .execute({
        run: await getRun(h, run._id),
        attempt: 1,
        signal: crashed.signal,
        log: () => undefined,
        leaseToken: job.leaseToken,
      })
      .catch(() => undefined);
    await waitFor(
      () => steps(h, run._id),
      (m) => m.get('slow')?.status === 'running',
    );
    crashed.abort(new Error('killed'));
    await pending;
    expect(counted.prompt).toBe(1);

    // The lease expires; recovery hands the run to the next workers.
    await new Promise((resolve) => setTimeout(resolve, 900));
    await maintenanceFor(h, 800).recover();
    net.hang.on = false;
    const executor = workflowExecutor(h, net, counted);
    startEngine(h, 'w1', executor);
    startEngine(h, 'w2', executor);
    const done = await waitFor(
      () => getRun(h, run._id),
      (r) => terminal(r.status),
    );
    expect(done.status, JSON.stringify(done.error)).toBe('succeeded');

    // The finished prompt step was not called again; the interrupted HTTP step ran a second time.
    expect(counted.prompt).toBe(1);
    expect(net.calls.filter((u) => u.endsWith('/slow'))).toHaveLength(2);
    const byKey = await steps(h, run._id);
    expect(byKey.get('classify')).toMatchObject({ status: 'succeeded', attempt: 1 });
    expect(byKey.get('slow')).toMatchObject({ status: 'succeeded', attempt: 2 });
    const attempts = await h.repos.execution.attempts(h.ctx, run._id);
    expect(attempts.map((a) => [a.workerId, a.status])).toEqual([
      ['dead', 'failed'],
      [expect.stringMatching(/^w[12]$/), 'succeeded'],
    ]);
    // The dead worker's late step write is refused (its lease is gone).
    expect(
      await h.repos.workflows.saveStep(
        h.ctx,
        run._id.toString(),
        job.leaseToken,
        {
          key: 'slow',
          nodeId: 'slow',
          type: 'http',
          label: 'slow',
          status: 'failed',
          exit: null,
          attempt: 1,
          startedAt: null,
          finishedAt: null,
          resumeAt: null,
          input: null,
          output: null,
          error: 'late',
          usage: null,
        },
        30,
        new Date(),
      ),
    ).toBe(false);
    await Promise.all(engines.splice(0).map((e) => e.stop(2_000)));
  }, 60_000);
});

describe('long delays (P10-07)', () => {
  it('parks the run until the delay is over without holding a worker slot', async () => {
    const h = await prepare(db);
    const net = network();
    const workflowId = await createWorkflow(
      h,
      [
        node('start', 'start'),
        node('wait', 'delay', { seconds: 2 }),
        node('after', 'transform', { template: 'later' }),
      ],
      [edge('start', 'wait'), edge('wait', 'after')],
    );
    const run = await queueWorkflow(h, workflowId);
    const engine = startEngine(h, 'w1', workflowExecutor(h, net, { prompt: 0 }));
    const parked = await waitFor(
      () => getRun(h, run._id),
      (r) => r.status === 'retry_scheduled',
    );
    expect(parked.nextAttemptAt?.getTime()).toBeGreaterThan(Date.now() + 500);
    expect(parked.history.at(-1)?.note).toMatch(/^Waiting until /);
    // The job is handed back right after the run is parked; while it waits, no slot is held.
    await waitFor(
      async () => engine.status().active,
      (n) => n === 0,
      5_000,
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(engine.status().active).toBe(0);
    expect((await getRun(h, run._id)).status).toBe('retry_scheduled');
    expect((await steps(h, run._id)).get('wait')?.status).toBe('waiting');
    const done = await waitFor(
      () => getRun(h, run._id),
      (r) => terminal(r.status),
      15_000,
    );
    expect(done.status).toBe('succeeded');
    expect(done.output?.json).toBe('later');
    await Promise.all(engines.splice(0).map((e) => e.stop(2_000)));
  });
});

describe('cancellation (P10-06)', () => {
  it('stops a running workflow and its in-flight step within seconds', async () => {
    const h = await prepare(db);
    const net = network();
    net.hang.on = true;
    const workflowId = await graphWithSlowStep(h);
    const run = await queueWorkflow(h, workflowId, { topic: 'x' });
    startEngine(h, 'w1', workflowExecutor(h, net, { prompt: 0 }), 1_500);
    await waitFor(
      () => steps(h, run._id),
      (m) => m.get('slow')?.status === 'running',
    );
    const started = Date.now();
    // What the API's cancel does: flag the run and ask the job's lease holder to stop.
    await h.repos.execution.cancel(h.ctx, await getRun(h, run._id), new Date());
    await h.queue.cancel(run._id.toString());
    const done = await waitFor(
      () => getRun(h, run._id),
      (r) => terminal(r.status),
    );
    expect(done.status).toBe('cancelled');
    expect(Date.now() - started).toBeLessThan(5_000);
    await Promise.all(engines.splice(0).map((e) => e.stop(2_000)));
  });
});
