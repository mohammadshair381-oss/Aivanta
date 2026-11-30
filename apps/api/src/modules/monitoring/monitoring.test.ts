// Phase 11: the monitoring overview and dashboard (P11-01), alert rules, channels and the
// notification center (P11-03/04), the audit log (P11-05), /metrics (P11-02) and /ready (P11-13).
import { migrations, runMigrations } from '@triggerx/db';
import { createMongoJobQueue } from '@triggerx/queue';
import type { Db } from 'mongodb';
import type { TestDatabase } from '@triggerx/db/testing';
import {
  alertRuleSchema,
  apiRoutes,
  auditPageSchema,
  channelSchema,
  dashboardSummarySchema,
  monitoringOverviewSchema,
  notificationListSchema,
  readinessSchema,
} from '@triggerx/shared';
import { Types } from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import {
  addMember,
  bootstrapAdmin,
  buildTestApp,
  clearDatabase,
  openTestDatabase,
  silentLogger,
} from '../../test-helpers';
import type { AppDependencies } from '../../app';
import { csvCell } from './audit-log.service';

let db: TestDatabase;
beforeAll(async () => {
  db = await openTestDatabase(inject('mongoUri'), 'api_monitoring');
});
afterAll(async () => {
  await db.dropAndClose();
});
beforeEach(async () => {
  await clearDatabase(db);
});

const NOW = new Date('2026-11-30T12:00:00Z');
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000);

async function workspaceId() {
  const ws = await db.connection.collection('workspaces').findOne({});
  return ws?._id as Types.ObjectId;
}

async function insertRun(
  ws: Types.ObjectId,
  fields: {
    status: string;
    createdAt: Date;
    durationMs?: number;
    costMicroUsd?: number;
    triggerId?: Types.ObjectId | null;
    triggerName?: string;
    model?: string;
    provider?: { connectionId: Types.ObjectId; name: string; type: string } | null;
  },
) {
  const id = new Types.ObjectId();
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
    chainDepth: 0,
    parentRunId: null,
    input: {},
    context: {},
    scheduledFor: null,
    retry: {},
    timeoutSeconds: 60,
    concurrencyPolicy: 'allow',
    outputActions: [],
    createdBy: null,
    startedAt: fields.createdAt,
    finishedAt: fields.durationMs ? new Date(fields.createdAt.getTime() + fields.durationMs) : null,
    durationMs: fields.durationMs ?? null,
    inputTokens: 100,
    outputTokens: 50,
    costMicroUsd: fields.costMicroUsd ?? 0,
    error: null,
    deadLettered: false,
    model: fields.model ?? null,
    provider: fields.provider ?? null,
    history: [],
    createdAt: fields.createdAt,
    updatedAt: fields.createdAt,
  });
  return id;
}

