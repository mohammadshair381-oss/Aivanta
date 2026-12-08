// Saved tasks (ADR-044, increment 2): save a confirmed plan, run it now or on the schedule the
// instruction states, pause, resume and delete it. Saving makes no AI call (the adapter throws).
import type { TestDatabase } from '@aivanta/db/testing';
import type { ProviderAdapter } from '@aivanta/providers';
import { type TaskDetail, type TaskPlan, type TaskSummary, apiRoutes } from '@aivanta/shared';
import type { Express } from 'express';
import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import {
  type TestClient,
  addMember,
  bootstrapAdmin,
  buildTestApp,
  clearDatabase,
  openTestDatabase,
} from '../../test-helpers';
import { fakeDns } from '../triggers/trigger-test-helpers';

// Far in the future: the test client checks the session cookie's expiry against the real clock.
const NOW = new Date('2099-12-05T06:00:00Z'); // a Saturday
let db: TestDatabase;
let app: Express;
let admin: TestClient;
let editor: TestClient;
let viewer: TestClient;
let connectionId: string;

const noAiCalls = (): ProviderAdapter => {
  throw new Error('saving a task must not call the AI');
};

const plan = (overrides: Partial<TaskPlan> = {}): TaskPlan => ({
  summary: 'Write a short motivational quote.',
  engine: 'answer',
  steps: ['Write one quote of at most 20 words'],
  constraints: ['No hashtags'],
  timing_kind: 'none',
  timing_phrase: '',
  timing_weekdays: [],
  timing_time: '',
  timing_interval_seconds: 0,
  timing_cron: '',
  timing_run_at: '',
  verification: [],
  clarification: '',
  ...overrides,
});

const weekly = (): Partial<TaskPlan> => ({
  timing_kind: 'weekly',
  timing_phrase: 'Every weekday at 9am',
  timing_weekdays: [1, 2, 3, 4, 5],
  timing_time: '09:00',
});

/** Raw collections: the test reads documents across the workspace guard on purpose. */
const raw = (name: string) => db.connection.collection(name);
const oid = (id: unknown) => new Types.ObjectId(String(id));

const task = (overrides: Record<string, unknown> = {}) => ({
  name: 'Daily quote',
  instruction: 'Write a short motivational quote about {{ focus }} and persistence',
  target: { kind: 'show_me' },
  plan: plan(),
  ...overrides,
});

beforeAll(async () => {
  db = await openTestDatabase(inject('mongoUri'), 'api_tasks');
});
afterAll(async () => {
  await db.dropAndClose();
});
beforeEach(async () => {
  await clearDatabase(db);
  ({ app } = await buildTestApp(db, {
    now: () => NOW,
    resolveHost: fakeDns,
    createProviderAdapter: noAiCalls,
  }));
  admin = await bootstrapAdmin(app);
  editor = await addMember(app, admin, 'editor');
  viewer = await addMember(app, admin, 'viewer');
  const res = await admin.write('post', apiRoutes.providers, {
    name: 'Gemini API',
    type: 'openai',
    apiKey: 'key-A',
    defaultModel: 'gpt-test',
  });
  connectionId = (res.body as { id: string }).id;
});

