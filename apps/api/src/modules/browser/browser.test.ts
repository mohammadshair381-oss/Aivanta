// Phase 9 API: browser tasks and versions, test runs on the browser lane, triggers that run them,
// the secrets vault, session profiles, artifacts (authenticated, workspace-scoped) and the admin
// network setting.
import type { ResolveHost } from '@triggerx/core';
import type { TestDatabase } from '@triggerx/db/testing';
import type { JobQueue } from '@triggerx/queue';
import {
  type BrowserTaskDetail,
  type FiringResult,
  type RunDetail,
  type SaveBrowserTask,
  apiRoutes,
} from '@triggerx/shared';
import type { Express } from 'express';
import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import {
  type TestApp,
  type TestClient,
  addMember,
  bootstrapAdmin,
  buildTestApp,
  clearDatabase,
  openTestDatabase,
  testArtifactStore,
} from '../../test-helpers';
import { triggerBody } from '../triggers/trigger-test-helpers';

const dns: ResolveHost = async (host) => {
  const table: Record<string, string[]> = {
    'shop.example.com': ['93.184.216.34'],
    'intranet.local': ['10.1.2.3'],
  };
  const found = table[host];
  if (!found) throw new Error('ENOTFOUND');
  return found;
};

let db: TestDatabase;
let test: TestApp;
let app: Express;
let queue: JobQueue;
let admin: TestClient;
let editor: TestClient;
let viewer: TestClient;

const task = (overrides: Partial<SaveBrowserTask> = {}): SaveBrowserTask => ({
  name: 'Price check',
  description: '',
  tags: [],
  startUrl: 'https://shop.example.com/products',
  steps: [
    {
      id: 's1',
      type: 'fill',
      label: '',
      selector: { by: 'css', value: '#q', name: null },
      value: '{{ input.query }}',
    },
    {
      id: 's2',
      type: 'extract',
      label: '',
      selector: { by: 'css', value: 'table', name: null },
      what: 'table',
      saveAs: 'rows',
    },
  ],
  variables: [],
  viewport: { width: 1280, height: 800 },
  timeoutSeconds: 60,
  stepTimeoutMs: 10_000,
  allowedDomains: [],
  sessionProfileId: null,
  captureHtml: false,
  baseVersion: 0,
  note: '',
  ...overrides,
});

