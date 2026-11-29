import type { TestDatabase } from '@triggerx/db/testing';
import { type RunDetail, type TriggerDetail, apiRoutes } from '@triggerx/shared';
import type { Express } from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import {
  type TestClient,
  addMember,
  bootstrapAdmin,
  buildTestApp,
  clearDatabase,
  openTestDatabase,
} from '../../test-helpers';
import { createPrompt, createTrigger, fakeDns, triggerBody, webhookTrigger } from './trigger-test-helpers';

let db: TestDatabase;
let app: Express;
let repos: Awaited<ReturnType<typeof buildTestApp>>['repos'];
let admin: TestClient;
let promptId: string;
const NOW = new Date('2099-03-01T10:00:00Z'); // a Sunday

const UPSTREAM = { topic: { source: 'template' as const, template: '{{ upstream.output }}' } };

const issuesOf = (body: { error?: { details?: Array<{ path: string; message: string }> } }) =>
  (body.error?.details ?? []).map((d) => `${d.path}: ${d.message}`);

beforeAll(async () => {
  db = await openTestDatabase(inject('mongoUri'), 'api_triggers');
});

afterAll(async () => {
  await db.dropAndClose();
});

beforeEach(async () => {
  await clearDatabase(db);
  ({ app, repos } = await buildTestApp(db, { now: () => NOW, resolveHost: fakeDns }));
  admin = await bootstrapAdmin(app);
  promptId = (await createPrompt(admin)).id;
});

describe('trigger types (P6-02)', () => {
  it('creates manual, schedule, webhook and event triggers', async () => {
    const manual = await createTrigger(admin, triggerBody(promptId));
    expect(manual).toMatchObject({
      type: 'manual',
      enabled: true,
      schedule: null,
      webhook: null,
      nextFireAt: null,
    });
    expect(manual.target).toMatchObject({
      type: 'prompt',
      name: 'Digest',
      versionPolicy: 'latest',
      version: null,
    });
    expect(manual.retry).toEqual({
      maxAttempts: 3,
      backoff: 'exponential',
      initialDelaySeconds: 30,
      maxDelaySeconds: 600,
    });
    expect(manual.outputActions).toEqual([{ type: 'store' }]);

    const schedule = await createTrigger(
      admin,
      triggerBody(promptId, {
        name: 'Weekdays',
        type: 'schedule',
        schedule: {
          kind: 'cron',
          cron: '0 9 * * 1-5',
          timezone: 'Europe/Berlin',
          startAt: null,
          endAt: null,
          maxRuns: null,
        },
        inputMapping: { topic: { source: 'template', template: 'News for {{ trigger.name }}' } },
      }),
    );
    expect(schedule.scheduleDescription).toBe('At 09:00, Monday through Friday (Europe/Berlin)');
    expect(schedule.nextFireAt).toBe('2099-03-02T08:00:00.000Z');

    const webhook = await createTrigger(admin, webhookTrigger(promptId));
    expect(webhook.webhook?.url).toMatch(/^http:\/\/localhost:4000\/hooks\/[A-Za-z0-9_-]{43}$/);
    expect(webhook.webhook?.requireSignature).toBe(false);

    const event = await createTrigger(
      admin,
      triggerBody(promptId, {
        name: 'After inbox',
        type: 'event',
        event: { sourceTriggerId: webhook.id, on: 'success' },
        inputMapping: { topic: { source: 'template', template: '{{ upstream.output }}' } },
      }),
    );
    expect(event.event).toEqual({ sourceTriggerId: webhook.id, on: 'success', sourceTriggerName: 'Inbox' });

    const list = await admin.get(`${apiRoutes.triggers}?type=webhook`);
    expect(list.body.items.map((t: { name: string }) => t.name)).toEqual(['Inbox']);
  });

  it('rejects invalid schedules and type mismatches (P6-04)', async () => {
    const schedule = (s: object) =>
      triggerBody(promptId, {
        type: 'schedule',
        schedule: s as never,
        inputMapping: { topic: { source: 'static', value: 'x' } },
      });
    const fast = await admin.write(
      'post',
      apiRoutes.triggers,
      schedule({
        kind: 'interval',
        intervalSeconds: 10,
        timezone: 'UTC',
        startAt: null,
        endAt: null,
        maxRuns: null,
      }),
    );
    expect(issuesOf(fast.body)).toEqual([
      'body.schedule.intervalSeconds: The interval must be at least 30 seconds',
    ]);
    const past = await admin.write(
      'post',
      apiRoutes.triggers,
      schedule({ kind: 'once', runAt: '2099-02-01T00:00:00.000Z', timezone: 'UTC' }),
    );
    expect(issuesOf(past.body)).toEqual(['body.schedule.runAt: The date and time must be in the future']);
    const cron = await admin.write(
      'post',
      apiRoutes.triggers,
      schedule({
        kind: 'cron',
        cron: '99 * * * *',
        timezone: 'UTC',
        startAt: null,
        endAt: null,
        maxRuns: null,
      }),
    );
    expect(issuesOf(cron.body)[0]).toMatch(/body.schedule.cron: Invalid cron/);
    const zone = await admin.write(
      'post',
      apiRoutes.triggers,
      schedule({
        kind: 'cron',
        cron: '0 9 * * *',
        timezone: 'Mars/Base',
        startAt: null,
        endAt: null,
        maxRuns: null,
      }),
    );
    expect(issuesOf(zone.body)).toEqual(['body.schedule.timezone: Choose a valid IANA timezone']);
    const missing = await admin.write(
      'post',
      apiRoutes.triggers,
      triggerBody(promptId, { type: 'schedule' }),
    );
    expect(issuesOf(missing.body)).toEqual([
      'body.schedule: schedule settings are required for this trigger type',
    ]);
  });

  it('previews schedules without saving (P6-04)', async () => {
    const res = await admin.write('post', apiRoutes.triggerSchedulePreview, {
      schedule: {
        kind: 'cron',
        cron: '30 8 * * *',
        timezone: 'Asia/Tokyo',
        startAt: null,
        endAt: null,
        maxRuns: null,
      },
    });
    expect(res.body.description).toBe('At 08:30 (Asia/Tokyo)');
    expect(res.body.nextFireTimes).toHaveLength(10);
    expect(res.body.nextFireTimes[0]).toBe('2099-03-01T23:30:00.000Z');
    expect(res.body.issues).toEqual([]);
    const bad = await admin.write('post', apiRoutes.triggerSchedulePreview, {
      schedule: {
        kind: 'interval',
        intervalSeconds: 5,
        timezone: 'UTC',
        startAt: null,
        endAt: null,
        maxRuns: null,
      },
    });
    expect(bad.body).toMatchObject({ nextFireTimes: [], issues: [{ field: 'intervalSeconds' }] });
  });
});

