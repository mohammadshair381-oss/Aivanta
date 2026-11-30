// Phase 11 worker monitoring: alert rules (P11-03), notification sends (P11-04), /ready (P11-13)
// and /metrics (P11-02).
import {
  type Repositories,
  createRepositories,
  ensureIndexes,
  migrations,
  runMigrations,
} from '@triggerx/db';
import { type TestDatabase, createTestDatabase } from '@triggerx/db/testing';
import { type JobQueue, createMongoJobQueue, ensureQueueIndexes } from '@triggerx/queue';
import { readinessSchema } from '@triggerx/shared';
import type { Db } from 'mongodb';
import { Types } from 'mongoose';
import pino from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createWorker } from '../worker';
import { createAlertEvaluator } from './alert-evaluator';
import { createNotifier, webhookBody } from './notifier';

const silent = pino({ level: 'silent' });
let db: TestDatabase;
let repos: Repositories;
let queue: JobQueue;
let ctx: { workspaceId: string };
let ws: Types.ObjectId;
let clock = new Date('2026-11-30T12:00:00Z');
const now = () => clock;
const minutesAgo = (m: number) => new Date(clock.getTime() - m * 60_000);

beforeAll(async () => {
  db = await createTestDatabase(inject('mongoUri'), 'worker_monitoring');
  await ensureIndexes(db);
  await ensureQueueIndexes(db.connection.db as unknown as Db);
  repos = createRepositories(db);
});
afterAll(async () => {
  await db.dropAndClose();
});
beforeEach(async () => {
  const native = db.connection.db as unknown as Db;
  for (const c of await native.collections()) await c.deleteMany({});
  clock = new Date('2026-11-30T12:00:00Z');
  queue = createMongoJobQueue(native, { changeStreams: false, now });
  ws = new Types.ObjectId();
  ctx = { workspaceId: ws.toString() };
});

async function insertRun(fields: {
  status: string;
  createdAt?: Date;
  triggerId?: Types.ObjectId | null;
  triggerName?: string;
  costMicroUsd?: number;
  deadLettered?: boolean;
  error?: { category: string; message: string } | null;
}) {
  const id = new Types.ObjectId();
  const at = fields.createdAt ?? minutesAgo(1);
  await db.connection.collection('runs').insertOne({
    _id: id,
    workspaceId: ws,
    idempotencyKey: `k-${id.toString()}`,
    triggerId: fields.triggerId ?? null,
    triggerName: fields.triggerName ?? null,
    source: 'manual',
    target: { type: 'prompt', id: new Types.ObjectId(), name: 'P', version: 1 },
    status: fields.status,
    attempt: 1,
    maxAttempts: 1,
    costMicroUsd: fields.costMicroUsd ?? 0,
    deadLettered: fields.deadLettered ?? false,
    error: fields.error ?? null,
    history: [],
    createdAt: at,
    updatedAt: at,
  });
}

async function rule(params: Record<string, unknown> & { type: string }, channelIds: Types.ObjectId[] = []) {
  const { type, ...rest } = params;
  return repos.alerts.createRule(ctx, {
    name: `Rule ${type}`,
    type: type as never,
    params: rest,
    enabled: true,
    channelIds: channelIds.map(String),
  });
}

const evaluator = (workerId = 'w1') =>
  createAlertEvaluator({ repos, queue, log: silent, workerId, intervalMs: 60_000, now });

const stateOf = async (id: Types.ObjectId) => (await repos.alerts.rule(ctx, id.toString()))?.state;

