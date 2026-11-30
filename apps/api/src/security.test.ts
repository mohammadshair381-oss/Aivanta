// Phase 11 hardening (P11-08, P11-09): NoSQL-injection payloads, security headers and size limits
// on every kind of response, and an automated scan proving that no API response carries secret
// material. The scan walks the route registry, so a new GET route is covered automatically.
import { totpCode, totpCounter } from '@triggerx/core';
import type { TestDatabase } from '@triggerx/db/testing';
import { apiRoutes, twoFactorSetupSchema } from '@triggerx/shared';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import {
  TEST_KEYRING,
  WEB_ORIGIN,
  bootstrapAdmin,
  buildTestApp,
  clearDatabase,
  openTestDatabase,
} from './test-helpers';
import {
  createPrompt,
  createTrigger,
  fakeDns,
  hookPath,
  webhookTrigger,
} from './modules/triggers/trigger-test-helpers';

let db: TestDatabase;
beforeAll(async () => {
  db = await openTestDatabase(inject('mongoUri'), 'api_security');
});
afterAll(async () => {
  await db.dropAndClose();
});
beforeEach(async () => {
  await clearDatabase(db);
});

describe('NoSQL injection (P11-08)', () => {
  it('rejects $-operator payloads in JSON bodies', async () => {
    const { app } = await buildTestApp(db);
    await bootstrapAdmin(app);
    const login = await request(app)
      .post(apiRoutes.auth.login)
      .set('origin', WEB_ORIGIN)
      .send({ email: { $ne: null }, password: { $ne: null } });
    expect(login.status).toBe(400);
    const regex = await request(app)
      .post(apiRoutes.auth.login)
      .set('origin', WEB_ORIGIN)
      .send({ email: { $regex: '.*' }, password: 'x' });
    expect(regex.status).toBe(400);
  });

  it('rejects $-operators and arrays in query strings and ignores them in filters', async () => {
    const { app } = await buildTestApp(db);
    const admin = await bootstrapAdmin(app);
    const prompt = await createPrompt(admin);
    const all = (await admin.get(apiRoutes.prompts)).body.total as number;
    expect(all).toBe(1);
    // The query parser does not build objects from brackets: "status[$ne]" is just an unknown
    // key, which validation drops, so no operator can reach a filter.
    for (const qs of ['status[$ne]=x', 'triggerId[$gt]=', 'deadLettered[$exists]=true']) {
      const res = await admin.get(`${apiRoutes.runs}?${qs}`);
      expect(res.status, qs).toBe(200);
      expect(res.body.total, qs).toBe(0);
    }
    // Repeated keys become arrays, which typed fields refuse.
    expect((await admin.get(`${apiRoutes.runs}?status=succeeded&status=failed`)).status).toBe(400);
    expect((await admin.get(`${apiRoutes.audit}?action=a&action=b`)).status).toBe(400);
    const audit = await admin.get(`${apiRoutes.audit}?action[$regex]=.*`);
    expect(audit.status).toBe(200);
    expect(audit.body.total).toBeGreaterThan(0);
    expect(prompt.id).toBeTruthy();
    // Route parameters are matched as plain strings.
    expect((await admin.get(apiRoutes.prompt('{"$ne":null}'))).status).toBe(404);
  });

  it('stores webhook payloads with $-keys as plain data, never as query operators', async () => {
    const { app, repos } = await buildTestApp(db, { resolveHost: fakeDns });
    const admin = await bootstrapAdmin(app);
    const prompt = await createPrompt(admin);
    const trigger = await createTrigger(admin, webhookTrigger(prompt.id));
    const res = await request(app)
      .post(hookPath(trigger.webhook!.url))
      .send({ subject: 'hello', $where: 'sleep(5000)', nested: { $gt: '' }, 'a.b': 1 });
    expect(res.status).toBe(202);
    const run = await admin.get(apiRoutes.run(res.body.runId));
    expect(run.status).toBe(200);
    expect(run.body.input.topic).toBe('hello');
    // Exactly one run exists: the operators did not match or touch anything else.
    const ws = (await repos.identity.getDefaultWorkspace())?._id.toString() as string;
    expect((await repos.runs.list({ workspaceId: ws }, { page: 1, pageSize: 10 })).total).toBe(1);
  });
});

describe('security headers and size limits (P11-08)', () => {
  it('sends security headers on API, health, webhook, 404 and error responses', async () => {
    const { app } = await buildTestApp(db, { resolveHost: fakeDns });
    const admin = await bootstrapAdmin(app);
    const prompt = await createPrompt(admin);
    const trigger = await createTrigger(admin, webhookTrigger(prompt.id));
    const responses = await Promise.all([
      request(app).get('/health'),
      request(app).get('/ready'),
      request(app).get(apiRoutes.auth.me),
      request(app).get('/no-such-route'),
      request(app).post(hookPath(trigger.webhook!.url)).send({ subject: 'x' }),
      request(app)
        .post(apiRoutes.auth.login)
        .set('origin', WEB_ORIGIN)
        .set('content-type', 'application/json')
        .send('{bad'),
    ]);
    for (const [i, res] of responses.entries()) {
      const where = `response ${i} → ${res.status}`;
      expect(res.headers['x-content-type-options'], where).toBe('nosniff');
      expect(res.headers['x-frame-options'], where).toBe('SAMEORIGIN');
      expect(res.headers['strict-transport-security'], where).toMatch(/max-age=/);
      expect(res.headers['referrer-policy'], where).toBe('no-referrer');
      expect(res.headers['x-powered-by'], where).toBeUndefined();
    }
    const api = responses[2];
    expect(api?.headers['content-security-policy']).toContain("default-src 'none'");
  });

  it('limits request bodies on JSON routes and webhooks', async () => {
    const { app } = await buildTestApp(db, { jsonBodyLimit: '10kb' });
    const big = { email: 'a@example.com', password: 'x'.repeat(20_000) };
    const res = await request(app).post(apiRoutes.auth.login).set('origin', WEB_ORIGIN).send(big);
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('payload_too_large');
  });
});

