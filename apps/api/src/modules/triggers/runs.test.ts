// Phase 8 API: runs are enqueued on creation; cancel, re-run, run detail and live events (SSE).
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TestDatabase } from '@aivanta/db/testing';
import { type FiringResult, type RunDetail, type TriggerDetail, apiRoutes } from '@aivanta/shared';
import type { Express } from 'express';
import type { JobQueue } from '@aivanta/queue';
import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import {
  type TestClient,
  bootstrapAdmin,
  buildTestApp,
  clearDatabase,
  openTestDatabase,
} from '../../test-helpers';
import { createPrompt, createTrigger, hookPath, triggerBody, webhookTrigger } from './trigger-test-helpers';

let db: TestDatabase;
let app: Express;
let admin: TestClient;
let promptId: string;

let queue: JobQueue;
const job = (id: string) => queue.get(id);
const runNow = async (triggerId: string) =>
  (
    (await admin.write('post', apiRoutes.triggerRun(triggerId), { input: { topic: 'news', count: 2 } }))
      .body as FiringResult
  ).run;

async function setup(changeStreams: boolean) {
  await clearDatabase(db);
  ({ app, queue } = await buildTestApp(db, { changeStreams }));
  admin = await bootstrapAdmin(app);
  promptId = (await createPrompt(admin)).id;
}

beforeAll(async () => {
  db = await openTestDatabase(inject('mongoUri'), 'api_runs');
});

afterAll(async () => {
  await db.dropAndClose();
});

beforeEach(async () => {
  await setup(false);
});

describe('enqueueing (P8-01)', () => {
  it('Run now and inbound webhooks enqueue a job per run (ID = run ID)', async () => {
    const manual = await createTrigger(admin, triggerBody(promptId));
    const run = await runNow(manual.id);
    expect(await job(run.id)).toMatchObject({ type: 'run', status: 'queued', maxAttempts: 3 });
    const hook = await createTrigger(admin, webhookTrigger(promptId));
    const { default: request } = await import('supertest');
    const accepted = await request(app).post(hookPath(hook.webhook!.url)).send({ subject: 'x' });
    expect(await job(accepted.body.runId)).toMatchObject({ type: 'run', status: 'queued' });
  });
});

