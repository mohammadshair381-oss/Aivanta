import type { TestDatabase } from '@triggerx/db/testing';
import {
  type CreatePrompt,
  type PromptDetail,
  type PromptExportFile,
  type ProviderConnection,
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

let db: TestDatabase;
let app: Express;
let repos: Awaited<ReturnType<typeof buildTestApp>>['repos'];
let admin: TestClient;

const promptInput = (overrides: Partial<CreatePrompt> = {}): CreatePrompt => ({
  name: 'Daily digest',
  description: 'Summarise news',
  tags: ['news'],
  systemPrompt: 'You write for {{ audience }}.',
  template: 'Summarise: {{ text }}',
  variables: [
    {
      name: 'audience',
      type: 'string',
      required: false,
      defaultValue: 'everyone',
      description: '',
      options: [],
    },
    { name: 'text', type: 'string', required: true, defaultValue: null, description: '', options: [] },
  ],
  settings: {
    connectionId: null,
    model: null,
    temperature: 0.3,
    maxTokens: 200,
    topP: null,
    outputFormat: 'text',
    jsonSchema: null,
  },
  note: 'first draft',
  ...overrides,
});

async function createPrompt(
  client: TestClient,
  overrides: Partial<CreatePrompt> = {},
): Promise<PromptDetail> {
  const res = await client.write('post', apiRoutes.prompts, promptInput(overrides));
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as PromptDetail;
}

async function mockConnection(client: TestClient, name = 'Mock'): Promise<ProviderConnection> {
  const res = await client.write('post', apiRoutes.providers, {
    name,
    type: 'mock',
    defaultModel: 'mock-echo',
  });
  expect(res.status).toBe(201);
  return res.body as ProviderConnection;
}

const auditActions = async () =>
  (await repos.audit.list({ workspaceId: admin.me!.workspace.id })).map((e) => e.action);

beforeAll(async () => {
  db = await openTestDatabase(inject('mongoUri'), 'api_prompts');
});

afterAll(async () => {
  await db.dropAndClose();
});

beforeEach(async () => {
  await clearDatabase(db);
  ({ app, repos } = await buildTestApp(db, {
    config: { providers: { testTimeoutMs: 30_000, modelsCacheTtlMs: 60_000, playgroundTimeoutMs: 1_000 } },
  }));
  admin = await bootstrapAdmin(app);
});

describe('prompt versions (P5-01, P5-05)', () => {
  it('creates, saves, diffs, restores and archives with audit events', async () => {
    const created = await createPrompt(admin);
    expect(created).toMatchObject({
      latestVersion: 1,
      archived: false,
      versions: [{ version: 1, note: 'first draft', author: 'Ada Admin' }],
    });

    const saved = await admin.write('put', apiRoutes.prompt(created.id), {
      ...promptInput({ template: 'Summarise briefly: {{ text }}' }),
      note: 'shorter',
      baseVersion: 1,
    });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ latestVersion: 2, template: 'Summarise briefly: {{ text }}' });

    const stale = await admin.write('put', apiRoutes.prompt(created.id), {
      ...promptInput(),
      baseVersion: 1,
    });
    expect(stale.status).toBe(409);
    expect(stale.body.error.message).toMatch(/version 2 was saved/);

    const v1 = await admin.get(apiRoutes.promptVersion(created.id, 1));
    expect(v1.body).toMatchObject({
      version: 1,
      snapshot: { template: 'Summarise: {{ text }}', name: 'Daily digest' },
    });
    expect((await admin.get(apiRoutes.promptVersion(created.id, 9))).status).toBe(404);

    const restored = await admin.write('post', apiRoutes.promptRestore(created.id, 1), { baseVersion: 2 });
    expect(restored.status).toBe(200);
    expect(restored.body).toMatchObject({ latestVersion: 3, template: 'Summarise: {{ text }}' });
    expect(restored.body.versions[0]).toMatchObject({
      version: 3,
      restoredFrom: 1,
      note: 'Restored version 1',
    });
    // History is never rewritten.
    expect((await admin.get(apiRoutes.promptVersion(created.id, 2))).body.snapshot.template).toBe(
      'Summarise briefly: {{ text }}',
    );

    expect((await admin.write('post', apiRoutes.promptArchive(created.id))).body.archived).toBe(true);
    expect(
      (await admin.write('put', apiRoutes.prompt(created.id), { ...promptInput(), baseVersion: 3 })).status,
    ).toBe(409);
    expect((await admin.get(apiRoutes.prompt(created.id))).status).toBe(200);
    expect((await admin.write('post', apiRoutes.promptUnarchive(created.id))).body.archived).toBe(false);

    expect(await auditActions()).toEqual(
      expect.arrayContaining([
        'prompt.create',
        'prompt.update',
        'prompt.version_restore',
        'prompt.archive',
        'prompt.unarchive',
      ]),
    );
  });

  it('rejects invalid content with field details', async () => {
    const unknown = await admin.write(
      'post',
      apiRoutes.prompts,
      promptInput({ template: 'Hi {{ stranger }}' }),
    );
    expect(unknown.status).toBe(400);
    expect(JSON.stringify(unknown.body.error.details)).toMatch(/Unknown variable \\"stranger\\"/);

    const syntax = await admin.write(
      'post',
      apiRoutes.prompts,
      promptInput({ template: 'Hi {{ text | shout }}' }),
    );
    expect(JSON.stringify(syntax.body.error.details)).toMatch(/Unknown filter/);

    const proto = await admin.write(
      'post',
      apiRoutes.prompts,
      promptInput({ template: '{{ text.__proto__ }}' }),
    );
    expect(proto.status).toBe(400);

    const badSchema = await admin.write('post', apiRoutes.prompts, {
      ...promptInput(),
      settings: { ...promptInput().settings, outputFormat: 'json', jsonSchema: { type: 'wat' } },
    });
    expect(JSON.stringify(badSchema.body.error.details)).toMatch(/Invalid JSON Schema/);

    const schemaOnText = await admin.write('post', apiRoutes.prompts, {
      ...promptInput(),
      settings: { ...promptInput().settings, jsonSchema: { type: 'object' } },
    });
    expect(JSON.stringify(schemaOnText.body.error.details)).toMatch(/only be set for JSON output/);

    const foreign = await admin.write('post', apiRoutes.prompts, {
      ...promptInput(),
      settings: { ...promptInput().settings, connectionId: '64b7f0000000000000000000' },
    });
    expect(JSON.stringify(foreign.body.error.details)).toMatch(/Provider connection not found/);

    await createPrompt(admin);
    expect((await admin.write('post', apiRoutes.prompts, promptInput({ name: 'DAILY DIGEST' }))).status).toBe(
      409,
    );
  });
});