describe('monitoring overview and dashboard (P11-01)', () => {
  it('aggregates runs, cost, failing triggers, queue, workers and scheduler for a range', async () => {
    const queue = createMongoJobQueue(db.connection.db as unknown as Db, {
      changeStreams: false,
      now: () => NOW,
    });
    const { app } = await buildTestApp(db, { now: () => NOW, queue });
    const admin = await bootstrapAdmin(app);
    const ws = await workspaceId();
    const trigger = new Types.ObjectId();
    const provider = { connectionId: new Types.ObjectId(), name: 'OpenAI prod', type: 'openai' };
    for (let i = 0; i < 6; i++) {
      await insertRun(ws, {
        status: 'succeeded',
        createdAt: minutesAgo(10 + i),
        durationMs: 1000 * (i + 1),
        costMicroUsd: 1_500,
        model: 'gpt-x',
        provider,
      });
    }
    await insertRun(ws, {
      status: 'failed',
      createdAt: minutesAgo(20),
      triggerId: trigger,
      triggerName: 'Nightly',
      durationMs: 500,
    });
    await insertRun(ws, {
      status: 'timed_out',
      createdAt: minutesAgo(25),
      triggerId: trigger,
      triggerName: 'Nightly',
      durationMs: 500,
    });
    await insertRun(ws, { status: 'succeeded', createdAt: minutesAgo(60 * 30) }); // outside 24 h
    await db.connection.collection('runAttempts').insertOne({
      workspaceId: ws,
      runId: new Types.ObjectId(),
      number: 2,
      workerId: 'w',
      leaseToken: 't',
      status: 'succeeded',
      recovered: true,
      startedAt: minutesAgo(5),
    });
    await queue.enqueue({
      id: 'q1',
      workspaceId: ws.toString(),
      type: 'run',
      maxAttempts: 1,
      availableAt: minutesAgo(3),
    });
    await db.connection.collection('workers').insertOne({
      _id: 'worker-a' as unknown as Types.ObjectId,
      hostname: 'box',
      pid: 1,
      version: '1.0.0',
      startedAt: minutesAgo(60),
      lastHeartbeatAt: minutesAgo(5),
      activeJobs: 0,
      rssMb: 120,
      status: 'running',
      expiresAt: new Date(NOW.getTime() + 60_000),
    });
    await db.connection.collection('schedulerState').insertOne({
      _id: 'scheduler' as unknown as Types.ObjectId,
      leaderId: 'worker-a',
      token: 1,
      lastTickAt: new Date(NOW.getTime() - 2_000),
      lagMs: 120,
      runsCreated: 3,
      misfires: 0,
      updatedAt: NOW,
    });

    const res = await admin.get(`${apiRoutes.monitoring}?range=24h`);
    expect(res.status).toBe(200);
    const o = monitoringOverviewSchema.parse(res.body);
    expect(o.totals).toMatchObject({
      runs: 8,
      succeeded: 6,
      failed: 2,
      reExecutions: 1,
      costMicroUsd: 9_000,
    });
    expect(o.totals.successRate).toBeCloseTo(0.75);
    expect(o.totals.p50DurationMs).toBeGreaterThan(0);
    expect(o.totals.p95DurationMs).toBeGreaterThanOrEqual(o.totals.p50DurationMs as number);
    expect(o.series.reduce((n, s) => n + s.counts.succeeded + s.counts.failed + s.counts.timed_out, 0)).toBe(
      8,
    );
    expect(o.costByProvider[0]).toMatchObject({
      label: 'OpenAI prod',
      type: 'openai',
      costMicroUsd: 9_000,
      runs: 6,
    });
    expect(o.costByModel[0]).toMatchObject({ label: 'gpt-x', runs: 6 });
    expect(o.topFailingTriggers).toEqual([
      { triggerId: trigger.toString(), name: 'Nightly', failed: 2, total: 2 },
    ]);
    expect(o.queue).toMatchObject({ depth: 1, running: 0, deadLettered: 0 });
    expect(o.queue.oldestAgeSeconds).toBeCloseTo(180, 0);
    expect(o.workers).toEqual([expect.objectContaining({ id: 'worker-a', status: 'offline' })]);
    expect(o.scheduler).toMatchObject({ leaderId: 'worker-a', healthy: true, lagMs: 120 });

    const hour = monitoringOverviewSchema.parse((await admin.get(`${apiRoutes.monitoring}?range=1h`)).body);
    expect(hour.totals.runs).toBe(8);
    const month = monitoringOverviewSchema.parse((await admin.get(`${apiRoutes.monitoring}?range=30d`)).body);
    expect(month.totals.runs).toBe(9);
    expect((await admin.get(`${apiRoutes.monitoring}?range=2y`)).status).toBe(400);

    const dash = dashboardSummarySchema.parse((await admin.get(apiRoutes.dashboard)).body);
    expect(dash.stats).toMatchObject({ runs24h: 8, failedRuns24h: 2, costTodayMicroUsd: 9_000 });
    expect(dash.recentRuns.length).toBeGreaterThan(0);
  });

  it('is readable by viewers and scoped to the workspace', async () => {
    const { app } = await buildTestApp(db, { now: () => NOW });
    const admin = await bootstrapAdmin(app);
    const viewer = await addMember(app, admin, 'viewer');
    await insertRun(new Types.ObjectId(), { status: 'failed', createdAt: minutesAgo(5) });
    const o = monitoringOverviewSchema.parse((await viewer.get(apiRoutes.monitoring)).body);
    expect(o.totals.runs).toBe(0);
    expect(o.totals.successRate).toBeNull();
  });
});

