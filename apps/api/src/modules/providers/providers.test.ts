import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Writable } from 'node:stream';
import type { ResolveHost } from '@triggerx/core';
import { createLogger } from '@triggerx/core/logger';
import { providerKeyAad } from '@triggerx/db';
import type { TestDatabase } from '@triggerx/db/testing';
import { apiRoutes, type ProviderConnection, type ProviderTestResult } from '@triggerx/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { DEFAULT_PROVIDER_SETTINGS } from '../../config';
import {
  TEST_KEYRING,
  type TestClient,
  addMember,
  bootstrapAdmin,
  buildTestApp,
  clearDatabase,
  openTestDatabase,
} from '../../test-helpers';

const SECRET = 'sk-live-THIS-MUST-NEVER-LEAK-1234';

// Public hostnames resolve through this fake, so tests never touch real DNS.
const fakeDns: ResolveHost = async (host) => {
  const table: Record<string, string[]> = {
    'llm.example.com': ['93.184.216.34'],
    'internal.example.com': ['10.0.0.8'],
    'metadata.example.com': ['169.254.169.254'],
  };
  const found = table[host];
  if (!found) throw new Error('ENOTFOUND');
  return found;
};

/** A local OpenAI-compatible server whose behaviour each test controls. */
let upstream: Server;
let upstreamUrl: string;
let upstreamHits = 0;
let upstreamHandler: (req: IncomingMessage, res: ServerResponse) => void;

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

const modelsOk = (_req: IncomingMessage, res: ServerResponse) =>
  json(res, 200, {
    object: 'list',
    data: [
      { id: 'llama3', object: 'model', created: 1, owned_by: 'me' },
      { id: 'qwen', object: 'model', created: 1, owned_by: 'me' },
    ],
  });

let db: TestDatabase;
const logLines: string[] = [];