describe('cancel and re-run (P8-05, P8-12)', () => {
  it('cancels a queued run at once, together with its job', async () => {
    const trigger = await createTrigger(admin, triggerBody(promptId));
    const run = await runNow(trigger.id);
    const lastRun = async () =>
      ((await admin.get(apiRoutes.trigger(trigger.id))).body as TriggerDetail).lastRunStatus;
    expect(await lastRun()).toBe('queued');
    const res = await admin.write('post', apiRoutes.runCancel(run.id));
    expect(res.status).toBe(200);
    // The trigger's last run follows (regression: it stayed "queued").
    expect(await lastRun()).toBe('cancelled');
    expect(res.body as RunDetail).toMatchObject({ status: 'cancelled', cancelRequested: false });
    expect((res.body as RunDetail).timeline.map((t) => t.status)).toEqual(['queued', 'cancelled']);
    expect(await job(run.id)).toMatchObject({ status: 'cancelled' });
    expect((await admin.write('post', apiRoutes.runCancel(run.id))).status).toBe(409);
  });

  it('asks a running run to stop', async () => {
    const run = await runNow((await createTrigger(admin, triggerBody(promptId))).id);
    // A worker holds it (earlier tests left other jobs queued: release those again).
    let claimed;
    while ((claimed = await queue.claim({ workerId: 'w', leaseMs: 60_000 })) && claimed.id !== run.id) {
      await queue.release(claimed.id, claimed.leaseToken, new Date());
    }
    if (!claimed) throw new Error('the run job was not claimable');
    await db.models.Run.collection.updateOne(
      { _id: new Types.ObjectId(run.id) },
      { $set: { status: 'running', leaseToken: claimed.leaseToken } },
    );
    const res = await admin.write('post', apiRoutes.runCancel(run.id));
    expect(res.body as RunDetail).toMatchObject({ status: 'running', cancelRequested: true });
    expect(await job(run.id)).toMatchObject({ status: 'running', cancelRequested: true });
  });

  it('re-runs with the same input as a new, enqueued run', async () => {
    const trigger = await createTrigger(admin, triggerBody(promptId));
    const run = await runNow(trigger.id);
    await admin.write('post', apiRoutes.runCancel(run.id));
    const res = await admin.write('post', apiRoutes.runRerun(run.id));
    // The re-run is now the trigger's last run (not the cancelled original).
    expect(((await admin.get(apiRoutes.trigger(trigger.id))).body as TriggerDetail).lastRunStatus).toBe(
      'queued',
    );
    expect(res.status).toBe(201);
    const copy = res.body as RunDetail;
    expect(copy.id).not.toBe(run.id);
    expect(copy).toMatchObject({
      status: 'queued',
      source: 'manual',
      parentRunId: run.id,
      input: { topic: 'news', count: 2 },
    });
    expect(await job(copy.id)).toMatchObject({ status: 'queued' });
  });

  it('shows attempts, logs, deliveries and the dead-letter flag; filters dead letters', async () => {
    const run = await runNow((await createTrigger(admin, triggerBody(promptId))).id);
    const id = new Types.ObjectId(run.id);
    const workspaceId = (await db.models.Run.findOne({ _id: id })
      .setOptions({ crossWorkspace: true })
      .lean())!.workspaceId;
    await db.models.RunAttempt.create({
      workspaceId,
      runId: id,
      number: 1,
      workerId: 'w1',
      leaseToken: 't',
      status: 'failed',
      recovered: false,
      startedAt: new Date(),
      finishedAt: new Date(),
      durationMs: 5,
      error: { category: 'provider_unavailable', message: 'down' },
    });
    await db.models.RunLog.create({
      workspaceId,
      runId: id,
      attempt: 1,
      at: new Date(),
      level: 'error',
      message: 'down',
      data: null,
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    await db.models.Run.collection.updateOne(
      { _id: id },
      {
        $set: {
          status: 'failed',
          deadLettered: true,
          error: { category: 'provider_unavailable', message: 'down' },
        },
      },
    );
    const detail = (await admin.get(apiRoutes.run(run.id))).body as RunDetail;
    expect(detail).toMatchObject({
      deadLettered: true,
      attempts: [
        {
          number: 1,
          status: 'failed',
          workerId: 'w1',
          recovered: false,
          error: { category: 'provider_unavailable' },
        },
      ],
      logs: [{ level: 'error', message: 'down' }],
      deliveries: [],
      payloadsPurged: false,
    });
    expect((await admin.get(`${apiRoutes.runs}?deadLettered=true`)).body.total).toBe(1);
    expect((await admin.get(`${apiRoutes.runs}?deadLettered=false`)).body.total).toBe(0);
  });
});

describe('live run events over SSE (P8-11)', () => {
  /** Open the stream on a real socket and collect `run` events. */
  async function listen(path: string) {
    const server = http.createServer(app).listen(0);
    const port = (server.address() as AddressInfo).port;
    const cookie = admin.cookies();
    const events: Array<{ id: string; status: string }> = [];
    const controller = new AbortController();
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      headers: { cookie },
      signal: controller.signal,
    });
    expect(response.headers.get('content-type')).toMatch(/text\/event-stream/);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    void (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          for (const block of buffer.split('\n\n').slice(0, -1)) {
            const data = block.split('\n').find((l) => l.startsWith('data: '));
            if (data) events.push(JSON.parse(data.slice(6)) as { id: string; status: string });
          }
          buffer = buffer.split('\n\n').at(-1) ?? '';
        }
      } catch {
        // aborted
      }
    })();
    return {
      events,
      close: () => {
        controller.abort();
        server.close();
      },
    };
  }

  const until = async (check: () => boolean) => {
    const deadline = Date.now() + 10_000;
    while (!check()) {
      if (Date.now() > deadline) throw new Error('no event arrived');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };

  for (const changeStreams of [true, false]) {
    it(`streams run changes for the list and for one run (${changeStreams ? 'change stream' : 'polling fallback'})`, async () => {
      await setup(changeStreams);
      const trigger = await createTrigger(admin, triggerBody(promptId));
      const list = await listen(apiRoutes.runsStream);
      const first = await runNow(trigger.id);
      const single = await listen(apiRoutes.runStream(first.id));
      await new Promise((resolve) => setTimeout(resolve, 300));
      await admin.write('post', apiRoutes.runCancel(first.id));
      await until(() => list.events.some((e) => e.id === first.id && e.status === 'cancelled'));
      await until(() => single.events.some((e) => e.status === 'cancelled'));
      const other = await runNow(trigger.id);
      await until(() => list.events.some((e) => e.id === other.id));
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(single.events.every((e) => e.id === first.id)).toBe(true);
      list.close();
      single.close();
    });
  }
});