describe('targets and input mapping (P6-03, P6-05)', () => {
  it('validates targets, pinned versions and mappings against the prompt variables', async () => {
    const browser = await admin.write(
      'post',
      apiRoutes.triggers,
      triggerBody(promptId, {
        target: { type: 'browser_task', id: promptId, versionPolicy: 'latest', version: null },
      }),
    );
    // Browser tasks are valid targets since Phase 9, but the ID must be one.
    expect(issuesOf(browser.body)).toEqual(['body.target.id: The browser task was not found']);
    const workflow = await admin.write(
      'post',
      apiRoutes.triggers,
      triggerBody(promptId, {
        target: { type: 'workflow', id: promptId, versionPolicy: 'latest', version: null },
      }),
    );
    expect(issuesOf(workflow.body)).toEqual([
      'body.target.type: Workflow targets become available in a later version',
    ]);
    const pinned = await admin.write(
      'post',
      apiRoutes.triggers,
      triggerBody(promptId, {
        target: { type: 'prompt', id: promptId, versionPolicy: 'pinned', version: 9 },
      }),
    );
    expect(issuesOf(pinned.body)).toEqual([
      expect.stringMatching(/^body\.target\.version: Version 9 of ".+" does not exist$/),
    ]);
    const mapping = await admin.write(
      'post',
      apiRoutes.triggers,
      webhookTrigger(promptId, {
        inputMapping: {
          topic: { source: 'template', template: '{{ upstream.output }}' },
          count: { source: 'static', value: 'lots' },
          ghost: { source: 'static', value: 1 },
        },
      }),
    );
    expect(issuesOf(mapping.body)).toEqual([
      'body.inputMapping.topic: topic: {{ upstream.output }} is not available for webhook triggers (use payload.* or trigger.*)',
      'body.inputMapping.count: count must be a number',
      'body.inputMapping.ghost: "ghost" is not a variable of the target',
    ]);
    const unmapped = await admin.write(
      'post',
      apiRoutes.triggers,
      webhookTrigger(promptId, { inputMapping: {} }),
    );
    expect(issuesOf(unmapped.body)).toEqual([
      'body.inputMapping.topic: topic is required: map it to a value',
    ]);
    const ok = await admin.write(
      'post',
      apiRoutes.triggers,
      triggerBody(promptId, {
        target: { type: 'prompt', id: promptId, versionPolicy: 'pinned', version: 1 },
      }),
    );
    expect(ok.body.target).toMatchObject({ versionPolicy: 'pinned', version: 1 });
  });
});