describe('alert rules, channels and notifications (P11-03, P11-04)', () => {
  it('manages rules and channels; only admins may change them', async () => {
    const { app } = await buildTestApp(db, { resolveHost: async () => ['93.184.216.34'] });
    const admin = await bootstrapAdmin(app);
    const editor = await addMember(app, admin, 'editor');

    const channel = channelSchema.parse(
      (
        await admin.write('post', apiRoutes.alertChannels, {
          name: 'Ops Slack',
          config: { type: 'webhook', url: 'https://hooks.example.com/x', format: 'slack' },
          enabled: true,
        })
      ).body,
    );
    const rule = await admin.write('post', apiRoutes.alertRules, {
      name: 'Too many failures',
      params: { type: 'failure_rate', percent: 50, windowMinutes: 60, minRuns: 5 },
      channelIds: [channel.id],
      enabled: true,
    });
    expect(rule.status).toBe(201);
    expect(alertRuleSchema.parse(rule.body)).toMatchObject({ state: 'ok', channelIds: [channel.id] });

    const unknownChannel = await admin.write('post', apiRoutes.alertRules, {
      name: 'x',
      params: { type: 'worker_offline', minutes: 5 },
      channelIds: [new Types.ObjectId().toString()],
      enabled: true,
    });
    expect(unknownChannel.status).toBe(400);
    expect(
      (
        await editor.write('post', apiRoutes.alertRules, {
          name: 'x',
          params: { type: 'worker_offline', minutes: 5 },
          channelIds: [],
          enabled: true,
        })
      ).status,
    ).toBe(403);
    expect((await editor.get(apiRoutes.alertRules)).status).toBe(200);
    expect((await editor.get(apiRoutes.alertChannels)).status).toBe(403);

    // Deleting a channel removes it from every rule.
    expect((await admin.write('delete', apiRoutes.alertChannel(channel.id))).status).toBe(204);
    const rules = (await admin.get(apiRoutes.alertRules)).body.items as Array<{ channelIds: string[] }>;
    expect(rules[0]?.channelIds).toEqual([]);
  });

  it('refuses webhook channels that point at private or metadata addresses', async () => {
    const { app } = await buildTestApp(db, { resolveHost: async () => ['169.254.169.254'] });
    const admin = await bootstrapAdmin(app);
    const res = await admin.write('post', apiRoutes.alertChannels, {
      name: 'Bad',
      config: { type: 'webhook', url: 'http://metadata.example/', format: 'generic' },
      enabled: true,
    });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body.error.details)).toMatch(/config\.url/);
  });

  it('tests channels: in-app at once, external ones only as a queued job', async () => {
    const { app, queue } = await buildTestApp(db, { resolveHost: async () => ['93.184.216.34'] });
    const admin = await bootstrapAdmin(app);
    const inApp = channelSchema.parse(
      (
        await admin.write('post', apiRoutes.alertChannels, {
          name: 'Bell',
          config: { type: 'in_app' },
          enabled: true,
        })
      ).body,
    );
    const tested = channelSchema.parse(
      (await admin.write('post', apiRoutes.alertChannelTest(inApp.id))).body,
    );
    expect(tested.lastTest).toMatchObject({ ok: true });
    const inbox = notificationListSchema.parse((await admin.get(apiRoutes.notifications)).body);
    expect(inbox.unread).toBe(1);
    expect(inbox.items[0]).toMatchObject({ kind: 'test', read: false });

    const email = channelSchema.parse(
      (
        await admin.write('post', apiRoutes.alertChannels, {
          name: 'On-call',
          config: { type: 'email', to: ['oncall@example.com'] },
          enabled: true,
        })
      ).body,
    );
    expect((await queue.stats()).byStatus.queued).toBe(0);
    await admin.write('post', apiRoutes.alertChannelTest(email.id));
    const stats = await queue.stats();
    expect(stats.byStatus.queued).toBe(1);
    // External test notifications never show up in the in-app inbox.
    expect(notificationListSchema.parse((await admin.get(apiRoutes.notifications)).body).items).toHaveLength(
      1,
    );

    const read = notificationListSchema.parse(
      (await admin.write('post', apiRoutes.notificationsRead, { ids: 'all' })).body,
    );
    expect(read.unread).toBe(0);
  });
});