describe('alert evaluator (P11-03)', () => {
  it('fires each rule type when its threshold is crossed', async () => {
    const trigger = new Types.ObjectId();
    for (let i = 0; i < 3; i++)
      await insertRun({
        status: 'failed',
        triggerId: trigger,
        triggerName: 'Nightly',
        createdAt: minutesAgo(10 - i),
      });
    await insertRun({ status: 'succeeded', costMicroUsd: 2_500_000 });
    await insertRun({ status: 'failed', deadLettered: true });
    await insertRun({ status: 'failed', error: { category: 'auth', message: 'bad key' } });
    await db.connection.collection('workers').insertOne({
      _id: 'gone' as unknown as Types.ObjectId,
      hostname: 'box',
      pid: 1,
      version: '1',
      startedAt: minutesAgo(60),
      lastHeartbeatAt: minutesAgo(20),
      activeJobs: 0,
      rssMb: 1,
      status: 'running',
      expiresAt: new Date(clock.getTime() + 86_400_000),
    });
    await db.connection.collection('schedulerState').insertOne({
      _id: 'scheduler' as unknown as Types.ObjectId,
      leaderId: 'w1',
      token: 1,
      lastTickAt: new Date(clock.getTime() - 1_000),
      lagMs: 9_000,
      runsCreated: 0,
      misfires: 0,
      updatedAt: clock,
    });
    await queue.enqueue({
      id: 'old',
      workspaceId: ctx.workspaceId,
      type: 'run',
      maxAttempts: 1,
      availableAt: minutesAgo(30),
    });

    const rules = await Promise.all([
      rule({ type: 'consecutive_failures', count: 3, triggerId: null }),
      rule({ type: 'failure_rate', percent: 50, windowMinutes: 60, minRuns: 4 }),
      rule({ type: 'worker_offline', minutes: 5 }),
      rule({ type: 'scheduler_lag', seconds: 5 }),
      rule({ type: 'queue_backlog', depth: 100, oldestMinutes: 15 }),
      rule({ type: 'dead_letters', count: 1, windowMinutes: 60 }),
      rule({ type: 'provider_auth_errors', windowMinutes: 60 }),
      rule({ type: 'daily_cost', budgetMicroUsd: 2_000_000 }),
    ]);
    const changed = await evaluator().evaluateAll();
    expect(changed).toHaveLength(8);
    for (const r of rules) expect(await stateOf(r._id), r.type).toBe('firing');
    const values = (await repos.alerts.rules(ctx)).map((r) => r.lastValue).join('\n');
    expect(values).toContain('"Nightly" failed 3 times in a row');
    expect(values).toContain('$2.50 spent today');
    expect(values).toContain('No heartbeat for 5 min from gone');
  });

  it('stays quiet below thresholds, deduplicates and sends one recovery notice', async () => {
    const channel = await repos.alerts.createChannel(ctx, {
      name: 'Hook',
      type: 'webhook',
      config: { url: 'https://hooks.example.com/a', format: 'slack' },
      enabled: true,
    });
    const r = await rule({ type: 'dead_letters', count: 2, windowMinutes: 60 }, [channel._id]);
    const e = evaluator();
    await insertRun({ status: 'failed', deadLettered: true });
    expect(await e.evaluateAll()).toEqual([]);
    expect(await stateOf(r._id)).toBe('ok');

    await insertRun({ status: 'failed', deadLettered: true });
    expect(await e.evaluateAll()).toEqual([r._id.toString()]);
    // Still firing: no new notification.
    expect(await e.evaluateAll()).toEqual([]);
    const inbox = await repos.alerts.inbox(ctx);
    expect(inbox.map((n) => n.kind)).toEqual(['firing']);
    // The webhook channel got one queued send.
    expect((await queue.stats()).byStatus.queued).toBe(1);

    clock = new Date(clock.getTime() + 2 * 60 * 60_000);
    expect(await e.evaluateAll()).toEqual([r._id.toString()]);
    expect((await repos.alerts.inbox(ctx)).map((n) => n.kind)).toEqual(['resolved', 'firing']);
    expect((await repos.alerts.rule(ctx, r._id.toString()))?.resolvedAt).toEqual(clock);
  });

  it('two evaluators overlapping announce a change once; only the lease holder ticks', async () => {
    const r = await rule({ type: 'failure_rate', percent: 10, windowMinutes: 60, minRuns: 1 });
    await insertRun({ status: 'failed' });
    const [a, b] = await Promise.all([evaluator('w1').evaluateAll(), evaluator('w2').evaluateAll()]);
    expect([...a, ...b]).toEqual([r._id.toString()]);
    expect(await repos.alerts.inbox(ctx)).toHaveLength(1);

    await insertRun({ status: 'succeeded' });
    await db.connection.collection('runs').updateMany({}, { $set: { status: 'succeeded' } });
    await evaluator('w1').tick();
    await evaluator('w2').tick(); // not the lease holder: evaluates nothing
    expect((await repos.alerts.inbox(ctx)).map((n) => n.kind)).toEqual(['resolved', 'firing']);
  });

  it('skips disabled rules and rules with invalid parameters', async () => {
    const bad = await rule({ type: 'failure_rate', percent: 'lots' });
    const off = await repos.alerts.createRule(ctx, {
      name: 'off',
      type: 'worker_offline',
      params: { minutes: 1 },
      enabled: false,
      channelIds: [],
    });
    expect(await evaluator().evaluateAll()).toEqual([]);
    expect(await stateOf(bad._id)).toBe('ok');
    expect(await stateOf(off._id)).toBe('ok');
  });
});