describe('output actions and chains (P6-07, P6-10)', () => {
  it('validates outbound webhooks', async () => {
    const res = await admin.write(
      'post',
      apiRoutes.triggers,
      triggerBody(promptId, {
        outputActions: [
          {
            type: 'webhook',
            url: 'http://internal.example.com/x',
            headers: { Host: 'x' },
            bodyTemplate: '{{ secrets.key }}',
          },
          { type: 'webhook', url: 'ftp://hooks.example.com', headers: {}, bodyTemplate: null },
        ],
      }),
    );
    expect(res.status).toBe(400);
    const issues = issuesOf(res.body);
    expect(issues).toContain('body.outputActions.0.headers: The Host header cannot be set');
    expect(issues).toContain(
      'body.outputActions.0.bodyTemplate: {{ secrets.key }}: use output, run.* or trigger.*',
    );
    expect(issues.some((i) => i.startsWith('body.outputActions.0.url:') && /private/.test(i))).toBe(true);
    expect(issues.some((i) => i.startsWith('body.outputActions.1.url:'))).toBe(true);
    const ok = await admin.write(
      'post',
      apiRoutes.triggers,
      triggerBody(promptId, {
        outputActions: [
          { type: 'store' },
          {
            type: 'webhook',
            url: 'https://hooks.example.com/in',
            headers: { 'X-Team': 'ops' },
            bodyTemplate: '{"text": {{ output | json }}}',
          },
        ],
      }),
    );
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
  });

  it('rejects configurations that would loop', async () => {
    const a = await createTrigger(admin, triggerBody(promptId, { name: 'A' }));
    const b = await createTrigger(
      admin,
      triggerBody(promptId, {
        name: 'B',
        type: 'event',
        event: { sourceTriggerId: a.id, on: 'success' },
        inputMapping: UPSTREAM,
      }),
    );
    const c = await createTrigger(
      admin,
      triggerBody(promptId, {
        name: 'C',
        type: 'event',
        event: { sourceTriggerId: b.id, on: 'completion' },
        inputMapping: UPSTREAM,
      }),
    );
    // A shortcut (A also chaining straight to C) is fine: nothing leads back to A.
    const shortcut = await admin.write(
      'put',
      apiRoutes.trigger(a.id),
      triggerBody(promptId, { name: 'A', outputActions: [{ type: 'chain', triggerId: c.id }] }),
    );
    expect(shortcut.status).toBe(200);
    // C chaining back to A closes the loop A → B → C → A.
    const loop = await admin.write(
      'put',
      apiRoutes.trigger(c.id),
      triggerBody(promptId, {
        name: 'C',
        type: 'event',
        event: { sourceTriggerId: b.id, on: 'completion' },
        inputMapping: UPSTREAM,
        outputActions: [{ type: 'chain', triggerId: a.id }],
      }),
    );
    expect(loop.status).toBe(400);
    expect(issuesOf(loop.body)).toEqual([
      'body.event.sourceTriggerId: This would make triggers fire each other in a loop: B → C → A → B',
    ]);
    // Undo the shortcut so A has no outgoing chain for the checks below.
    await admin.write('put', apiRoutes.trigger(a.id), triggerBody(promptId, { name: 'A' }));
    const self = await admin.write(
      'put',
      apiRoutes.trigger(b.id),
      triggerBody(promptId, {
        name: 'B',
        type: 'event',
        event: { sourceTriggerId: b.id, on: 'success' },
        inputMapping: UPSTREAM,
      }),
    );
    expect(issuesOf(self.body)[0]).toMatch(/loop: B → B/);
    const fine = await admin.write(
      'put',
      apiRoutes.trigger(c.id),
      triggerBody(promptId, {
        name: 'C',
        type: 'event',
        event: { sourceTriggerId: a.id, on: 'failure' },
        inputMapping: UPSTREAM,
      }),
    );
    expect(fine.status).toBe(200);
    // A trigger others depend on cannot be deleted.
    const blocked = await admin.write('delete', apiRoutes.trigger(a.id));
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.message).toMatch(/B, C|C, B/);
  });
});