const create = async (client: TestClient, body: SaveBrowserTask = task()) => {
  const res = await client.write('post', apiRoutes.browserTasks, body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as BrowserTaskDetail;
};
const issues = (body: unknown) =>
  ((body as { error: { details?: Array<{ path: string; message: string }> } }).error.details ?? []).map(
    (d) => `${d.path}: ${d.message}`,
  );

beforeAll(async () => {
  db = await openTestDatabase(inject('mongoUri'), 'api_browser');
});

afterAll(async () => {
  await db.dropAndClose();
});

beforeEach(async () => {
  await clearDatabase(db);
  test = await buildTestApp(db, { resolveHost: dns });
  ({ app, queue } = test);
  admin = await bootstrapAdmin(app);
  editor = await addMember(app, admin, 'editor');
  viewer = await addMember(app, admin, 'viewer');
});

describe('browser tasks and versions (P9-02)', () => {
  it('creates, lists, saves new versions with compare-and-set, archives and restores', async () => {
    const created = await create(editor);
    expect(created).toMatchObject({
      latestVersion: 1,
      stepCount: 2,
      archived: false,
      versions: [{ version: 1 }],
    });
    const list = await viewer.get(apiRoutes.browserTasks);
    expect(list.body.items.map((t: { name: string }) => t.name)).toEqual(['Price check']);

    const saved = await editor.write(
      'put',
      apiRoutes.browserTask(created.id),
      task({ baseVersion: 1, note: 'More rows', timeoutSeconds: 90 }),
    );
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({
      latestVersion: 2,
      timeoutSeconds: 90,
      versions: [{ version: 2, note: 'More rows' }, { version: 1 }],
    });
    const stale = await editor.write('put', apiRoutes.browserTask(created.id), task({ baseVersion: 1 }));
    expect(stale.status).toBe(409);

    expect((await editor.write('post', apiRoutes.browserTaskArchive(created.id))).body.archived).toBe(true);
    expect((await viewer.get(apiRoutes.browserTasks)).body.items).toEqual([]);
    expect(
      (await editor.write('put', apiRoutes.browserTask(created.id), task({ baseVersion: 2 }))).status,
    ).toBe(409);
    expect((await editor.write('post', apiRoutes.browserTaskUnarchive(created.id))).body.archived).toBe(
      false,
    );
    // Viewers read but never write.
    expect((await viewer.write('post', apiRoutes.browserTasks, task({ name: 'Other' }))).status).toBe(403);
  });

  it('validates names, the start page, allowed sites, secrets and AI steps', async () => {
    await create(editor);
    expect(issues((await editor.write('post', apiRoutes.browserTasks, task())).body)).toEqual([
      'body.name: A browser task with this name already exists',
    ]);
    const bad = await editor.write(
      'post',
      apiRoutes.browserTasks,
      task({
        name: 'Bad',
        startUrl: 'http://intranet.local/app',
        allowedDomains: ['shop.example.com'],
        steps: [
          {
            id: 's1',
            type: 'fill',
            label: '',
            selector: { by: 'css', value: '#p', name: null },
            value: '{{ secrets.MISSING_ONE }}',
          },
          {
            id: 's2',
            type: 'ai_extract',
            label: '',
            promptId: new Types.ObjectId().toString(),
            inputVariable: 'page',
            saveAs: 'data',
            source: 'page_text',
            selector: null,
          },
        ],
      }),
    );
    expect(issues(bad.body)).toEqual(
      expect.arrayContaining([
        'body.allowedDomains: Add intranet.local (the start page) to the allowed sites',
        'body.startUrl: intranet.local is a private or local address; an admin can allow it under Settings → Network',
        'body.steps.1.promptId: Choose an existing prompt',
        'body.steps: Unknown secret MISSING_ONE (add it under Settings → Secrets)',
      ]),
    );
    // Once an admin allows the private host, it can be the start page.
    expect(
      (await editor.write('put', apiRoutes.networkSettings, { allowedPrivateHosts: ['intranet.local'] }))
        .status,
    ).toBe(403);
    expect(
      (
        await admin.write('put', apiRoutes.networkSettings, {
          allowedPrivateHosts: ['intranet.local', 'intranet.local'],
        })
      ).body,
    ).toEqual({
      allowedPrivateHosts: ['intranet.local'],
    });
    await create(editor, task({ name: 'Intranet', startUrl: 'http://intranet.local/app' }));
  });
});

describe('runs of browser tasks (P9-05, P9-10, P9-11)', () => {
  it('queues a test run (optionally up to step N) on the browser lane', async () => {
    const created = await create(editor);
    const res = await editor.write('post', apiRoutes.browserTaskTestRun(created.id), {
      input: { query: 'lamp' },
      upToStep: 1,
    });
    expect(res.status).toBe(201);
    const { run } = res.body as FiringResult;
    expect(run).toMatchObject({
      status: 'queued',
      target: { type: 'browser_task', id: created.id, version: 1 },
    });
    expect(await queue.get(run.id)).toMatchObject({ type: 'browser_run', status: 'queued' });
    const detail = (await viewer.get(apiRoutes.run(run.id))).body as RunDetail;
    expect(detail).toMatchObject({ input: { query: 'lamp' }, steps: [], artifacts: [] });
    expect((await viewer.write('post', apiRoutes.browserTaskTestRun(created.id), {})).status).toBe(403);
  });

  it('lets triggers target browser tasks, with input mapped to the task variables', async () => {
    const created = await create(
      editor,
      task({
        variables: [
          { name: 'query', type: 'string', required: true, defaultValue: null, description: '', options: [] },
        ],
      }),
    );
    const trigger = await editor.write(
      'post',
      apiRoutes.triggers,
      triggerBody(created.id, {
        target: { type: 'browser_task', id: created.id, versionPolicy: 'latest', version: null },
        inputMapping: { query: { source: 'static', value: 'desk' } },
      }),
    );
    expect(trigger.status, JSON.stringify(trigger.body)).toBe(201);
    expect(trigger.body.target).toMatchObject({ type: 'browser_task', name: 'Price check' });
    const fired = await editor.write('post', apiRoutes.triggerRun(trigger.body.id), { input: {} });
    expect(fired.status).toBe(201);
    const { run } = fired.body as FiringResult;
    expect(await queue.get(run.id)).toMatchObject({ type: 'browser_run' });
    expect(((await viewer.get(apiRoutes.run(run.id))).body as RunDetail).input).toEqual({ query: 'desk' });
  });
});

describe('secrets vault (P9-08)', () => {
  it('stores values encrypted, never returns them, and audits changes', async () => {
    const created = await editor.write('post', apiRoutes.secrets, {
      name: 'SHOP_PASSWORD',
      description: 'Shop login',
      value: 'hunter2-hunter2',
    });
    expect(created.status).toBe(201);
    expect(JSON.stringify(created.body)).not.toContain('hunter2');
    expect(created.body).toMatchObject({ name: 'SHOP_PASSWORD', preview: '15 characters' });
    const stored = await db.models.Secret.findOne({})
      .setOptions({ crossWorkspace: true })
      .select('+encryptedValue')
      .lean();
    expect(stored?.encryptedValue).toBeTruthy();
    expect(JSON.stringify(stored)).not.toContain('hunter2');

    expect(
      issues((await editor.write('post', apiRoutes.secrets, { name: 'SHOP_PASSWORD', value: 'x' })).body),
    ).toEqual(['body.name: A secret with this name already exists']);
    const list = await viewer.get(apiRoutes.secrets);
    expect(JSON.stringify(list.body)).not.toContain('hunter2');
    const updated = await editor.write('patch', apiRoutes.secret(created.body.id), { value: 'new-value' });
    expect(updated.body.preview).toBe('9 characters');
    expect((await viewer.write('delete', apiRoutes.secret(created.body.id))).status).toBe(403);
    expect((await editor.write('delete', apiRoutes.secret(created.body.id))).status).toBe(204);
    const actions = (await db.models.AuditEvent.find({}).setOptions({ crossWorkspace: true }).lean()).map(
      (e) => e.action,
    );
    expect(actions).toEqual(expect.arrayContaining(['secret.create', 'secret.update', 'secret.delete']));
    expect(
      JSON.stringify(await db.models.AuditEvent.find({}).setOptions({ crossWorkspace: true }).lean()),
    ).not.toContain('hunter2');

    // Steps may now reference it.
    await editor.write('post', apiRoutes.secrets, { name: 'SHOP_PASSWORD', value: 'hunter2-hunter2' });
    await create(
      editor,
      task({
        steps: [
          {
            id: 's1',
            type: 'fill',
            label: '',
            selector: { by: 'css', value: '#p', name: null },
            value: '{{ secrets.SHOP_PASSWORD }}',
          },
        ],
      }),
    );
  });
});

describe('session profiles (P9-07)', () => {
  it('imports state encrypted, lists metadata only, and refuses to delete one in use', async () => {
    const storageState = {
      cookies: [
        {
          name: 'session',
          value: 'secret-cookie',
          domain: '.shop.example.com',
          path: '/',
          expires: -1,
          httpOnly: true,
          secure: true,
          sameSite: 'Lax' as const,
        },
      ],
      origins: [],
    };
    const res = await editor.write('post', apiRoutes.browserSessions, {
      name: 'Shop admin',
      description: '',
      storageState,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ domains: ['shop.example.com'], cookieCount: 1, source: 'import' });
    expect(JSON.stringify((await viewer.get(apiRoutes.browserSessions)).body)).not.toContain('secret-cookie');
    const stored = await db.models.BrowserSession.findOne({})
      .setOptions({ crossWorkspace: true })
      .select('+encryptedState')
      .lean();
    expect(JSON.stringify(stored)).not.toContain('secret-cookie');

    const used = await create(editor, task({ sessionProfileId: res.body.id }));
    expect(used.sessionProfileName).toBe('Shop admin');
    const blocked = await editor.write('delete', apiRoutes.browserSession(res.body.id));
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.message).toContain('"Price check"');
    await editor.write('post', apiRoutes.browserTaskArchive(used.id));
    expect((await editor.write('delete', apiRoutes.browserSession(res.body.id))).status).toBe(204);
  });
});

