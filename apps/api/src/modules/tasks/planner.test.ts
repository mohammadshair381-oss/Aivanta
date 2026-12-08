// Task planning (increment 1): Name, Instruction, Target in; a checked plan (or one question) out.
// The provider adapter is scripted here, so no real AI call is made.
import type { TestDatabase } from '@aivanta/db/testing';
import type { GenerateRequest, ProviderAdapter, ProviderConfig } from '@aivanta/providers';
import { ProviderError } from '@aivanta/providers';
import { type TaskPlan, type TaskPlanResult, apiRoutes } from '@aivanta/shared';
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
import { fakeDns } from '../triggers/trigger-test-helpers';

// Far in the future: the test client checks the session cookie's expiry against the real clock.
const NOW = new Date('2099-12-05T06:00:00Z'); // a Saturday
let db: TestDatabase;
let app: Express;
let admin: TestClient;
let editor: TestClient;
let viewer: TestClient;
/** Every adapter the planner opened (by API key) and every request it sent. */
let calls: Array<{ apiKey: string | null | undefined; request: GenerateRequest }>;
/** What the scripted AI answers, call by call; an Error is thrown. */
let script: Array<Partial<TaskPlan> | string | Error>;

const plan = (overrides: Partial<TaskPlan> = {}): TaskPlan => ({
  summary: 'Every weekday at 9am, summarize sales.csv into summary.md.',
  engine: 'agent_folder',
  steps: ['Read sales.csv', 'Write the totals to summary.md'],
  constraints: [],
  timing_kind: 'weekly',
  timing_phrase: 'Every weekday at 9am',
  timing_weekdays: [1, 2, 3, 4, 5],
  timing_time: '09:00',
  timing_interval_seconds: 0,
  timing_cron: '',
  timing_run_at: '',
  verification: [{ type: 'file_changed', path: 'summary.md', text: '', url: '' }],
  clarification: '',
  ...overrides,
});

const fakeAdapter = (config: ProviderConfig): ProviderAdapter => ({
  type: config.type,
  async generate(request) {
    calls.push({ apiKey: config.apiKey, request });
    const next = script.shift();
    if (next instanceof Error) throw next;
    const text = typeof next === 'string' ? next : JSON.stringify(plan(next ?? {}));
    return {
      text,
      finishReason: 'stop',
      usage: { inputTokens: 100, outputTokens: 50 },
      latencyMs: 5,
      model: request.model,
      providerRequestId: 'req_1',
    };
  },
  listModels: async () => [],
  testConnection: async () => ({ latencyMs: 1, modelCount: 0 }),
});

const draft = (overrides: Record<string, unknown> = {}) => ({
  name: 'Morning sales summary',
  instruction: 'Every weekday at 9am, read sales.csv and write a short summary of the totals to summary.md',
  target: { kind: 'folder', path: 'D:\\Aivanta-OpenCode-Test\\Reports' },
  ...overrides,
});