describe('run now and lifecycle (P6-08, P6-09, P6-11)', () => {
  it('runs a trigger by hand with overrides and deduplicates by key', async () => {
    const trigger = await createTrigger(
      admin,
      triggerBody(promptId, { inputMapping: { topic: { source: 'static', value: 'AI news' } } }),
    );
    const first = await admin.write('post', apiRoutes.triggerRun(trigger.id), {
      input: { count: 5 },
      idempotencyKey: 'click-1',
    });
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({
      duplicate: false,
      run: { status: 'queued', source: 'manual', trigger: { name: 'Morning digest' } },
    });
    const again = await admin.write('post', apiRoutes.triggerRun(trigger.id), {
      input: { count: 5 },
      idempotencyKey: 'click-1',
    });
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ duplicate: true, run: { id: first.body.run.id } });

    const run = (await admin.get(apiRoutes.run(first.body.run.id))).body as RunDetail;
    expect(run.input).toEqual({ topic: 'AI news', count: 5 });
    expect(run).toMatchObject({
      target: { name: 'Digest', version: 1 },
      attempt: 0,
      maxAttempts: 3,
      chainDepth: 0,
    });
    const runs = await admin.get(`${apiRoutes.runs}?triggerId=${trigger.id}&status=queued`);
    expect(runs.body.total).toBe(1);
    const detail = (await admin.get(apiRoutes.trigger(trigger.id))).body as TriggerDetail;
    expect(detail).toMatchObject({ lastRunStatus: 'queued', lastFiredAt: NOW.toISOString() });
    expect(detail.recentRuns.map((r) => r.id)).toEqual([first.body.run.id]);
  });

  it('reports missing input instead of queueing a run', async () => {
    const trigger = await createTrigger(admin, triggerBody(promptId));
    const res = await admin.write('post', apiRoutes.triggerRun(trigger.id), {});
    expect(res.status).toBe(400);
    expect(issuesOf(res.body)).toEqual(['body.input.topic: topic is required']);
    expect((await admin.get(apiRoutes.runs)).body.total).toBe(0);
  });

  it('enables, duplicates and deletes, keeping run history and an audit trail', async () => {
    const trigger = await createTrigger(admin, webhookTrigger(promptId));
    const off = await admin.write('put', apiRoutes.triggerEnabled(trigger.id), { enabled: false });
    expect(off.body.enabled).toBe(false);
    const copy = await admin.write('post', apiRoutes.triggerDuplicate(trigger.id));
    expect(copy.status).toBe(201);
    expect(copy.body).toMatchObject({ name: 'Copy of Inbox', enabled: false });
    expect(copy.body.webhook.url).not.toBe(trigger.webhook?.url);
    const ran = await admin.write('post', apiRoutes.triggerRun(trigger.id), { input: { topic: 'kept' } });
    expect((await admin.write('delete', apiRoutes.trigger(trigger.id))).status).toBe(204);
    expect((await admin.get(apiRoutes.trigger(trigger.id))).status).toBe(404);
    const run = await admin.get(apiRoutes.run(ran.body.run.id));
    expect(run.body.trigger).toMatchObject({ id: trigger.id, name: 'Inbox' });
    const actions = (await repos.audit.list({ workspaceId: admin.me!.workspace.id })).map((e) => e.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'trigger.create',
        'trigger.disable',
        'trigger.duplicate',
        'trigger.run',
        'trigger.delete',
      ]),
    );
  });

  it('refuses to change a trigger’s type', async () => {
    const trigger = await createTrigger(admin, triggerBody(promptId));
    const res = await admin.write('put', apiRoutes.trigger(trigger.id), webhookTrigger(promptId));
    expect(issuesOf(res.body)).toEqual([
      'body.type: The trigger type cannot be changed; create a new trigger instead',
    ]);
  });
});

describe('permissions (P6-12)', () => {
  it('lets viewers read and nothing else', async () => {
    const trigger = await createTrigger(admin, webhookTrigger(promptId));
    const viewer = await addMember(app, admin, 'viewer');
    expect((await viewer.get(apiRoutes.trigger(trigger.id))).status).toBe(200);
    expect((await viewer.get(apiRoutes.runs)).status).toBe(200);
    for (const [method, path, body] of [
      ['post', apiRoutes.triggers, triggerBody(promptId)],
      ['put', apiRoutes.trigger(trigger.id), webhookTrigger(promptId)],
      ['put', apiRoutes.triggerEnabled(trigger.id), { enabled: false }],
      ['post', apiRoutes.triggerRun(trigger.id), {}],
      ['post', apiRoutes.triggerDuplicate(trigger.id), undefined],
      ['post', apiRoutes.triggerWebhookRotate(trigger.id), { part: 'secret' }],
      ['delete', apiRoutes.trigger(trigger.id), undefined],
    ] as const) {
      expect((await viewer.write(method, path, body)).status, `${method} ${path}`).toBe(403);
    }
    expect((await viewer.get(apiRoutes.triggerWebhook(trigger.id))).status).toBe(403);
  });
});