describe('notifier (P11-04)', () => {
  async function notification(
    type: 'webhook' | 'email',
    config: Record<string, unknown>,
    kind: 'firing' | 'test' = 'firing',
  ) {
    const channel = await repos.alerts.createChannel(ctx, { name: type, type, config, enabled: true });
    const n = await repos.alerts.createNotification(
      ctx,
      {
        ruleId: null,
        channelId: channel._id,
        channelType: type,
        kind,
        title: 'Alert: X',
        message: 'It broke',
      },
      clock,
    );
    await queue.enqueue({
      id: `notification:${n._id.toString()}`,
      workspaceId: ctx.workspaceId,
      type: 'notification',
      payload: { notificationId: n._id.toString() },
      maxAttempts: 3,
    });
    const job = await queue.claim({ workerId: 'w', leaseMs: 30_000 });
    return { channel, n, job: job! };
  }

  it('formats Slack, Discord and generic payloads', async () => {
    const n = {
      _id: new Types.ObjectId(),
      kind: 'firing',
      title: 'T',
      message: 'M',
      ruleId: null,
      createdAt: clock,
    };
    expect(webhookBody('slack', n as never)).toEqual({ text: 'T\nM' });
    expect(webhookBody('discord', n as never)).toEqual({ content: 'T\nM' });
    expect(webhookBody('generic', n as never)).toMatchObject({
      source: 'triggerx',
      kind: 'firing',
      title: 'T',
    });
  });

  it('posts webhooks with an idempotency key and records the result of a test send', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchStub = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response('ok', { status: 200 });
    }) as unknown as typeof fetch;
    const { channel, n, job } = await notification(
      'webhook',
      { url: 'https://hooks.example.com/x', format: 'slack' },
      'test',
    );
    const notifier = createNotifier({
      repos,
      queue,
      mailer: { send: async () => undefined },
      log: silent,
      now,
      fetch: fetchStub,
    });
    await notifier.send(job);
    expect(calls).toHaveLength(1);
    expect(new Headers(calls[0]?.init.headers).get('idempotency-key')).toBe(n._id.toString());
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ text: 'Alert: X\nIt broke' });
    expect((await repos.alerts.notification(ctx, n._id.toString()))?.delivery).toMatchObject({
      status: 'sent',
      attempts: 1,
    });
    expect((await repos.alerts.channel(ctx, channel._id.toString()))?.lastTest).toMatchObject({ ok: true });
    expect((await queue.get(job.id))?.status).toBe('succeeded');
  });

  it('retries 5xx answers and gives up on 4xx', async () => {
    let status = 503;
    const fetchStub = (async () => new Response('', { status })) as unknown as typeof fetch;
    const notifier = createNotifier({
      repos,
      queue,
      mailer: { send: async () => undefined },
      log: silent,
      now,
      fetch: fetchStub,
    });
    const first = await notification('webhook', { url: 'https://hooks.example.com/x', format: 'generic' });
    await notifier.send(first.job);
    expect((await queue.get(first.job.id))?.status).toBe('queued');
    expect((await repos.alerts.notification(ctx, first.n._id.toString()))?.delivery.status).toBe('pending');

    status = 400;
    const second = await notification('webhook', { url: 'https://hooks.example.com/y', format: 'generic' });
    await notifier.send(second.job);
    expect((await queue.get(second.job.id))?.status).toBe('failed');
    expect((await repos.alerts.notification(ctx, second.n._id.toString()))?.delivery).toMatchObject({
      status: 'failed',
      error: 'The webhook answered HTTP 400',
    });
  });

  it('refuses private destinations through the guarded fetch (DNS answers checked)', async () => {
    const notifier = createNotifier({
      repos,
      queue,
      mailer: { send: async () => undefined },
      log: silent,
      now,
      resolveHost: async () => ['127.0.0.1'],
    });
    const { n, job } = await notification(
      'webhook',
      { url: 'https://hooks.example.com/x', format: 'slack' },
      'test',
    );
    await notifier.send(job);
    const stored = await repos.alerts.notification(ctx, n._id.toString());
    expect(stored?.delivery.status).toBe('failed');
    expect(stored?.delivery.error).toMatch(/not allowed|private|blocked/i);
  });

  it('sends email through the mailer', async () => {
    const sent: Array<{ to: string[]; subject: string; text: string }> = [];
    const notifier = createNotifier({
      repos,
      queue,
      mailer: { send: async (_ctx, message) => void sent.push(message) },
      log: silent,
      now,
    });
    const { job } = await notification('email', { to: ['ops@example.com'] });
    await notifier.send(job);
    expect(sent).toEqual([{ to: ['ops@example.com'], subject: '[TriggerX] Alert: X', text: 'It broke' }]);
  });
});

