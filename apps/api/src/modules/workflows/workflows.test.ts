// Phase 10 API: workflows with versions and save-time validation, duplicate, JSON import/export,
// templates, test runs, triggers that run workflows, RBAC, audit, and the admin email setting.
import type { TestDatabase } from '@triggerx/db/testing';
import type { JobQueue } from '@triggerx/queue';
import {
  type FiringResult,
  type RunDetail,
  type SaveWorkflow,
  type WorkflowDetail,
  type WorkflowNodeType,
  apiRoutes,
} from '@triggerx/shared';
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
import { createPrompt, triggerBody } from '../triggers/trigger-test-helpers';

let db: TestDatabase;
let app: Express;
let queue: JobQueue;
let admin: TestClient;
let editor: TestClient;
let viewer: TestClient;
let promptId: string;

const node = (id: string, type: WorkflowNodeType, config: Record<string, unknown> = {}, y = 0) => ({
  id,
  type,
  label: id,
  config,
  position: { x: 0, y },
});
const edge = (source: string, target: string, handle = 'next') => ({
  id: `${source}-${target}`,
  source,
  target,
  handle,
});

const workflow = (overrides: Partial<SaveWorkflow> = {}): SaveWorkflow =>
  ({
    name: 'Digest flow',
    description: '',
    tags: [],
    nodes: [
      node('start', 'start'),
      node('summary', 'prompt', { targetId: promptId, input: { topic: '{{ input.topic }}' } }, 120),
      node('done', 'end', { output: '{{ steps.summary.output }}' }, 240),
    ],
    edges: [edge('start', 'summary'), edge('summary', 'done')],
    variables: [
      { name: 'topic', type: 'string', required: true, defaultValue: null, description: '', options: [] },
    ],
    timeoutSeconds: 600,
    baseVersion: 0,
    note: '',
    ...overrides,
  }) as SaveWorkflow;

