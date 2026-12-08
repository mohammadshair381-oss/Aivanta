// A trigger's last run follows that run's status (regression: it stayed "queued" forever), for
// every way a run starts and every status change, and late or stale writes never move it back.
import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { fireTrigger } from '../firing';
import { ensureIndexes } from '../indexes';
import type { RunDoc, TriggerDoc } from '../models';
import { type TestDatabase, createTestDatabase } from '../testing';
import { createRepositories } from './index';

let db: TestDatabase;
let repos: ReturnType<typeof createRepositories>;
let ctx: { workspaceId: string };
const T0 = new Date('2099-01-01T09:00:00Z');
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);

async function createTrigger(maxAttempts = 3): Promise<TriggerDoc> {
  const promptId = new Types.ObjectId();
  await repos.prompts.create(ctx, {
    id: promptId,
    snapshot: {
      name: 'Digest',
      description: '',
      tags: [],
      systemPrompt: '',
      template: 'News',
      variables: [],
      settings: {
        connectionId: null,
        model: null,
        temperature: null,
        maxTokens: null,
        topP: null,
        outputFormat: 'text',
        jsonSchema: null,
      },
    },
    note: '',
    author: { id: null, name: 'Ada' },
  });
  return repos.triggers.create(
    ctx,
    new Types.ObjectId(),
    {
      name: 'Morning digest',
      description: '',
      tags: [],
      enabled: true,
      type: 'manual',
      schedule: null,
      event: null,
      webhook: null,
      target: { type: 'prompt', id: promptId, versionPolicy: 'latest', version: null },
      inputMapping: {},
      retry: { maxAttempts, backoff: 'fixed', initialDelaySeconds: 1, maxDelaySeconds: 1 },
      timeoutSeconds: 30,
      concurrencyPolicy: 'allow',
      outputActions: [{ type: 'store' }],
      nextFireAt: null,
      nextDueAt: null,
      updatedBy: null,
    },
    null,
  );
}

const fire = async (trigger: TriggerDoc, seconds: number) =>
  (
    await fireTrigger(repos, ctx, {
      trigger,
      source: 'manual',
      idempotencyKey: `manual:${new Types.ObjectId().toString()}`,
      firedAt: at(seconds),
    })
  ).run;

const ex = () => repos.execution;
const fresh = async (run: RunDoc) => (await ex().get(ctx, run._id)) as RunDoc;
const lastRun = async (trigger: TriggerDoc) => {
  const doc = (await repos.triggers.get(ctx, trigger._id.toString())) as TriggerDoc;
  return {
    id: doc.lastRunId?.toString() ?? null,
    status: doc.lastRunStatus,
    firedAt: doc.lastFiredAt?.toISOString() ?? null,
  };
};
const start = async (run: RunDoc, token: string, seconds: number) => {
  const result = await ex().startAttempt(
    ctx,
    await fresh(run),
    { token, workerId: `w-${token}` },
    at(seconds),
  );
  expect(result.started).toBe(true);
  return fresh(run);
};

beforeAll(async () => {
  db = await createTestDatabase(inject('mongoUri'), 'last-run');
  await ensureIndexes(db);
  repos = createRepositories(db);
});

afterAll(async () => {
  await db.dropAndClose();
});

beforeEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(Object.values(db.connection.collections).map((c) => c.deleteMany({})));
  const w = await db.models.Workspace.create({ name: 'A', slug: 'a' });
  ctx = { workspaceId: w._id.toString() };
});