describe('audit log (P11-05)', () => {
  it('filters by actor, action, resource and date and exports CSV (admins only)', async () => {
    const { app } = await buildTestApp(db);
    const admin = await bootstrapAdmin(app);
    const viewer = await addMember(app, admin, 'viewer', 'vee@example.com');
    await admin.write('put', apiRoutes.securitySettings, { require2fa: false });

    const all = auditPageSchema.parse((await admin.get(apiRoutes.audit)).body);
    expect(all.total).toBeGreaterThanOrEqual(3);
    expect(all.items[0]?.actor?.email).toBe('admin@example.com');

    const settings = auditPageSchema.parse((await admin.get(`${apiRoutes.audit}?action=settings.`)).body);
    expect(settings.items.map((e) => e.action)).toEqual(['settings.security_update']);
    const users = auditPageSchema.parse((await admin.get(`${apiRoutes.audit}?resource=user`)).body);
    expect(users.items.every((e) => e.resource === 'user')).toBe(true);
    const actorId = all.items[0]?.actor?.id as string;
    const byActor = auditPageSchema.parse((await admin.get(`${apiRoutes.audit}?actor=${actorId}`)).body);
    expect(byActor.items.every((e) => e.actor?.id === actorId)).toBe(true);
    const future = auditPageSchema.parse(
      (await admin.get(`${apiRoutes.audit}?from=${encodeURIComponent('2999-01-01T00:00:00Z')}`)).body,
    );
    expect(future.total).toBe(0);
    // A regex in the action filter is matched literally.
    expect(auditPageSchema.parse((await admin.get(`${apiRoutes.audit}?action=.*`)).body).total).toBe(0);

    const csv = await admin.get(`${apiRoutes.auditExport}?action=settings.`);
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    const lines = csv.text.trim().split('\r\n');
    expect(lines[0]).toBe('time,actor_email,actor_name,action,outcome,resource,resource_id,ip,details');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('settings.security_update');

    expect((await viewer.get(apiRoutes.audit)).status).toBe(403);
    expect((await viewer.get(apiRoutes.auditExport)).status).toBe(403);
  });

  it('neutralises spreadsheet formulas and quotes CSV cells', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('plain')).toBe('plain');
  });
});

describe('/metrics (P11-02) and /ready (P11-13)', () => {
  it('serves Prometheus metrics to loopback callers or with the token only', async () => {
    const { app } = await buildTestApp(db);
    await request(app).get('/health');
    const local = await request(app).get('/metrics');
    expect(local.status).toBe(200);
    expect(local.headers['content-type']).toMatch(/text\/plain; version=0.0.4/);
    expect(local.text).toMatch(
      /triggerx_http_requests_total\{method="GET",route="\/health",status="(200|503)"\} 1/,
    );
    expect(local.text).toContain('triggerx_queue_ready_jobs');
    expect(local.text).toContain('triggerx_process_resident_memory_bytes');

    const token = 'm'.repeat(32);
    const guarded = (await buildTestApp(db, { config: { metricsToken: token } })).app;
    expect((await request(guarded).get('/metrics')).status).toBe(401);
    expect((await request(guarded).get('/metrics').set('authorization', `Bearer ${token}`)).status).toBe(200);
    // Behind a proxy every caller looks local, so no token means no metrics.
    const proxied = (await buildTestApp(db, { config: { trustProxyHops: 1 } })).app;
    expect((await request(proxied).get('/metrics')).status).toBe(404);
  });

  it('reports readiness: database, migrations and indexes', async () => {
    const { app } = await buildTestApp(db);
    const pending = await request(app).get('/ready');
    expect(pending.status).toBe(503);
    expect(readinessSchema.parse(pending.body).checks).toMatchObject({
      database: 'up',
      migrations: 'pending',
    });

    await runMigrations(db, migrations, silentLogger);
    const ready = await request((await buildTestApp(db)).app).get('/ready');
    expect(ready.status).toBe(200);
    expect(readinessSchema.parse(ready.body)).toMatchObject({
      service: 'api',
      ready: true,
      checks: { database: 'up', migrations: 'current', indexes: 'in_sync' },
    });

    const down = await buildTestApp(db, {
      db: { isConnected: () => false, ping: async () => ({ ok: 1 }) } as unknown as AppDependencies['db'],
    });
    const res = await request(down.app).get('/ready');
    expect(res.status).toBe(503);
    expect(res.body.checks.database).toBe('down');
  });
});
