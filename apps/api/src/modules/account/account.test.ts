// Phase 11 account security: sessions (P11-07), two-factor sign-in (P11-07) and personal API
// tokens (P11-06).
import { totpCode, totpCounter } from '@triggerx/core';
import type { TestDatabase } from '@triggerx/db/testing';
import {
  SECURITY_SETTINGS_KEY,
  apiRoutes,
  apiTokenListSchema,
  createdApiTokenSchema,
  meResponseSchema,
  recoveryCodesSchema,
  sessionListSchema,
  twoFactorSetupSchema,
  twoFactorStatusSchema,
} from '@triggerx/shared';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import {
  TestClient,
  WEB_ORIGIN,
  addMember,
  bootstrapAdmin,
  buildTestApp,
  clearDatabase,
  openTestDatabase,
} from '../../test-helpers';

let db: TestDatabase;
beforeAll(async () => {
  db = await openTestDatabase(inject('mongoUri'), 'api_account');
});
afterAll(async () => {
  await db.dropAndClose();
});
beforeEach(async () => {
  await clearDatabase(db);
});

/** A clock the test moves forward, so TOTP codes fall into known 30-second steps. */
function testClock(start = Date.parse('2026-11-30T10:00:00Z')) {
  let t = start;
  return { now: () => new Date(t), advance: (ms: number) => (t += ms) };
}

const codeAt = (secret: string, at: Date) => totpCode(secret, totpCounter(at));

async function enableTwoFactor(client: TestClient, now: () => Date) {
  const setup = twoFactorSetupSchema.parse((await client.write('post', apiRoutes.twoFactorSetup)).body);
  expect(setup.otpauthUrl).toMatch(/^otpauth:\/\/totp\/TriggerX(:|%3A)/);
  const enabled = await client.write('post', apiRoutes.twoFactorEnable, {
    secret: setup.secret,
    code: codeAt(setup.secret, now()),
  });
  expect(enabled.status).toBe(200);
  return { secret: setup.secret, recoveryCodes: recoveryCodesSchema.parse(enabled.body).recoveryCodes };
}

describe('sessions (P11-07)', () => {
  it('lists your sessions and revokes one or all others', async () => {
    const { app } = await buildTestApp(db);
    const admin = await bootstrapAdmin(app);
    const laptop = new TestClient(app);
    await laptop.login('admin@example.com');
    const phone = new TestClient(app);
    await phone.login('admin@example.com');

    const list = sessionListSchema.parse((await admin.get(apiRoutes.mySessions)).body);
    expect(list.items).toHaveLength(3);
    expect(list.items.filter((s) => s.current)).toHaveLength(1);

    const laptopId = sessionListSchema
      .parse((await laptop.get(apiRoutes.mySessions)).body)
      .items.find((s) => s.current)?.id as string;
    expect((await admin.write('delete', apiRoutes.mySession(laptopId))).status).toBe(204);
    expect((await laptop.get(apiRoutes.auth.me)).status).toBe(401);
    expect((await admin.write('delete', apiRoutes.mySession(laptopId))).status).toBe(404);

    expect((await admin.write('delete', apiRoutes.myOtherSessions)).status).toBe(204);
    expect((await phone.get(apiRoutes.auth.me)).status).toBe(401);
    expect((await admin.get(apiRoutes.auth.me)).status).toBe(200);
    expect(sessionListSchema.parse((await admin.get(apiRoutes.mySessions)).body).items).toHaveLength(1);
  });

  it("cannot revoke another user's session", async () => {
    const { app } = await buildTestApp(db);
    const admin = await bootstrapAdmin(app);
    const viewer = await addMember(app, admin, 'viewer');
    const viewerSession = sessionListSchema.parse((await viewer.get(apiRoutes.mySessions)).body).items[0]?.id;
    expect((await admin.write('delete', apiRoutes.mySession(viewerSession as string))).status).toBe(404);
    expect((await viewer.get(apiRoutes.auth.me)).status).toBe(200);
  });
});