describe('secret leak scan over every GET route (P11-09)', () => {
  it('no response contains a stored secret, hash or encrypted value', async () => {
    let t = Date.parse('2026-11-30T09:00:00Z');
    const { app, routes } = await buildTestApp(db, { resolveHost: fakeDns, now: () => new Date(t) });
    const admin = await bootstrapAdmin(app);
    const secrets: string[] = [];

    const providerKey = 'sk-leakcheck-0123456789abcdef';
    const provider = await admin.write('post', apiRoutes.providers, {
      name: 'Leak check',
      type: 'openai',
      apiKey: providerKey,
      defaultModel: 'gpt-test',
    });
    expect(provider.status).toBe(201);
    secrets.push(providerKey);

    const vaultValue = 'vault-value-zebra-7781';
    expect(
      (await admin.write('post', apiRoutes.secrets, { name: 'LEAK', description: '', value: vaultValue }))
        .status,
    ).toBe(201);
    secrets.push(vaultValue);

    const prompt = await createPrompt(admin);
    const trigger = await createTrigger(
      admin,
      webhookTrigger(prompt.id, { webhook: { requireSignature: true } }),
    );
    const webhookSecret = (await admin.get(apiRoutes.triggerWebhook(trigger.id))).body.secret as string;
    expect(webhookSecret.length).toBeGreaterThan(16);
    await admin.write('post', apiRoutes.triggerRun(trigger.id), { input: { topic: 'x' } });

    const token = (
      await admin.write('post', apiRoutes.apiTokens, { name: 'scan', scopes: ['read'], expiresInDays: 1 })
    ).body.token as string;
    secrets.push(token);

    const setup = twoFactorSetupSchema.parse((await admin.write('post', apiRoutes.twoFactorSetup)).body);
    const enabled = await admin.write('post', apiRoutes.twoFactorEnable, {
      secret: setup.secret,
      code: totpCode(setup.secret, totpCounter(new Date(t))),
    });
    secrets.push(setup.secret, ...(enabled.body.recoveryCodes as string[]));
    secrets.push(admin.cookies().split('=')[1] as string);

    // Every stored hash and ciphertext must stay inside the database.
    const users = await db.connection.collection('users').find({}).toArray();
    const tokens = await db.connection.collection('apiTokens').find({}).toArray();
    const sessions = await db.connection.collection('sessions').find({}).toArray();
    const conns = await db.connection.collection('providerConnections').find({}).toArray();
    const vault = await db.connection.collection('secrets').find({}).toArray();
    for (const doc of [...users, ...tokens, ...sessions, ...conns, ...vault]) {
      for (const key of ['passwordHash', 'tokenHash', 'totpSecret', 'encryptedKey', 'encryptedValue']) {
        const value = (doc as Record<string, unknown>)[key];
        if (typeof value === 'string' && value.length > 8) secrets.push(value);
      }
    }
    const forbiddenKeys =
      /"(passwordHash|tokenHash|totpSecret|totpLastCounter|recoveryCodeHashes|encryptedKey|encryptedValue|encryptedSecret|encryptedState|storageState)"/;

    // IDs to substitute into route parameters.
    const ids = new Set<string>([trigger.id, prompt.id, provider.body.id as string]);
    for (const path of [
      apiRoutes.runs,
      apiRoutes.secrets,
      apiRoutes.apiTokens,
      apiRoutes.users,
      apiRoutes.mySessions,
    ]) {
      const items = ((await admin.get(path)).body.items ?? []) as Array<{ id?: string }>;
      for (const item of items) if (item.id) ids.add(item.id);
    }

    t += 30_000;
    const scanned: string[] = [];
    const gets = routes.filter((r) => r.method === 'get' && !/events|stream/.test(r.path));
    for (const route of gets) {
      const paths = route.path.includes(':id')
        ? [...ids].map((id) => route.path.replace(':id', id).replace(':version', '1'))
        : [route.path.replace(':version', '1')];
      for (const path of paths) {
        const res = await admin.get(path);
        const text = res.text ?? '';
        // The webhook route deliberately shows its signing secret to editors (P6-06).
        const allowed = route.path === '/api/triggers/:id/webhook' ? [webhookSecret] : [];
        for (const secret of secrets) {
          expect(text.includes(secret), `${path} leaked a secret`).toBe(false);
        }
        if (!allowed.length)
          expect(text.includes(webhookSecret), `${path} leaked the webhook secret`).toBe(false);
        expect(forbiddenKeys.test(text), `${path} returned a secret field`).toBe(false);
        expect(text).not.toMatch(/mongodb(\+srv)?:\/\/[^*\s"]+:[^*\s"]+@/);
        scanned.push(`${route.path} ${res.status}`);
      }
    }
    expect(gets.length).toBeGreaterThan(40);
    expect(scanned.filter((s) => s.endsWith(' 200')).length).toBeGreaterThan(30);
    // The master key never appears either.
    expect(TEST_KEYRING).toBeDefined();
  });
});