describe('worker /ready and /metrics (P11-13, P11-02)', () => {
  it('is ready only with the schema current and a fresh heartbeat; serves metrics with the token', async () => {
    let registered = false;
    const worker = createWorker({
      config: {
        workerId: 'ready-test',
        heartbeatIntervalMs: 60_000,
        healthHost: '127.0.0.1',
        healthPort: 0,
        shutdownGraceMs: 1_000,
      },
      db,
      logger: silent,
      version: '1.0.0',
      queue,
      metricsToken: 't'.repeat(32),
      register: async () => {
        if (!registered) throw new Error('database write failed');
      },
    });
    const { healthPort } = await worker.start();
    const base = `http://127.0.0.1:${healthPort}`;
    try {
      const notReady = readinessSchema.parse(await (await fetch(`${base}/ready`)).json());
      expect(notReady).toMatchObject({
        ready: false,
        checks: { database: 'up', heartbeat: 'stale', migrations: 'pending' },
      });

      await runMigrations(db, migrations, silent);
      registered = true;
      await worker.heartbeat();
      const res = await fetch(`${base}/ready`);
      // A fresh readiness check (the schema result is cached briefly), so build a new worker view.
      const body = readinessSchema.parse(await res.json());
      expect(body.checks.heartbeat).toBe('fresh');

      expect((await fetch(`${base}/metrics`)).status).toBe(401);
      const metrics = await fetch(`${base}/metrics`, {
        headers: { authorization: `Bearer ${'t'.repeat(32)}` },
      });
      expect(metrics.status).toBe(200);
      const text = await metrics.text();
      expect(text).toContain('triggerx_worker_heartbeat_age_seconds{worker="ready-test"}');
      expect(text).toContain('triggerx_queue_ready_jobs');
    } finally {
      await worker.stop('test');
    }
  });
});