const create = async (body: SaveWorkflow = workflow()) => {
  const res = await editor.write('post', apiRoutes.workflows, body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as WorkflowDetail;
};
const issues = (body: unknown) =>
  ((body as { error: { details?: Array<{ path: string; message: string }> } }).error.details ?? []).map(
    (d) => `${d.path}: ${d.message}`,
  );

beforeAll(async () => {
  db = await openTestDatabase(inject('mongoUri'), 'api_workflows');
});

afterAll(async () => {
  await db.dropAndClose();
});

beforeEach(async () => {
  await clearDatabase(db);
  ({ app, queue } = await buildTestApp(db));
  admin = await bootstrapAdmin(app);
  editor = await addMember(app, admin, 'editor');
  viewer = await addMember(app, admin, 'viewer');
  promptId = (await createPrompt(admin)).id;
});

describe('workflows and versions (P10-01, P10-10)', () => {
  it('creates, saves versions with compare-and-set, reads a version, duplicates, archives', async () => {
    const created = await create();
    expect(created).toMatchObject({ latestVersion: 1, nodeCount: 3, archived: false });
    expect(created.nodes[1]).toMatchObject({ retries: 0, timeoutSeconds: null, continueOnError: false });

    const saved = await editor.write(
      'put',
      apiRoutes.workflow(created.id),
      workflow({ baseVersion: 1, timeoutSeconds: 1_200 }),
    );
    expect(saved.body).toMatchObject({ latestVersion: 2, timeoutSeconds: 1_200 });
    expect(
      (await editor.write('put', apiRoutes.workflow(created.id), workflow({ baseVersion: 1 }))).status,
    ).toBe(409);
    const v1 = await viewer.get(apiRoutes.workflowVersion(created.id, 1));
    expect(v1.body).toMatchObject({
      version: 1,
      timeoutSeconds: 600,
      nodes: [{ id: 'start' }, { id: 'summary' }, { id: 'done' }],
    });

    const copy = await editor.write('post', apiRoutes.workflowDuplicate(created.id));
    expect(copy.status).toBe(201);
    expect(copy.body).toMatchObject({ name: 'Digest flow (copy)', latestVersion: 1 });
    const again = await editor.write('post', apiRoutes.workflowDuplicate(created.id));
    expect(again.body.name).toBe('Digest flow (copy 2)');

    expect((await editor.write('post', apiRoutes.workflowArchive(created.id))).body.archived).toBe(true);
    expect((await viewer.get(apiRoutes.workflows)).body.items.map((w: WorkflowDetail) => w.name)).toEqual([
      'Digest flow (copy 2)',
      'Digest flow (copy)',
    ]);
    expect((await editor.write('post', apiRoutes.workflowUnarchive(created.id))).body.archived).toBe(false);
    expect((await viewer.write('post', apiRoutes.workflows, workflow({ name: 'Nope' }))).status).toBe(403);
    const actions = (await db.models.AuditEvent.find({}).setOptions({ crossWorkspace: true }).lean()).map(
      (e) => e.action,
    );
    expect(actions).toEqual(
      expect.arrayContaining([
        'workflow.create',
        'workflow.update',
        'workflow.duplicate',
        'workflow.archive',
      ]),
    );
  });

  it('exports JSON and imports it as a new workflow; lists three starter templates', async () => {
    const created = await create();
    const exported = (await viewer.get(apiRoutes.workflowExport(created.id))).body;
    expect(exported).toMatchObject({ kind: 'triggerx.workflow', schemaVersion: 1, name: 'Digest flow' });
    const imported = await editor.write('post', apiRoutes.workflowImport, {
      ...exported,
      name: 'Imported flow',
    });
    expect(imported.status, JSON.stringify(imported.body)).toBe(201);
    expect(imported.body).toMatchObject({
      name: 'Imported flow',
      nodeCount: 3,
      versions: [{ note: 'Imported' }],
    });
    expect((await editor.write('post', apiRoutes.workflowImport, { kind: 'other' })).status).toBe(400);

    const templates = (await viewer.get(apiRoutes.workflowTemplates)).body.items as Array<{
      id: string;
      workflow: unknown;
    }>;
    expect(templates.map((t) => t.id)).toEqual([
      'scrape-summarise-post',
      'classify-and-route',
      'enrich-each',
    ]);
    // Templates are valid except for the targets the user picks.
    for (const template of templates) {
      const result = (await editor.write('post', apiRoutes.workflowValidate, template.workflow as object))
        .body;
      expect(result.issues.every((i: { message: string }) => /needs targetId/.test(i.message))).toBe(true);
    }
  });
});

describe('save-time validation (P10-03, P10-04)', () => {
  it('reports graph problems, missing targets, unknown inputs and secrets per node', async () => {
    const res = await editor.write(
      'post',
      apiRoutes.workflows,
      workflow({
        nodes: [
          node('start', 'start'),
          node('summary', 'prompt', { targetId: '000000000000000000000000', input: {} }),
          node('other', 'prompt', { targetId: promptId, input: { nope: 'x' } }),
          node('call', 'http', { method: 'GET', url: 'https://api.example.com/{{ secrets.MISSING_KEY }}' }),
          node('use', 'transform', { template: '{{ steps.later.output }}' }),
          node('later', 'set_variable', { name: 'x', value: '1' }),
        ],
        edges: [
          edge('start', 'summary'),
          edge('summary', 'other'),
          edge('other', 'call'),
          edge('call', 'use'),
          edge('use', 'later'),
        ],
      }),
    );
    expect(res.status).toBe(400);
    expect(issues(res.body)).toEqual(
      expect.arrayContaining([
        'graph.summary: "summary": the prompt does not exist',
        'graph.other: "Digest" has no input "nope"',
        'graph: Unknown secret MISSING_KEY (add it under Settings → Secrets)',
        'graph.use: template: step "later" does not run before this one',
      ]),
    );
    const looped = await editor.write('post', apiRoutes.workflowValidate, {
      nodes: workflow().nodes,
      edges: [...(workflow().edges ?? []), edge('done', 'summary')],
    });
    expect(looped.body.issues.some((i: { message: string }) => i.message.includes('form a loop'))).toBe(true);
  });
});

describe('running workflows (P10-09, P10-11)', () => {
  it('queues a test run with sample input', async () => {
    const created = await create();
    const res = await editor.write('post', apiRoutes.workflowTestRun(created.id), {
      input: { topic: 'tides' },
    });
    expect(res.status).toBe(201);
    const { run } = res.body as FiringResult;
    expect(run.target).toMatchObject({ type: 'workflow', id: created.id, version: 1 });
    expect(await queue.get(run.id)).toMatchObject({ type: 'run', status: 'queued' });
    const detail = (await viewer.get(apiRoutes.run(run.id))).body as RunDetail;
    expect(detail).toMatchObject({ input: { topic: 'tides' }, workflowSteps: [] });
    expect((await viewer.write('post', apiRoutes.workflowTestRun(created.id), {})).status).toBe(403);
  });

  it('lets triggers run workflows, mapping input to the workflow inputs', async () => {
    const created = await create();
    const trigger = await editor.write(
      'post',
      apiRoutes.triggers,
      triggerBody(created.id, {
        target: { type: 'workflow', id: created.id, versionPolicy: 'latest', version: null },
        inputMapping: { topic: { source: 'static', value: 'harbours' } },
      }),
    );
    expect(trigger.status, JSON.stringify(trigger.body)).toBe(201);
    expect(trigger.body.target).toMatchObject({ type: 'workflow', name: 'Digest flow' });
    const fired = await editor.write('post', apiRoutes.triggerRun(trigger.body.id), { input: {} });
    const { run } = fired.body as FiringResult;
    expect(((await viewer.get(apiRoutes.run(run.id))).body as RunDetail).input).toEqual({
      topic: 'harbours',
    });
  });
});

describe('email setting (P10-02)', () => {
  it('is admin-only and needs an existing secret for the password', async () => {
    expect((await editor.get(apiRoutes.emailSettings)).status).toBe(403);
    expect((await admin.get(apiRoutes.emailSettings)).body).toMatchObject({ host: '', port: 587 });
    const body = {
      host: 'smtp.example.com',
      port: 465,
      secure: true,
      username: 'bot',
      passwordSecret: 'SMTP_PASSWORD',
      from: 'Bot <bot@example.com>',
    };
    expect(issues((await admin.write('put', apiRoutes.emailSettings, body)).body)).toEqual([
      'body.passwordSecret: There is no secret SMTP_PASSWORD',
    ]);
    await admin.write('post', apiRoutes.secrets, { name: 'SMTP_PASSWORD', value: 'mail-password-1' });
    expect((await admin.write('put', apiRoutes.emailSettings, body)).body).toEqual(body);
    expect((await editor.write('put', apiRoutes.emailSettings, body)).status).toBe(403);
  });
});