beforeAll(async () => {
  db = await openTestDatabase(inject('mongoUri'), 'api_providers');
  upstream = createServer((req, res) => {
    upstreamHits += 1;
    upstreamHandler(req, res);
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/v1`;
});

afterAll(async () => {
  upstream.closeAllConnections();
  await new Promise((resolve) => upstream.close(resolve));
  await db.dropAndClose();
});

beforeEach(async () => {
  await clearDatabase(db);
  upstreamHits = 0;
  upstreamHandler = modelsOk;
  logLines.length = 0;
});

afterEach(() => {
  // P4-04: the key must never appear in any log line.
  expect(logLines.join('\n')).not.toContain(SECRET);
});

async function setup(options: Parameters<typeof buildTestApp>[1] = {}) {
  const logger = createLogger({
    service: 'api-test',
    level: 'trace',
    destination: new Writable({
      write(chunk, _enc, done) {
        logLines.push(String(chunk));
        done();
      },
    }),
  });
  const built = await buildTestApp(db, { resolveHost: fakeDns, logger, ...options });
  const admin = await bootstrapAdmin(built.app);
  return { ...built, admin };
}

async function allowPrivate(admin: TestClient) {
  const res = await admin.write('patch', apiRoutes.workspaceSettings, { allowPrivateNetworkProviders: true });
  expect(res.status).toBe(200);
}

describe('provider connections API', () => {
  it('encrypts the key, masks it in responses and never returns it (P4-04/P4-05)', async () => {
    const { admin, repos } = await setup();
    const created = await admin.write('post', apiRoutes.providers, {
      name: 'OpenAI main',
      type: 'openai',
      apiKey: SECRET,
      defaultModel: 'gpt-test',
      defaultParams: { temperature: 0.3 },
    });
    expect(created.status).toBe(201);
    const body = created.body as ProviderConnection;
    expect(body).toMatchObject({
      name: 'OpenAI main',
      type: 'openai',
      keyPreview: 'sk-…1234',
      defaultModel: 'gpt-test',
      defaultParams: { temperature: 0.3, maxTokens: null, topP: null },
      enabled: true,
      status: 'untested',
      baseUrl: null,
    });
    expect(JSON.stringify(created.body)).not.toContain(SECRET);

    const listed = await admin.get(apiRoutes.providers);
    expect(JSON.stringify(listed.body)).not.toContain(SECRET);
    const fetched = await admin.get(apiRoutes.provider(body.id));
    expect(JSON.stringify(fetched.body)).not.toContain(SECRET);

    const ctx = { workspaceId: admin.me!.workspace.id };
    const stored = await repos.providers.getWithSecret(ctx, body.id);
    expect(stored!.encryptedApiKey).toMatch(/^v1\.test\./);
    expect(stored!.encryptedApiKey).not.toContain(SECRET);
    expect(TEST_KEYRING.decrypt(stored!.encryptedApiKey!, providerKeyAad(ctx.workspaceId, body.id))).toBe(
      SECRET,
    );

    const audit = await repos.audit.list(ctx, { action: 'provider.create' });
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toContain(SECRET);
  });

  it('updates fields, replaces or keeps the key, and deletes', async () => {
    const { admin, repos } = await setup();
    const { body } = await admin.write('post', apiRoutes.providers, {
      name: 'Claude',
      type: 'anthropic',
      apiKey: 'sk-ant-original-0000',
    });
    const id = (body as ProviderConnection).id;

    const renamed = await admin.write('patch', apiRoutes.provider(id), {
      name: 'Claude prod',
      enabled: false,
    });
    expect(renamed.body).toMatchObject({ name: 'Claude prod', enabled: false, keyPreview: 'sk-…0000' });

    const rekeyed = await admin.write('patch', apiRoutes.provider(id), { apiKey: 'sk-ant-replaced-9999' });
    expect(rekeyed.body).toMatchObject({ keyPreview: 'sk-…9999', status: 'untested' });

    const removeRequired = await admin.write('patch', apiRoutes.provider(id), { removeApiKey: true });
    expect(removeRequired.status).toBe(400);

    const officialBase = await admin.write('patch', apiRoutes.provider(id), {
      baseUrl: 'https://llm.example.com/v1',
    });
    expect(officialBase.status).toBe(400);

    const ctx = { workspaceId: admin.me!.workspace.id };
    const actions = (await repos.audit.list(ctx)).map((e) => e.action);
    expect(actions).toEqual(expect.arrayContaining(['provider.create', 'provider.update']));

    expect((await admin.write('delete', apiRoutes.provider(id))).status).toBe(204);
    expect((await admin.get(apiRoutes.provider(id))).status).toBe(404);
    expect(await repos.providers.getWithSecret(ctx, id)).toBeNull();
  });

  it('validates provider-specific input and unique names', async () => {
    const { admin } = await setup();
    const noKey = await admin.write('post', apiRoutes.providers, { name: 'X', type: 'gemini' });
    expect(noKey.status).toBe(400);
    const noBase = await admin.write('post', apiRoutes.providers, { name: 'X', type: 'openai_compatible' });
    expect(noBase.status).toBe(400);
    const base = await admin.write('post', apiRoutes.providers, {
      name: 'X',
      type: 'openai',
      apiKey: 'sk-1234567890ab',
      baseUrl: 'https://llm.example.com',
    });
    expect(base.status).toBe(400);
    expect((await admin.write('post', apiRoutes.providers, { name: 'Mock', type: 'mock' })).status).toBe(201);
    const dup = await admin.write('post', apiRoutes.providers, { name: 'mock', type: 'mock' });
    expect(dup.status).toBe(409);
  });

  it('lets viewers read but only admins and editors change connections', async () => {
    const { app, admin } = await setup();
    const editor = await addMember(app, admin, 'editor');
    const viewer = await addMember(app, admin, 'viewer');
    const created = await editor.write('post', apiRoutes.providers, { name: 'Mock', type: 'mock' });
    expect(created.status).toBe(201);
    const id = (created.body as ProviderConnection).id;
    expect((await viewer.get(apiRoutes.providers)).body.items).toHaveLength(1);
    expect((await viewer.write('post', apiRoutes.providers, { name: 'V', type: 'mock' })).status).toBe(403);
    expect((await viewer.write('patch', apiRoutes.provider(id), { enabled: false })).status).toBe(403);
    expect((await viewer.write('post', apiRoutes.providerTest(id))).status).toBe(403);
    expect((await viewer.write('delete', apiRoutes.provider(id))).status).toBe(403);
    expect((await editor.write('patch', apiRoutes.provider(id), { enabled: false })).status).toBe(200);
  });

  it('refuses to store keys when no master key is configured', async () => {
    const { admin } = await setup({ config: { keyring: null } });
    const res = await admin.write('post', apiRoutes.providers, {
      name: 'OpenAI',
      type: 'openai',
      apiKey: 'sk-1234567890abcd',
    });
    expect(res.status).toBe(503);
    expect(res.body.error.message).toMatch(/TRIGGERX_MASTER_KEY/);
    expect((await admin.write('post', apiRoutes.providers, { name: 'Mock', type: 'mock' })).status).toBe(201);
  });
});

describe('base URL guard (P4-09)', () => {
  it('allows public endpoints and blocks private ones until an admin opts in', async () => {
    const { admin } = await setup();
    const publicHost = await admin.write('post', apiRoutes.providers, {
      name: 'Hosted',
      type: 'openai_compatible',
      baseUrl: 'https://llm.example.com/v1',
    });
    expect(publicHost.status).toBe(201);

    for (const baseUrl of [upstreamUrl, 'http://internal.example.com/v1', 'http://[::1]:11434/v1']) {
      const res = await admin.write('post', apiRoutes.providers, {
        name: 'Local',
        type: 'openai_compatible',
        baseUrl,
      });
      expect(res.status, baseUrl).toBe(400);
      expect(JSON.stringify(res.body.error.details)).toMatch(/private/);
    }
    const ftp = await admin.write('post', apiRoutes.providers, {
      name: 'Ftp',
      type: 'openai_compatible',
      baseUrl: 'ftp://llm.example.com',
    });
    expect(ftp.status).toBe(400);

    await allowPrivate(admin);
    const local = await admin.write('post', apiRoutes.providers, {
      name: 'Local',
      type: 'openai_compatible',
      baseUrl: upstreamUrl,
    });
    expect(local.status).toBe(201);

    // Link-local / cloud metadata stays blocked even with private networks allowed.
    for (const baseUrl of ['http://169.254.169.254/v1', 'http://metadata.example.com/v1']) {
      const res = await admin.write('post', apiRoutes.providers, {
        name: 'Meta',
        type: 'openai_compatible',
        baseUrl,
      });
      expect(res.status, baseUrl).toBe(400);
    }
  });

  it('re-checks the base URL at call time', async () => {
    const { admin } = await setup();
    await allowPrivate(admin);
    const { body } = await admin.write('post', apiRoutes.providers, {
      name: 'Local',
      type: 'openai_compatible',
      baseUrl: upstreamUrl,
    });
    await admin.write('patch', apiRoutes.workspaceSettings, { allowPrivateNetworkProviders: false });
    const res = await admin.write('post', apiRoutes.providerTest((body as ProviderConnection).id));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: false, error: { category: 'invalid_request' } });
    expect(upstreamHits).toBe(0);
  });
});

describe('test connection (P4-06) and model listing (P4-07)', () => {
  async function localConnection(options: Parameters<typeof setup>[0] = {}) {
    const ctx = await setup(options);
    await allowPrivate(ctx.admin);
    const { body } = await ctx.admin.write('post', apiRoutes.providers, {
      name: 'Local',
      type: 'openai_compatible',
      baseUrl: upstreamUrl,
      apiKey: SECRET,
    });
    return { ...ctx, id: (body as ProviderConnection).id };
  }

  it('reports success with latency and model count, and sends the decrypted key', async () => {
    let auth = '';
    upstreamHandler = (req, res) => {
      auth = req.headers.authorization ?? '';
      modelsOk(req, res);
    };
    const { admin, id } = await localConnection();
    const res = await admin.write('post', apiRoutes.providerTest(id));
    expect(res.status).toBe(200);
    const result = res.body as ProviderTestResult;
    expect(result).toMatchObject({
      ok: true,
      modelCount: 2,
      error: null,
      connection: { status: 'ok', lastError: null },
    });
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
    expect(auth).toBe(`Bearer ${SECRET}`);
  });

  it('returns a normalized error and records it on the connection', async () => {
    upstreamHandler = (_req, res) => json(res, 401, { error: { message: 'Invalid API key' } });
    const { admin, id, repos } = await localConnection();
    const res = await admin.write('post', apiRoutes.providerTest(id));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      ok: false,
      latencyMs: null,
      error: { category: 'auth', retryable: false },
      connection: { status: 'error' },
    });
    expect(res.body.connection.lastError).toMatch(/API key/);
    const failures = await repos.audit.list(
      { workspaceId: admin.me!.workspace.id },
      { action: 'provider.test' },
    );
    expect(failures[0]?.outcome).toBe('failure');
  });

  it('enforces the interactive timeout', async () => {
    upstreamHandler = () => undefined; // never answers
    const { admin, id } = await localConnection({
      config: { providers: { ...DEFAULT_PROVIDER_SETTINGS, testTimeoutMs: 150 } },
    });
    const res = await admin.write('post', apiRoutes.providerTest(id));
    expect(res.body).toMatchObject({ ok: false, error: { category: 'timeout', retryable: true } });
  });

  it('tests the mock provider without any network', async () => {
    const { admin } = await setup();
    const { body } = await admin.write('post', apiRoutes.providers, { name: 'Mock', type: 'mock' });
    const res = await admin.write('post', apiRoutes.providerTest((body as ProviderConnection).id));
    expect(res.body).toMatchObject({ ok: true, connection: { status: 'ok' } });
    expect(res.body.modelCount).toBeGreaterThan(0);
  });

  it('caches model lists for the configured TTL (1 h by default), refreshes on demand and falls back to the cache on errors', async () => {
    let clock = new Date('2099-01-01T00:00:00Z');
    // A 10-minute TTL keeps the fake clock inside the test session's idle timeout.
    const { admin, id } = await localConnection({
      now: () => clock,
      config: { providers: { ...DEFAULT_PROVIDER_SETTINGS, modelsCacheTtlMs: 10 * 60_000 } },
    });

    const first = await admin.get(apiRoutes.providerModels(id));
    expect(first.body).toMatchObject({ cached: false, error: null });
    expect(first.body.models.map((m: { id: string }) => m.id)).toEqual(['llama3', 'qwen']);
    expect(upstreamHits).toBe(1);

    clock = new Date(clock.getTime() + 5 * 60_000);
    const second = await admin.get(apiRoutes.providerModels(id));
    expect(second.body).toMatchObject({ cached: true });
    expect(upstreamHits).toBe(1);

    await admin.get(`${apiRoutes.providerModels(id)}?refresh=true`);
    expect(upstreamHits).toBe(2);

    clock = new Date(clock.getTime() + 11 * 60_000);
    upstreamHandler = (_req, res) => json(res, 503, { error: { message: 'down' } });
    const stale = await admin.get(apiRoutes.providerModels(id));
    expect(upstreamHits).toBe(3);
    expect(stale.body).toMatchObject({ cached: true, error: { category: 'provider_unavailable' } });
    expect(stale.body.models).toHaveLength(2);
  });

  it('rate-limits interactive provider calls per IP', async () => {
    const { admin } = await setup({
      config: { rateLimits: { authPer15Min: 1_000, apiPerMinute: 10_000, providerCallsPerMinute: 2 } },
    });
    const { body } = await admin.write('post', apiRoutes.providers, { name: 'Mock', type: 'mock' });
    const id = (body as ProviderConnection).id;
    const statuses = [];
    for (let i = 0; i < 3; i += 1)
      statuses.push((await admin.write('post', apiRoutes.providerTest(id))).status);
    expect(statuses).toEqual([200, 200, 429]);
  });
});

describe('pricing table (P4-08)', () => {
  it('returns defaults, lets admins replace it and validates entries', async () => {
    const { app, admin } = await setup();
    const editor = await addMember(app, admin, 'editor');
    const initial = await editor.get(apiRoutes.pricing);
    expect(initial.body).toMatchObject({ updatedAt: null });
    expect(initial.body.entries).toContainEqual({
      provider: 'mock',
      model: 'mock-*',
      inputUsdPerMTok: 1,
      outputUsdPerMTok: 2,
    });

    const entries = [{ provider: 'openai', model: 'gpt-x*', inputUsdPerMTok: 2.5, outputUsdPerMTok: 10 }];
    expect((await editor.write('put', apiRoutes.pricing, { entries })).status).toBe(403);
    const saved = await admin.write('put', apiRoutes.pricing, { entries });
    expect(saved.status).toBe(200);
    expect(saved.body.entries).toEqual(entries);
    expect(saved.body.updatedAt).not.toBeNull();

    const duplicate = await admin.write('put', apiRoutes.pricing, { entries: [...entries, ...entries] });
    expect(duplicate.status).toBe(400);
    const negative = await admin.write('put', apiRoutes.pricing, {
      entries: [{ provider: 'openai', model: 'x', inputUsdPerMTok: -1, outputUsdPerMTok: 0 }],
    });
    expect(negative.status).toBe(400);
    const badPattern = await admin.write('put', apiRoutes.pricing, {
      entries: [{ provider: 'openai', model: 'a*b', inputUsdPerMTok: 1, outputUsdPerMTok: 1 }],
    });
    expect(badPattern.status).toBe(400);
  });
});