describe('two-factor sign-in (P11-07)', () => {
  it('enables TOTP, requires the second step at sign-in and refuses replayed codes', async () => {
    const clock = testClock();
    const { app } = await buildTestApp(db, { now: clock.now });
    const admin = await bootstrapAdmin(app);
    const { secret, recoveryCodes } = await enableTwoFactor(admin, clock.now);
    expect(recoveryCodes).toHaveLength(10);
    expect(twoFactorStatusSchema.parse((await admin.get(apiRoutes.twoFactor)).body)).toMatchObject({
      enabled: true,
      recoveryCodesLeft: 10,
    });
    // The secret is stored encrypted and never returned again.
    const stored = await db.connection.collection('users').findOne({ email: 'admin@example.com' });
    expect(String(stored?.totpSecret)).not.toContain(secret);

    const client = new TestClient(app);
    const login = await client.login('admin@example.com');
    expect(meResponseSchema.parse(login.body).security).toMatchObject({ mfaPending: true });
    // Half-signed-in: nothing but the second step (and sign-out) works.
    expect((await client.get(apiRoutes.prompts)).status).toBe(401);
    expect((await client.get(apiRoutes.auth.me)).status).toBe(200);

    // The code that enabled 2FA cannot be used again (same 30-second step).
    const replay = await client.write('post', apiRoutes.loginSecondFactor, {
      code: codeAt(secret, clock.now()),
    });
    expect(replay.status).toBe(400);

    clock.advance(30_000);
    const ok = await client.write('post', apiRoutes.loginSecondFactor, { code: codeAt(secret, clock.now()) });
    expect(ok.status).toBe(200);
    expect(meResponseSchema.parse(ok.body).security.mfaPending).toBe(false);
    expect((await client.get(apiRoutes.prompts)).status).toBe(200);

    const events = await db.connection.collection('auditEvents').find({ action: 'user.login_2fa' }).toArray();
    expect(events.map((e) => e.outcome).sort()).toEqual(['failure', 'success']);
  });

  it('accepts each recovery code once and lets you replace them', async () => {
    const clock = testClock();
    const { app } = await buildTestApp(db, { now: clock.now });
    const admin = await bootstrapAdmin(app);
    const { secret, recoveryCodes } = await enableTwoFactor(admin, clock.now);
    const code = recoveryCodes[0] as string;

    const first = new TestClient(app);
    await first.login('admin@example.com');
    expect((await first.write('post', apiRoutes.loginSecondFactor, { code })).status).toBe(200);
    const second = new TestClient(app);
    await second.login('admin@example.com');
    expect((await second.write('post', apiRoutes.loginSecondFactor, { code })).status).toBe(400);

    clock.advance(30_000);
    const replaced = await admin.write('post', apiRoutes.twoFactorRecoveryCodes, {
      code: codeAt(secret, clock.now()),
    });
    const fresh = recoveryCodesSchema.parse(replaced.body).recoveryCodes;
    expect(fresh).not.toContain(recoveryCodes[1]);
    expect((await second.write('post', apiRoutes.loginSecondFactor, { code: recoveryCodes[1] })).status).toBe(
      400,
    );
    expect((await second.write('post', apiRoutes.loginSecondFactor, { code: fresh[0] })).status).toBe(200);
  });

  it('ends the half-finished sign-in after too many wrong codes', async () => {
    const clock = testClock();
    const { app } = await buildTestApp(db, { now: clock.now });
    const admin = await bootstrapAdmin(app);
    await enableTwoFactor(admin, clock.now);
    const client = new TestClient(app);
    await client.login('admin@example.com');
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) {
      statuses.push((await client.write('post', apiRoutes.loginSecondFactor, { code: '000000' })).status);
    }
    expect(statuses).toEqual([400, 400, 400, 400, 429]);
    expect((await client.get(apiRoutes.auth.me)).status).toBe(401);
  });

  it('turns 2FA off only with the password, and not when the workspace requires it', async () => {
    const clock = testClock();
    const { app, repos } = await buildTestApp(db, { now: clock.now });
    const admin = await bootstrapAdmin(app);
    await enableTwoFactor(admin, clock.now);
    expect(
      (await admin.write('post', apiRoutes.twoFactorDisable, { password: 'wrong password!' })).status,
    ).toBe(400);

    expect((await admin.write('put', apiRoutes.securitySettings, { require2fa: true })).status).toBe(200);
    expect(
      (await admin.write('post', apiRoutes.twoFactorDisable, { password: 'correct horse battery staple' }))
        .status,
    ).toBe(409);

    const ws = (await repos.identity.getDefaultWorkspace())?._id.toString() as string;
    await repos.settings.set({ workspaceId: ws }, SECURITY_SETTINGS_KEY, { require2fa: false }, null);
    expect(
      (await admin.write('post', apiRoutes.twoFactorDisable, { password: 'correct horse battery staple' }))
        .status,
    ).toBe(204);
    expect(twoFactorStatusSchema.parse((await admin.get(apiRoutes.twoFactor)).body).enabled).toBe(false);
  });

  it('sends members without 2FA to setup when an admin requires it', async () => {
    const clock = testClock();
    const { app } = await buildTestApp(db, { now: clock.now });
    const admin = await bootstrapAdmin(app);
    const editor = await addMember(app, admin, 'editor');
    // Only admins may change the requirement.
    expect((await editor.write('put', apiRoutes.securitySettings, { require2fa: true })).status).toBe(403);
    expect((await admin.write('put', apiRoutes.securitySettings, { require2fa: true })).status).toBe(200);

    const blocked = await editor.get(apiRoutes.prompts);
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('two_factor_required');
    expect(
      meResponseSchema.parse((await editor.get(apiRoutes.auth.me)).body).security.twoFactorSetupRequired,
    ).toBe(true);
    await enableTwoFactor(editor, clock.now);
    expect((await editor.get(apiRoutes.prompts)).status).toBe(200);
  });
});