describe('saving and running tasks (increment 2)', () => {
  it('runs a task with no timing once, now, through a hidden prompt the task owns', async () => {
    const res = await editor.write('post', apiRoutes.tasks, task());
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const saved = res.body as TaskDetail;
    expect(saved).toMatchObject({
      name: 'Daily quote',
      engine: 'answer',
      planned: true,
      status: 'active',
      targetLabel: 'Shows the result in Aivanta',
      timing: { kind: 'now' },
      nextRunAt: null,
      target: { kind: 'show_me' },
      connection: { id: connectionId, name: 'Gemini API', model: 'gpt-test' },
    });
    expect(saved.recentRuns).toHaveLength(1);
    expect(saved.recentRuns[0]!.status).toBe('queued');

    // The prompt it runs is the task's own: not in the prompt library, not editable there.
    const automation = await raw('automations').findOne({ _id: oid(saved.id) });
    const promptId = automation!.managedPromptId!.toString();
    const prompt = await raw('prompts').findOne({ _id: oid(promptId) });
    expect(prompt).toMatchObject({ managedBy: automation!._id, settings: { model: 'gpt-test' } });
    // The user's "{{ focus }}" is text, not a template variable.
    expect(prompt!.template).toContain('\\{{ focus }}');
    expect(prompt!.systemPrompt).toContain('No hashtags');
    const library = await admin.get(apiRoutes.prompts);
    expect((library.body as { items: unknown[] }).items).toHaveLength(0);
    expect((await admin.write('post', apiRoutes.promptArchive(promptId), {})).status).toBe(409);

    // Its trigger is changed only through the task.
    const trigger = await raw('triggers').findOne({ _id: automation!.triggerId });
    expect(trigger).toMatchObject({ managed: true, type: 'manual', outputActions: [{ type: 'store' }] });
    expect((await admin.write('delete', apiRoutes.trigger(trigger!._id.toString()))).status).toBe(409);
    // Nor switched on or off there: the task's own pause and resume decide.
    const toggle = await admin.write('put', apiRoutes.triggerEnabled(trigger!._id.toString()), {
      enabled: false,
    });
    expect(toggle.status).toBe(409);
    expect(toggle.body.error.message).toContain('belongs to the task "Daily quote"');

    // Run it again.
    const again = await editor.write('post', apiRoutes.taskAction(saved.id, 'run'), {});
    expect(again.status).toBe(200);
    expect((again.body as TaskDetail).recentRuns).toHaveLength(2);
  });

  it('schedules a task whose instruction states when, and pauses and resumes it', async () => {
    const res = await admin.write(
      'post',
      apiRoutes.tasks,
      task({
        instruction: 'Every weekday at 9am, write a short motivational quote',
        target: { kind: 'webhook', url: 'https://hooks.example.com/in' },
        plan: plan(weekly()),
      }),
    );
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const saved = res.body as TaskDetail;
    expect(saved).toMatchObject({
      status: 'active',
      targetLabel: 'Sends the result to hooks.example.com',
      timing: { kind: 'schedule', description: expect.stringMatching(/09:00/) },
      nextRunAt: '2099-12-07T09:00:00.000Z',
      recentRuns: [],
    });
    const trigger = await raw('triggers').findOne({ name: 'Daily quote' });
    expect(trigger!.outputActions).toEqual([
      { type: 'webhook', url: 'https://hooks.example.com/in', headers: {}, bodyTemplate: null },
    ]);
    expect(trigger!.retry.maxAttempts).toBe(3);

    const paused = await editor.write('post', apiRoutes.taskAction(saved.id, 'pause'), {});
    expect(paused.body).toMatchObject({ status: 'paused', nextRunAt: null });
    const resumed = await editor.write('post', apiRoutes.taskAction(saved.id, 'resume'), {});
    expect(resumed.body).toMatchObject({ status: 'active', nextRunAt: '2099-12-07T09:00:00.000Z' });
  });

  it('emails the result when the target is an email address', async () => {
    const res = await admin.write(
      'post',
      apiRoutes.tasks,
      task({ target: { kind: 'email', to: 'me@example.com' } }),
    );
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ targetLabel: 'Emails the result to me@example.com' });
    const trigger = await raw('triggers').findOne({ name: 'Daily quote' });
    expect(trigger!.outputActions).toEqual([{ type: 'store' }, { type: 'email', to: ['me@example.com'] }]);
  });

  it('checks the plan again on save: rules hold even for an edited plan', async () => {
    // An engine the target does not allow.
    const wrongEngine = await admin.write(
      'post',
      apiRoutes.tasks,
      task({ plan: plan({ engine: 'agent_folder' }) }),
    );
    expect(wrongEngine.status).toBe(400);
    expect(JSON.stringify(wrongEngine.body)).toContain('engine must be answer');
    // A schedule the instruction never asked for is dropped: it runs once, now.
    const invented = await admin.write('post', apiRoutes.tasks, task({ plan: plan(weekly()) }));
    expect(invented.status).toBe(201);
    expect(invented.body).toMatchObject({ timing: { kind: 'now' }, plan: { timing_kind: 'none' } });
    // An open question must be answered first.
    const question = await admin.write(
      'post',
      apiRoutes.tasks,
      task({ name: 'Other', plan: plan({ clarification: 'Which topic?' }) }),
    );
    expect(question.status).toBe(400);
    // Facebook tasks are saved through the Automations page for now.
    const facebook = await admin.write(
      'post',
      apiRoutes.tasks,
      task({
        name: 'Facebook',
        target: { kind: 'facebook_page', accountId: '6b111d46376f250b8e2996f9' },
        plan: plan({ engine: 'social_post' }),
      }),
    );
    expect(facebook.status).toBe(400);
    expect(await raw('automations').countDocuments({ name: 'Facebook' })).toBe(0);
  });

  it('saves website tasks for admins only, as browser runs on the target website', async () => {
    const websiteTask = task({
      name: 'Order check',
      instruction: 'Open my orders and tell me whether order 42 is paid',
      target: { kind: 'website', url: 'https://hooks.example.com/orders' },
      plan: plan({
        engine: 'agent_website',
        verification: [{ type: 'page_contains', path: '', text: 'Paid', url: '' }],
      }),
    });
    expect((await editor.write('post', apiRoutes.tasks, websiteTask)).status).toBe(403);
    // A saved sign-in must exist.
    const missing = await admin.write('post', apiRoutes.tasks, {
      ...websiteTask,
      target: {
        kind: 'website',
        url: 'https://hooks.example.com/orders',
        sessionId: '6b111d46376f250b8e2996f9',
      },
    });
    expect(missing.status).toBe(400);
    expect(JSON.stringify(missing.body)).toContain('saved sign-in does not exist');

    const res = await admin.write('post', apiRoutes.tasks, websiteTask);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const saved = res.body as TaskDetail;
    expect(saved).toMatchObject({ engine: 'agent_website', targetLabel: 'Works on hooks.example.com' });
    const automation = await raw('automations').findOne({ _id: oid(saved.id) });
    const trigger = await raw('triggers').findOne({ _id: automation!.triggerId });
    expect(trigger).toMatchObject({
      target: { type: 'agent_task', id: automation!._id },
      retry: { maxAttempts: 1 },
      concurrencyPolicy: 'skip_if_running',
    });
    // No timing: it runs once, now, with the website and the page check in its input.
    const run = await raw('runs').findOne({ triggerId: automation!.triggerId });
    expect(run!.input).toEqual({
      instruction: 'Open my orders and tell me whether order 42 is paid',
      check: null,
      website: {
        url: 'https://hooks.example.com/orders',
        sessionId: null,
        steps: ['Write one quote of at most 20 words'],
        constraints: ['No hashtags'],
        checks: [{ type: 'page_contains', text: 'Paid' }],
      },
    });
  });

  it('saves folder tasks for admins only, as one-attempt agent runs on the task folder', async () => {
    const folderTask = task({
      name: 'Sales summary',
      instruction: 'Every weekday at 9am, read sales.csv and write the totals to summary.md',
      target: { kind: 'folder', path: 'D:\\Aivanta\\Reports' },
      plan: plan({
        engine: 'agent_folder',
        ...weekly(),
        verification: [{ type: 'file_changed', path: 'summary.md', text: '', url: '' }],
      }),
    });
    expect((await editor.write('post', apiRoutes.tasks, folderTask)).status).toBe(403);
    const res = await admin.write('post', apiRoutes.tasks, folderTask);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const saved = res.body as TaskDetail;
    expect(saved).toMatchObject({
      engine: 'agent_folder',
      targetLabel: 'Works in D:\\Aivanta\\Reports',
      timing: { kind: 'schedule' },
    });
    const automation = await raw('automations').findOne({ _id: oid(saved.id) });
    expect(automation!.managedPromptId).toBeNull();
    const trigger = await raw('triggers').findOne({ _id: automation!.triggerId });
    expect(trigger).toMatchObject({
      target: { type: 'agent_task', id: automation!._id },
      retry: { maxAttempts: 1 },
      concurrencyPolicy: 'skip_if_running',
      schedule: { misfirePolicy: 'skip' },
      outputActions: [{ type: 'store' }],
    });
    // Running it starts an agent run whose input carries the folder and the host checks.
    const ran = await admin.write('post', apiRoutes.taskAction(saved.id, 'run'), {});
    expect(ran.status).toBe(200);
    const run = await raw('runs').findOne({ triggerId: automation!.triggerId });
    expect(run!.input).toEqual({
      instruction: 'Every weekday at 9am, read sales.csv and write the totals to summary.md',
      check: null,
      folder: {
        path: 'D:\\Aivanta\\Reports',
        steps: ['Write one quote of at most 20 words'],
        constraints: ['No hashtags'],
        checks: [{ type: 'file_changed', path: 'summary.md', text: '' }],
      },
    });
    // Editors cannot run, pause or delete it.
    expect((await editor.write('post', apiRoutes.taskAction(saved.id, 'run'), {})).status).toBe(403);
    expect((await editor.write('post', apiRoutes.taskAction(saved.id, 'pause'), {})).status).toBe(403);
    expect((await editor.write('delete', apiRoutes.task(saved.id))).status).toBe(403);
    expect((await admin.write('delete', apiRoutes.task(saved.id))).status).toBe(204);
  });

  it('lets viewers look but not change, and deletes a task while keeping its runs', async () => {
    expect((await viewer.write('post', apiRoutes.tasks, task())).status).toBe(403);
    const saved = (await editor.write('post', apiRoutes.tasks, task())).body as TaskDetail;
    const list = await viewer.get(apiRoutes.tasks);
    expect((list.body as { items: TaskSummary[] }).items.map((t) => t.id)).toEqual([saved.id]);
    expect((await viewer.get(apiRoutes.task(saved.id))).status).toBe(200);
    expect((await viewer.write('post', apiRoutes.taskAction(saved.id, 'run'), {})).status).toBe(403);
    expect((await viewer.write('delete', apiRoutes.task(saved.id))).status).toBe(403);

    expect((await editor.write('delete', apiRoutes.task(saved.id))).status).toBe(204);
    expect((await admin.get(apiRoutes.task(saved.id))).status).toBe(404);
    expect(((await admin.get(apiRoutes.tasks)).body as { items: unknown[] }).items).toHaveLength(0);
    const automation = await raw('automations').findOne({ _id: oid(saved.id) });
    expect(automation).toMatchObject({ status: 'stopped', archivedAt: expect.any(Date) });
    expect(await raw('runs').countDocuments({ triggerId: automation!.triggerId })).toBe(1);
    expect(await raw('prompts').findOne({ _id: automation!.managedPromptId })).toMatchObject({
      archivedAt: expect.any(Date),
    });
  });
});