describe('artifacts (P9-06)', () => {
  it('serves files only to signed-in members of the owning workspace', async () => {
    const workspaceId = (await db.models.Workspace.findOne({}).lean())!._id;
    const runId = new Types.ObjectId();
    const key = `${workspaceId.toString()}/${runId.toString()}/shot.png`;
    await testArtifactStore.put(key, Buffer.from('fake-png'));
    const mine = await test.repos.artifacts.create(
      { workspaceId: workspaceId.toString() },
      {
        _id: new Types.ObjectId(),
        runId,
        attempt: 1,
        kind: 'screenshot',
        name: 'Step 1',
        contentType: 'image/png',
        sizeBytes: 8,
        storageKey: key,
        stepIndex: 1,
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    );
    const res = await viewer.get(apiRoutes.artifact(mine._id.toString()));
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(Buffer.from(res.body as Buffer).toString()).toBe('fake-png');

    // Anonymous visitors and other workspaces get nothing.
    expect(
      (await new (viewer.constructor as typeof TestClient)(app).get(apiRoutes.artifact(mine._id.toString())))
        .status,
    ).toBe(401);
    const other = await db.models.Workspace.create({ name: 'Other', slug: 'other' });
    const theirs = await test.repos.artifacts.create(
      { workspaceId: other._id.toString() },
      {
        _id: new Types.ObjectId(),
        runId,
        attempt: 1,
        kind: 'screenshot',
        name: 'Theirs',
        contentType: 'image/png',
        sizeBytes: 8,
        storageKey: key,
        stepIndex: 1,
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    );
    expect((await viewer.get(apiRoutes.artifact(theirs._id.toString()))).status).toBe(404);

    // Retention removed the file: a clear answer, not a crash.
    await testArtifactStore.delete(key);
    expect((await viewer.get(apiRoutes.artifact(mine._id.toString()))).body.error.message).toBe(
      'This file was removed by retention',
    );
  });
});