describe('prompt list (P5-09) and permissions (P5-11)', () => {
  it('filters, duplicates and enforces read-only viewers', async () => {
    const digest = await createPrompt(admin);
    await createPrompt(admin, { name: 'Ticket triage', tags: ['support'] });
    const copy = await admin.write('post', apiRoutes.promptDuplicate(digest.id));
    expect(copy.status).toBe(201);
    expect(copy.body).toMatchObject({ name: 'Copy of Daily digest', latestVersion: 1 });
    await admin.write('post', apiRoutes.promptArchive(copy.body.id));

    const names = async (query: string) =>
      ((await admin.get(`${apiRoutes.prompts}${query}`)).body.items as Array<{ name: string }>).map(
        (p) => p.name,
      );
    expect(await names('?sort=name')).toEqual(['Daily digest', 'Ticket triage']);
    expect(await names('?archived=all&sort=name')).toEqual([
      'Copy of Daily digest',
      'Daily digest',
      'Ticket triage',
    ]);
    expect(await names('?tag=support')).toEqual(['Ticket triage']);
    expect(await names('?search=triage')).toEqual(['Ticket triage']);
    expect((await admin.get(apiRoutes.promptTags)).body).toEqual({ tags: ['news', 'support'] });

    const viewer = await addMember(app, admin, 'viewer');
    expect((await viewer.get(apiRoutes.prompt(digest.id))).status).toBe(200);
    expect(
      (await viewer.write('post', apiRoutes.promptPreview, { content: promptInput(), values: { text: 'x' } }))
        .status,
    ).toBe(200);
    for (const [method, path, body] of [
      ['post', apiRoutes.prompts, promptInput({ name: 'V' })],
      ['put', apiRoutes.prompt(digest.id), { ...promptInput(), baseVersion: 1 }],
      ['post', apiRoutes.promptArchive(digest.id), undefined],
      ['post', apiRoutes.promptRestore(digest.id, 1), { baseVersion: 1 }],
      ['post', apiRoutes.promptDuplicate(digest.id), undefined],
      ['post', apiRoutes.promptPlayground(digest.id), { content: promptInput(), values: {}, baseVersion: 1 }],
    ] as const) {
      expect((await viewer.write(method, path, body)).status, `${method} ${path}`).toBe(403);
    }
  });
});