async function connection(name: string, apiKey: string) {
  const res = await admin.write('post', apiRoutes.providers, {
    name,
    type: 'openai',
    apiKey,
    defaultModel: 'gpt-test',
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return (res.body as { id: string }).id;
}

beforeAll(async () => {
  db = await openTestDatabase(inject('mongoUri'), 'api_task_planner');
});
afterAll(async () => {
  await db.dropAndClose();
});
beforeEach(async () => {
  await clearDatabase(db);
  calls = [];
  script = [];
  ({ app } = await buildTestApp(db, {
    now: () => NOW,
    resolveHost: fakeDns,
    createProviderAdapter: fakeAdapter,
  }));
  admin = await bootstrapAdmin(app);
  editor = await addMember(app, admin, 'editor');
  viewer = await addMember(app, admin, 'viewer');
});

describe('planning a task (increment 1)', () => {
  it('plans with the only connection and shows the checked schedule, not the AI\u2019s words', async () => {
    await connection('Gemini API', 'key-A');
    script = [{}];
    const res = await admin.write('post', apiRoutes.tasksPlan, draft());
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const body = res.body as Extract<TaskPlanResult, { status: 'planned' }>;
    expect(body).toMatchObject({
      status: 'planned',
      plan: { engine: 'agent_folder' },
      timing: { kind: 'schedule', description: expect.stringMatching(/09:00/), note: null },
      connection: { name: 'Gemini API', model: 'gpt-test' },
      usage: { inputTokens: 100, outputTokens: 50, costMicroUsd: null },
    });
    expect(body.timing.next).toHaveLength(3);
    // One call, structured output, the planning rules, the target described without secrets.
    expect(calls).toHaveLength(1);
    expect(calls[0]!.request).toMatchObject({
      temperature: 0,
      responseFormat: { type: 'json', name: 'task_plan' },
    });
    const sent = JSON.parse(calls[0]!.request.messages[0]!.content) as Record<string, unknown>;
    expect(sent).toMatchObject({
      allowedEngines: ['agent_folder'],
      userTimezone: 'UTC',
      target: { kind: 'folder' },
    });
  });

  it('runs once, now, when the instruction states no timing (an invented schedule is dropped)', async () => {
    await connection('Gemini API', 'key-A');
    script = [{}];
    const res = await admin.write(
      'post',
      apiRoutes.tasksPlan,
      draft({ instruction: 'Read sales.csv and write a short summary to summary.md' }),
    );
    const body = res.body as Extract<TaskPlanResult, { status: 'planned' }>;
    expect(body.timing).toMatchObject({ kind: 'now', note: expect.stringMatching(/runs once, now/) });
    expect(body.plan.timing_kind).toBe('none');
  });

  it('asks one question when the AI says the task cannot be done safely as stated', async () => {
    await connection('Gemini API', 'key-A');
    script = [{ clarification: 'Which totals: by region or by product?' }];
    const res = await admin.write('post', apiRoutes.tasksPlan, draft());
    expect(res.body).toMatchObject({ status: 'clarify', question: 'Which totals: by region or by product?' });
  });

  it('repairs a plan that breaks a rule once, then gives up without a third call', async () => {
    await connection('Gemini API', 'key-A');
    script = [{ engine: 'answer' }, {}];
    const ok = await admin.write('post', apiRoutes.tasksPlan, draft());
    expect(ok.body).toMatchObject({ status: 'planned', plan: { engine: 'agent_folder' } });
    expect(calls).toHaveLength(2);
    expect(calls[1]!.request.messages.at(-1)!.content).toMatch(/engine must be agent_folder/);

    calls = [];
    script = ['not json', { engine: 'answer' }];
    const bad = await admin.write('post', apiRoutes.tasksPlan, draft());
    expect(bad.status).toBe(502);
    expect(bad.body.error).toMatchObject({
      code: 'planning_failed',
      message: expect.stringMatching(/did not pass Aivanta's checks/),
    });
    expect(calls).toHaveLength(2);
  });

  it('uses the chosen connection and never falls back to another when it fails (R-7)', async () => {
    await connection('Backup', 'key-B');
    const chosen = await connection('Gemini API', 'key-A');
    // Two connections and no choice yet: it asks for one instead of guessing.
    const unclear = await admin.write('post', apiRoutes.tasksPlan, draft());
    expect(unclear.status).toBe(400);
    expect(JSON.stringify(unclear.body)).toContain('Choose which AI connection tasks use');
    expect(calls).toHaveLength(0);

    expect((await editor.write('put', apiRoutes.taskSettings, { defaultConnectionId: chosen })).status).toBe(
      403,
    );
    expect((await admin.write('put', apiRoutes.taskSettings, { defaultConnectionId: chosen })).status).toBe(
      200,
    );
    expect((await viewer.get(apiRoutes.taskSettings)).body).toEqual({ defaultConnectionId: chosen });

    script = [new ProviderError('rate_limited', 'Too many requests')];
    const failed = await admin.write('post', apiRoutes.tasksPlan, draft());
    expect(failed.status).toBe(502);
    expect(failed.body.error.message).toBe('"Gemini API" could not plan this: Too many requests');
    expect(calls.map((c) => c.apiKey)).toEqual(['key-A']);
  });

  it('keeps folder and website tasks for admins, and checks targets before any AI call', async () => {
    await connection('Gemini API', 'key-A');
    expect((await editor.write('post', apiRoutes.tasksPlan, draft())).status).toBe(403);
    expect(
      (await viewer.write('post', apiRoutes.tasksPlan, draft({ target: { kind: 'show_me' } }))).status,
    ).toBe(403);
    const relative = await admin.write(
      'post',
      apiRoutes.tasksPlan,
      draft({ target: { kind: 'folder', path: 'Reports\\..\\x' } }),
    );
    expect(relative.status).toBe(400);
    const internal = await admin.write(
      'post',
      apiRoutes.tasksPlan,
      draft({ target: { kind: 'webhook', url: 'http://internal.example.com/hook' } }),
    );
    expect(internal.status).toBe(400);
    expect(calls).toHaveLength(0);
    // An editor may plan a task whose result goes to a web address.
    script = [{ engine: 'answer', verification: [], timing_kind: 'none', timing_phrase: '' }];
    const editorPlan = await editor.write(
      'post',
      apiRoutes.tasksPlan,
      draft({ target: { kind: 'webhook', url: 'https://hooks.example.com/in' } }),
    );
    expect(editorPlan.body).toMatchObject({ status: 'planned', plan: { engine: 'answer' } });
  });
});