describe('personal API tokens (P11-06)', () => {
  const bearer = (app: Parameters<typeof request>[0], token: string) => ({
    get: (path: string) => request(app).get(path).set('authorization', `Bearer ${token}`),
    post: (path: string, body: object) =>
      request(app).post(path).set('authorization', `Bearer ${token}`).send(body),
  });

  it('creates a token shown once, stores only its hash and authenticates with it', async () => {
    const { app } = await buildTestApp(db);
    const admin = await bootstrapAdmin(app);
    const created = createdApiTokenSchema.parse(
      (
        await admin.write('post', apiRoutes.apiTokens, {
          name: 'CI',
          scopes: ['read', 'write'],
          expiresInDays: 30,
        })
      ).body,
    );
    expect(created.token).toMatch(/^tx_pat_/);
    expect(created.item.prefix).toBe(created.token.slice(0, 11));
    const raw = await db.connection.collection('apiTokens').findOne({});
    expect(JSON.stringify(raw)).not.toContain(created.token);
    // The listing never includes the token itself.
    expect(JSON.stringify((await admin.get(apiRoutes.apiTokens)).body)).not.toContain(created.token);

    const api = bearer(app, created.token);
    expect((await api.get(apiRoutes.prompts)).status).toBe(200);
    // No CSRF token or Origin needed: the bearer header cannot be forged cross-site.
    const prompt = await api.post(apiRoutes.prompts, {
      name: 'From CI',
      description: '',
      tags: [],
      content: { system: '', user: 'Hello' },
      variables: [],
      modelSettings: {
        providerConnectionId: null,
        model: null,
        temperature: null,
        maxTokens: null,
        topP: null,
        jsonMode: false,
      },
      outputFormat: 'text',
      jsonSchema: null,
    });
    expect([201, 400]).toContain(prompt.status);
    expect(prompt.status).not.toBe(403);
    const listed = apiTokenListSchema.parse((await admin.get(apiRoutes.apiTokens)).body);
    expect(listed.items[0]?.lastUsedAt).not.toBeNull();
  });

  it('enforces read-only scope, revocation, expiry and session-only routes', async () => {
    let t = Date.parse('2026-11-30T10:00:00Z');
    const { app } = await buildTestApp(db, { now: () => new Date(t) });
    const admin = await bootstrapAdmin(app);
    const ro = createdApiTokenSchema.parse(
      (await admin.write('post', apiRoutes.apiTokens, { name: 'Read', scopes: ['read'], expiresInDays: 1 }))
        .body,
    );
    const api = bearer(app, ro.token);
    expect((await api.get(apiRoutes.prompts)).status).toBe(200);
    const write = await api.post(apiRoutes.prompts, { name: 'x' });
    expect(write.status).toBe(403);
    expect(write.body.error.message).toMatch(/read-only/);
    // Account security is for signed-in people only.
    expect((await api.get(apiRoutes.apiTokens)).status).toBe(403);
    expect((await api.get(apiRoutes.mySessions)).status).toBe(403);

    const rw = createdApiTokenSchema.parse(
      (
        await admin.write('post', apiRoutes.apiTokens, {
          name: 'RW',
          scopes: ['write', 'read'],
          expiresInDays: null,
        })
      ).body,
    );
    t += 2 * 86_400_000;
    expect((await api.get(apiRoutes.prompts)).status).toBe(401);
    // A token without expiry outlives the browser session that created it.
    expect((await bearer(app, rw.token).get(apiRoutes.prompts)).status).toBe(200);
    await admin.login('admin@example.com');
    expect((await admin.write('delete', apiRoutes.apiToken(rw.item.id))).status).toBe(204);
    expect((await bearer(app, rw.token).get(apiRoutes.prompts)).status).toBe(401);
    expect((await admin.write('delete', apiRoutes.apiToken(rw.item.id))).status).toBe(404);
  });

  it('acts with the owner role and stops working when the owner is disabled', async () => {
    const { app } = await buildTestApp(db);
    const admin = await bootstrapAdmin(app);
    const viewer = await addMember(app, admin, 'viewer', 'vic@example.com');
    const token = createdApiTokenSchema.parse(
      (
        await viewer.write('post', apiRoutes.apiTokens, {
          name: 'mine',
          scopes: ['read', 'write'],
          expiresInDays: 7,
        })
      ).body,
    ).token;
    expect((await bearer(app, token).get(apiRoutes.users)).status).toBe(403);
    const users = (await admin.get(apiRoutes.users)).body.items as Array<{ id: string; email: string }>;
    const vic = users.find((u) => u.email === 'vic@example.com')?.id as string;
    await admin.write('patch', apiRoutes.user(vic), { status: 'disabled' });
    expect((await bearer(app, token).get(apiRoutes.prompts)).status).toBe(401);
  });

  it('rejects malformed and unknown bearer tokens without falling back to the cookie', async () => {
    const { app } = await buildTestApp(db);
    const admin = await bootstrapAdmin(app);
    const garbage = await admin.get(apiRoutes.prompts).set('authorization', 'Bearer nope');
    expect(garbage.status).toBe(401);
    const unknown = await request(app)
      .get(apiRoutes.prompts)
      .set('origin', WEB_ORIGIN)
      .set('authorization', `Bearer tx_pat_${'a'.repeat(43)}`);
    expect(unknown.status).toBe(401);
  });
});