describe('render preview (P5-06)', () => {
  it('renders without calling AI and reports problems', async () => {
    const { systemPrompt, template, variables } = promptInput();
    const ok = await admin.write('post', apiRoutes.promptPreview, {
      content: { systemPrompt, template, variables },
      values: { text: 'Markets rallied' },
    });
    expect(ok.body).toEqual({
      system: 'You write for everyone.',
      user: 'Summarise: Markets rallied',
      errors: [],
      warnings: [],
    });

    const missing = await admin.write('post', apiRoutes.promptPreview, {
      content: {
        systemPrompt,
        template: 'Summarise: {{ text }} {{ other }}',
        variables: [
          ...variables,
          {
            name: 'unused',
            type: 'string',
            required: false,
            defaultValue: null,
            description: '',
            options: [],
          },
        ],
      },
      values: {},
    });
    expect(missing.body.errors.map((e: { message: string }) => e.message)).toEqual([
      'Template: Unknown variable "other"',
      'text is required',
    ]);
    expect(missing.body.warnings.map((w: { message: string }) => w.message)).toEqual([
      'unused is defined but not used in the template',
    ]);
  });
});

describe('playground (P5-07, P5-08)', () => {
  const jsonSettings = (connectionId: string, model: string) => ({
    connectionId,
    model,
    temperature: null,
    maxTokens: null,
    topP: null,
    outputFormat: 'json' as const,
    jsonSchema: {
      type: 'object',
      properties: { city: { type: 'string' } },
      required: ['city'],
      additionalProperties: false,
    },
  });

  it('runs the draft on the Mock provider with tokens, cost, latency and JSON validation', async () => {
    const connection = await mockConnection(admin);
    const prompt = await createPrompt(admin);
    const content = { ...promptInput(), settings: jsonSettings(connection.id, 'mock-json') };
    const res = await admin.write('post', apiRoutes.promptPlayground(prompt.id), {
      content,
      values: { text: 'Paris facts' },
      baseVersion: 1,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({
      baseVersion: 1,
      author: 'Ada Admin',
      connection: { id: connection.id, name: 'Mock', type: 'mock' },
      model: 'mock-json',
      renderedSystem: 'You write for everyone.',
      renderedUser: 'Summarise: Paris facts',
      output: '{"city":"sample"}',
      jsonValidation: { valid: true, errors: [] },
      error: null,
    });
    expect(res.body.usage.inputTokens).toBeGreaterThan(0);
    // Default mock price: $1 / $2 per million tokens → integer micro-USD.
    expect(res.body.costMicroUsd).toBe(res.body.usage.inputTokens + 2 * res.body.usage.outputTokens);
    expect(res.body.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it('shows schema violations in the result', async () => {
    const { app: fakeApp } = await buildTestApp(db, {
      createProviderAdapter: () => ({
        type: 'mock',
        generate: async (req) => ({
          text: '{"town":"Paris"}',
          finishReason: 'stop',
          usage: { inputTokens: 5, outputTokens: 3 },
          latencyMs: 7,
          model: req.model,
          providerRequestId: null,
        }),
        listModels: async () => [],
        testConnection: async () => ({ latencyMs: 1, modelCount: 0 }),
      }),
    });
    const client = new (admin.constructor as new (app: Express) => TestClient)(fakeApp);
    await client.login('admin@example.com');
    const connection = await mockConnection(client, 'Fake');
    const prompt = await createPrompt(client);
    const res = await client.write('post', apiRoutes.promptPlayground(prompt.id), {
      content: { ...promptInput(), settings: jsonSettings(connection.id, 'any') },
      values: { text: 'x' },
      baseVersion: 1,
    });
    expect(res.body.jsonValidation).toEqual({
      valid: false,
      errors: [
        { path: '', message: "must have required property 'city'" },
        { path: '', message: 'unexpected property "town"' },
      ],
    });
  });

  it('records provider errors and timeouts as results', async () => {
    const connection = await mockConnection(admin);
    const prompt = await createPrompt(admin);
    const run = (model: string) =>
      admin.write('post', apiRoutes.promptPlayground(prompt.id), {
        content: {
          ...promptInput(),
          settings: { ...promptInput().settings, connectionId: connection.id, model },
        },
        values: { text: 'x' },
        baseVersion: 1,
      });
    const limited = await run('mock-error-rate_limited');
    expect(limited.status).toBe(201);
    expect(limited.body).toMatchObject({
      output: '',
      costMicroUsd: null,
      error: { category: 'rate_limited', retryable: true },
    });
    // mock-slow takes 2 s; the test app's playground limit is 1 s.
    const slow = await run('mock-slow');
    expect(slow.body.error).toMatchObject({ category: 'timeout' });
  });

  it('validates values and keeps the last 20 runs', async () => {
    const connection = await mockConnection(admin);
    const prompt = await createPrompt(admin);
    const content = {
      ...promptInput(),
      settings: { ...promptInput().settings, connectionId: connection.id },
    };
    const missing = await admin.write('post', apiRoutes.promptPlayground(prompt.id), {
      content,
      values: {},
      baseVersion: 1,
    });
    expect(missing.status).toBe(400);
    expect(missing.body.error.details).toEqual([{ path: 'body.values.text', message: 'text is required' }]);
    const noConnection = await admin.write('post', apiRoutes.promptPlayground(prompt.id), {
      content: promptInput(),
      values: { text: 'x' },
      baseVersion: 1,
    });
    expect(noConnection.status).toBe(400);

    for (let i = 1; i <= 22; i += 1) {
      const res = await admin.write('post', apiRoutes.promptPlayground(prompt.id), {
        content,
        values: { text: `n${i}` },
        baseVersion: 1,
      });
      expect(res.status).toBe(201);
    }
    const history = await admin.get(apiRoutes.promptPlayground(prompt.id));
    expect(history.body.items).toHaveLength(20);
    expect(history.body.items[0].renderedUser).toBe('Summarise: n22');
    expect(history.body.items.at(-1).renderedUser).toBe('Summarise: n3');
  });
});

describe('import and export (P5-09)', () => {
  it('round-trips prompts, renames clashes and maps connections by name', async () => {
    const connection = await mockConnection(admin);
    const a = await createPrompt(admin, {
      settings: { ...promptInput().settings, connectionId: connection.id },
    });
    await createPrompt(admin, { name: 'Second' });

    const single = await admin.get(`${apiRoutes.promptExport}?ids=${a.id}`);
    expect(single.status).toBe(200);
    expect(single.headers['content-disposition']).toMatch(/attachment; filename="triggerx-prompts-/);
    const file = single.body as PromptExportFile;
    expect(file).toMatchObject({ format: 'triggerx.prompts', schemaVersion: 1 });
    expect(file.prompts[0]?.settings.connection).toEqual({ name: 'Mock', type: 'mock' });
    expect(JSON.stringify(file)).not.toContain(connection.id);

    const all = (await admin.get(apiRoutes.promptExport)).body as PromptExportFile;
    expect(all.prompts.map((p) => p.name)).toEqual(['Daily digest', 'Second']);

    const extra = {
      ...all.prompts[0]!,
      name: 'Fresh',
      settings: { ...all.prompts[0]!.settings, connection: { name: 'Gone', type: 'openai' as const } },
    };
    const imported = await admin.write('post', apiRoutes.promptImport, {
      ...all,
      prompts: [...all.prompts, extra, { ...extra }],
    });
    expect(imported.status, JSON.stringify(imported.body)).toBe(201);
    expect(
      imported.body.created.map((c: { name: string; renamedFrom: string | null }) => [c.name, c.renamedFrom]),
    ).toEqual([
      ['Daily digest (2)', 'Daily digest'],
      ['Second (2)', 'Second'],
      ['Fresh', null],
      ['Fresh (2)', 'Fresh'],
    ]);
    expect(imported.body.unmatchedConnections).toEqual(['Gone (openai)']);
    const copy = await admin.get(apiRoutes.prompt(imported.body.created[0].id));
    expect(copy.body.connection).toMatchObject({ id: connection.id });
    expect(await auditActions()).toContain('prompt.import');
  });

  it('imports nothing when any prompt is invalid or the format is unknown', async () => {
    await createPrompt(admin);
    const file = (await admin.get(apiRoutes.promptExport)).body as PromptExportFile;
    const broken = {
      ...file,
      prompts: [...file.prompts, { ...file.prompts[0]!, name: 'Broken', template: '{{ nope }}' }],
    };
    const res = await admin.write('post', apiRoutes.promptImport, broken);
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body.error.details)).toMatch(/body\.prompts\.1/);
    expect((await admin.get(apiRoutes.prompts)).body.total).toBe(1);
    expect((await admin.write('post', apiRoutes.promptImport, { ...file, schemaVersion: 2 })).status).toBe(
      400,
    );
    expect((await admin.write('post', apiRoutes.promptImport, { ...file, format: 'other' })).status).toBe(
      400,
    );
  });
});