describe("a trigger's last run follows the run's status", () => {
  it('queued when fired, running when started, succeeded when finished', async () => {
    const trigger = await createTrigger();
    const run = await fire(trigger, 0);
    const id = run._id.toString();
    expect(await lastRun(trigger)).toEqual({ id, status: 'queued', firedAt: at(0).toISOString() });

    const running = await start(run, 'a', 1);
    expect(await lastRun(trigger)).toEqual({ id, status: 'running', firedAt: at(0).toISOString() });

    expect(await ex().finish(ctx, running, 'a', { status: 'succeeded' }, at(5))).toBe(true);
    // The firing time stays the one given when the run started.
    expect(await lastRun(trigger)).toEqual({ id, status: 'succeeded', firedAt: at(0).toISOString() });
  });

  it('follows retries: retry scheduled, running again, then failed', async () => {
    const trigger = await createTrigger(2);
    const run = await fire(trigger, 0);
    const first = await start(run, 'a', 1);
    const error = { category: 'provider_unavailable', message: 'busy' };
    expect(await ex().scheduleRetry(ctx, first, 'a', at(10), error, at(2))).toBe(true);
    expect((await lastRun(trigger)).status).toBe('retry_scheduled');

    const second = await start(run, 'b', 10);
    expect((await lastRun(trigger)).status).toBe('running');
    expect(await ex().finish(ctx, second, 'b', { status: 'failed', error }, at(12))).toBe(true);
    expect((await lastRun(trigger)).status).toBe('failed');
  });

  it('follows time-outs, cancellations and lost workers', async () => {
    const trigger = await createTrigger(1);
    const timedOut = await start(await fire(trigger, 0), 'a', 1);
    await ex().finish(ctx, timedOut, 'a', { status: 'timed_out' }, at(40));
    expect((await lastRun(trigger)).status).toBe('timed_out');

    const cancelled = await fire(trigger, 50);
    expect(await ex().cancel(ctx, await fresh(cancelled), at(51))).toBe('cancelled');
    expect(await lastRun(trigger)).toMatchObject({ id: cancelled._id.toString(), status: 'cancelled' });

    // A worker that stops renewing its lease: the recovery sweep retries or fails the run.
    const lost = await start(await fire(trigger, 60), 'c', 61);
    expect(await ex().markLost(ctx, lost, 'failed', at(200))).toBe(true);
    expect(await lastRun(trigger)).toMatchObject({ id: lost._id.toString(), status: 'failed' });
  });

  it('keeps the newest run: an older run that finishes later does not replace it', async () => {
    const trigger = await createTrigger();
    const older = await start(await fire(trigger, 0), 'a', 1);
    const newer = await fire(trigger, 30);
    expect(await lastRun(trigger)).toMatchObject({ id: newer._id.toString(), status: 'queued' });

    await ex().finish(ctx, older, 'a', { status: 'succeeded' }, at(60));
    expect(await lastRun(trigger)).toMatchObject({ id: newer._id.toString(), status: 'queued' });
    await start(newer, 'b', 61);
    expect(await lastRun(trigger)).toMatchObject({ id: newer._id.toString(), status: 'running' });
  });

  it('ignores a delayed write of an older status of the same run', async () => {
    const trigger = await createTrigger();
    const run = await fire(trigger, 0);
    const running = await start(run, 'a', 1);
    await ex().finish(ctx, running, 'a', { status: 'succeeded' }, at(5));
    const done = await fresh(run);
    expect(done.statusVersion).toBe(2);

    // A worker that stalled after marking the run running writes now: nothing changes.
    expect(await repos.triggers.syncLastRun(ctx, trigger._id, running)).toBe(false);
    expect((await lastRun(trigger)).status).toBe('succeeded');
    // Writing the same status again changes nothing either (the post-run job does this).
    expect(await repos.triggers.syncLastRun(ctx, trigger._id, done)).toBe(false);
  });

  it('never fails the run when the trigger cannot be updated; the next change catches up', async () => {
    const trigger = await createTrigger();
    const run = await fire(trigger, 0);
    vi.spyOn(db.models.Trigger, 'updateOne').mockRejectedValueOnce(new Error('connection reset'));
    const running = await start(run, 'a', 1);
    expect(running.status).toBe('running');
    expect((await lastRun(trigger)).status).toBe('queued');

    await ex().finish(ctx, running, 'a', { status: 'succeeded' }, at(5));
    expect((await lastRun(trigger)).status).toBe('succeeded');
  });

  it('adopts a newer run whose creation was not recorded on the trigger', async () => {
    const trigger = await createTrigger();
    await fire(trigger, 0);
    // A run written without its trigger update (a crash between the two writes).
    const { run: orphan } = await repos.runs.createQueued(ctx, {
      idempotencyKey: 'schedule:late',
      triggerId: trigger._id,
      triggerName: trigger.name,
      source: 'schedule',
      target: { type: 'prompt', id: trigger.target.id, name: 'Digest', version: 1 },
      maxAttempts: 3,
      chainDepth: 0,
      parentRunId: null,
      input: {},
      context: {},
      scheduledFor: at(120),
      retry: trigger.retry,
      timeoutSeconds: 30,
      concurrencyPolicy: 'allow',
      outputActions: [],
      createdBy: null,
    });
    await start(orphan, 'a', 121);
    expect(await lastRun(trigger)).toEqual({
      id: orphan._id.toString(),
      status: 'running',
      firedAt: at(120).toISOString(),
    });
  });

  it('accepts a final status written without a version bump (older code during a deploy)', async () => {
    const trigger = await createTrigger();
    const run = await fire(trigger, 0);
    const running = await start(run, 'a', 1);
    // A worker from before status versions finishes the run: no version bump, no trigger sync.
    await db.models.Run.updateOne(
      { workspaceId: run.workspaceId, _id: run._id },
      { $set: { status: 'succeeded', finishedAt: at(5) } },
    );
    const done = await fresh(run);
    expect(done.statusVersion).toBe(running.statusVersion);

    expect(await repos.triggers.syncLastRun(ctx, trigger._id, done)).toBe(true);
    expect((await lastRun(trigger)).status).toBe('succeeded');
    // A final status is never replaced by another one at the same version.
    expect(await repos.triggers.syncLastRun(ctx, trigger._id, { ...done, status: 'failed' })).toBe(false);
    // Nor does an unfinished status at the same version replace anything.
    expect(await repos.triggers.syncLastRun(ctx, trigger._id, { ...done, status: 'running' })).toBe(false);
    expect((await lastRun(trigger)).status).toBe('succeeded');
  });

  it('a repeated firing (same idempotency key) records the run if the first one did not', async () => {
    const trigger = await createTrigger();
    const older = await fire(trigger, 0);
    const key = 'webhook:ticket-42';
    const input = { trigger, source: 'webhook' as const, idempotencyKey: key, firedAt: at(30) };
    const first = await fireTrigger(repos, ctx, input);
    // The first request stopped before its trigger write: the trigger still shows the older run,
    // which fired before this one was created. (A repeat is placed by the run's creation time.)
    await db.models.Trigger.updateOne(
      { workspaceId: trigger.workspaceId, _id: trigger._id },
      {
        $set: {
          lastRunId: older._id,
          lastRunVersion: 0,
          lastRunStatus: 'succeeded',
          lastFiredAt: new Date(first.run.createdAt.getTime() - 60_000),
        },
      },
    );
    const again = await fireTrigger(repos, ctx, { ...input, firedAt: at(40) });
    expect(again).toMatchObject({ duplicate: true });
    expect(await lastRun(trigger)).toMatchObject({ id: first.run._id.toString(), status: 'queued' });
  });

  it('runs without a trigger change no trigger', async () => {
    const trigger = await createTrigger();
    await fire(trigger, 0);
    const { run } = await repos.runs.createQueued(ctx, {
      idempotencyKey: 'test-run',
      triggerId: null,
      triggerName: null,
      source: 'manual',
      target: { type: 'prompt', id: trigger.target.id, name: 'Digest', version: 1 },
      maxAttempts: 1,
      chainDepth: 0,
      parentRunId: null,
      input: {},
      context: {},
      scheduledFor: null,
      retry: trigger.retry,
      timeoutSeconds: 30,
      concurrencyPolicy: 'allow',
      outputActions: [],
      createdBy: null,
    });
    const running = await start(run, 'a', 1);
    await ex().finish(ctx, running, 'a', { status: 'succeeded' }, at(2));
    expect((await lastRun(trigger)).status).toBe('queued');
  });
});
