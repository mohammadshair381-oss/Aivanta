import { Writable } from 'node:stream';
import { createLogger } from '@triggerx/core/logger';
import type { TestDatabase } from '@triggerx/db/testing';
import { apiRoutes, meResponseSchema, registrationStatusSchema } from '@triggerx/shared';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import {
  STRONG_PASSWORD,
  TestClient,
  WEB_ORIGIN,
  addMember,
  bootstrapAdmin,
  buildTestApp,
  clearDatabase,
  openTestDatabase,
} from '../../test-helpers';

// Fake clocks start in the future: MongoDB's TTL monitor uses the real clock and would delete
// sessions and counters whose expiry lies in the real past while a test is running.
let db: TestDatabase;

beforeAll(async () => {
  db = await openTestDatabase(inject('mongoUri'), 'api_auth');
});
afterAll(async () => {
  await db.dropAndClose();
});
beforeEach(async () => {
  await clearDatabase(db);
});

const auditActions = async () =>
  (await db.connection.collection('auditEvents').find({}).sort({ createdAt: 1 }).toArray()).map(
    (e) => `${e.action}:${e.outcome}`,
  );

describe('registration and bootstrap (P3-04)', () => {
  it('makes the first account the workspace admin, then closes registration', async () => {
    const { app } = await buildTestApp(db);
    const before = registrationStatusSchema.parse((await request(app).get(apiRoutes.auth.registration)).body);
    expect(before).toEqual({ bootstrap: true, open: true });

    const admin = new TestClient(app);
    const res = await admin.register({ name: 'Ada', email: 'Ada@Example.com' });
    expect(res.status).toBe(201);
    const me = meResponseSchema.parse(res.body);
    expect(me.user).toMatchObject({ email: 'ada@example.com', role: 'admin', status: 'active' });
    expect(me.workspace.name).toBe('My workspace');

    expect((await request(app).get(apiRoutes.auth.registration)).body).toEqual({
      bootstrap: false,
      open: false,
    });
    const second = await new TestClient(app).register({ name: 'Bob', email: 'bob@example.com' });
    expect(second.status).toBe(403);
    expect(second.body.error.message).toMatch(/Registration is closed/);
    expect(await auditActions()).toEqual(['workspace.bootstrap:success', 'user.register:success']);
  });

  it('lets people join as viewers when an admin opens registration', async () => {
    const { app } = await buildTestApp(db);
    const admin = await bootstrapAdmin(app);
    expect(
      (await admin.write('patch', apiRoutes.workspaceSettings, { registrationOpen: true })).body,
    ).toEqual({ registrationOpen: true, allowPrivateNetworkProviders: false });

    const res = await new TestClient(app).register({ name: 'Vic', email: 'vic@example.com' });
    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe('viewer');
    const duplicate = await new TestClient(app).register({ name: 'Vic 2', email: 'VIC@example.com' });
    expect(duplicate.status).toBe(409);
  });

  it('rejects weak passwords and invalid input with field details', async () => {
    const { app } = await buildTestApp(db);
    const res = await new TestClient(app).register({ name: '', email: 'not-an-email', password: 'short' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_failed');
    expect(res.body.error.details.map((d: { path: string }) => d.path).sort()).toEqual([
      'body.email',
      'body.name',
      'body.password',
    ]);
  });
});

describe('sessions (P3-05, P3-06)', () => {
  it('sets an httpOnly, SameSite=Lax session cookie and stores only a hash of the token', async () => {
    const { app } = await buildTestApp(db);
    await bootstrapAdmin(app);
    const res = await new TestClient(app).login('admin@example.com');
    expect(res.status).toBe(200);
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toMatch(/^tx_session=[A-Za-z0-9_-]{43};/);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Path=/');
    expect(cookie).not.toContain('Secure');

    const token = /^tx_session=([^;]+)/.exec(cookie)?.[1] as string;
    const stored = await db.connection.collection('sessions').find({}).toArray();
    expect(stored.every((s) => s.tokenHash !== token && /^[a-f0-9]{64}$/.test(s.tokenHash))).toBe(true);
  });

  it('uses a Secure __Host- cookie when configured for HTTPS', async () => {
    const { app } = await buildTestApp(db, {
      config: {
        session: {
          idleTimeoutMs: 3_600_000,
          maxAgeMs: 86_400_000,
          touchIntervalMs: 60_000,
          cookieName: '__Host-tx_session',
          cookieSecure: true,
        },
      },
    });
    const res = await new TestClient(app).register({ name: 'Ada', email: 'ada@example.com' });
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toMatch(/^__Host-tx_session=/);
    expect(cookie).toContain('Secure');
  });

  it('logout invalidates the session on the server, not just the cookie', async () => {
    const { app } = await buildTestApp(db);
    const admin = await bootstrapAdmin(app);
    const cookie = String((await admin.login('admin@example.com')).headers['set-cookie']).split(
      ';',
    )[0] as string;

    expect((await admin.write('post', apiRoutes.auth.logout)).status).toBe(204);
    // Replaying the old cookie no longer works.
    const replay = await request(app).get(apiRoutes.auth.me).set('Cookie', cookie);
    expect(replay.status).toBe(401);
    expect(await auditActions()).toContain('user.logout:success');
  });

  it('expires sessions after inactivity and at the absolute limit, sliding on activity', async () => {
    let now = new Date('2099-06-01T00:00:00Z');
    const { app } = await buildTestApp(db, {
      now: () => now,
      config: {
        session: {
          idleTimeoutMs: 30 * 60_000,
          maxAgeMs: 2 * 3_600_000,
          touchIntervalMs: 60_000,
          cookieName: 'tx_session',
          cookieSecure: false,
        },
      },
    });
    const admin = await bootstrapAdmin(app);
    const advance = (minutes: number) => (now = new Date(now.getTime() + minutes * 60_000));

    // Activity every 20 minutes keeps the session alive past the 30-minute idle timeout...
    for (let i = 0; i < 5; i += 1) {
      advance(20);
      expect((await admin.get(apiRoutes.auth.me)).status).toBe(200);
    }
    // ...but never beyond the 2-hour absolute lifetime.
    advance(25);
    expect((await admin.get(apiRoutes.auth.me)).status).toBe(401);

    const other = new TestClient(app);
    await other.login('admin@example.com');
    advance(31);
    expect((await other.get(apiRoutes.auth.me)).status).toBe(401);
  });

  it('never returns or logs passwords and hashes', async () => {
    const lines: string[] = [];
    const logger = createLogger({
      service: 'api-test',
      level: 'trace',
      destination: new Writable({ write: (chunk, _enc, cb) => (lines.push(String(chunk)), cb()) }),
    });
    const { app } = await buildTestApp(db, { logger });
    const admin = await bootstrapAdmin(app);
    const responses = [
      await admin.get(apiRoutes.auth.me),
      await admin.get(apiRoutes.users),
      await admin.login('admin@example.com'),
      await new TestClient(app).login('admin@example.com', 'wrong password!!'),
    ];
    const everything = JSON.stringify(responses.map((r) => r.body)) + lines.join('');
    expect(everything).not.toContain(STRONG_PASSWORD);
    expect(everything).not.toContain('wrong password!!');
    expect(everything).not.toMatch(/\$argon2id\$/);
    expect(everything).not.toMatch(/passwordHash/);
  });
});

describe('sign-in protection (P3-08)', () => {
  it('uses one generic message for unknown emails, wrong passwords and disabled accounts', async () => {
    const { app } = await buildTestApp(db);
    const admin = await bootstrapAdmin(app);
    const viewer = await addMember(app, admin, 'viewer', 'viewer@example.com');
    await admin.write('patch', `${apiRoutes.users}/${viewer.me?.user.id}`, { status: 'disabled' });

    const attempts = await Promise.all([
      new TestClient(app).login('nobody@example.com'),
      new TestClient(app).login('admin@example.com', 'wrong password!!'),
      new TestClient(app).login('viewer@example.com'),
    ]);
    for (const res of attempts) {
      expect(res.status).toBe(401);
      expect(res.body.error.message).toBe('Invalid email or password');
    }
  });

  it('locks an account after 5 consecutive failures — also for unknown emails, so nothing is revealed', async () => {
    let now = new Date('2099-06-01T00:00:00Z');
    const { app } = await buildTestApp(db, { now: () => now });
    await bootstrapAdmin(app);

    for (const email of ['admin@example.com', 'ghost@example.com']) {
      const statuses: number[] = [];
      for (let i = 0; i < 6; i += 1)
        statuses.push((await new TestClient(app).login(email, 'wrong password!!')).status);
      expect(statuses).toEqual([401, 401, 401, 401, 429, 429]);
    }
    // While locked, even the right password is refused.
    const locked = await new TestClient(app).login('admin@example.com');
    expect(locked.status).toBe(429);
    expect(locked.body.error.message).toMatch(/Too many sign-in attempts/);

    now = new Date(now.getTime() + 16 * 60_000);
    expect((await new TestClient(app).login('admin@example.com')).status).toBe(200);
    expect(await auditActions()).toContain('user.lockout:failure');
  });

  it('resets the failure count after a successful sign-in (failures must be consecutive)', async () => {
    const { app } = await buildTestApp(db);
    await bootstrapAdmin(app);
    for (let round = 0; round < 3; round += 1) {
      for (let i = 0; i < 3; i += 1) await new TestClient(app).login('admin@example.com', 'wrong password!!');
      expect((await new TestClient(app).login('admin@example.com')).status).toBe(200);
    }
  });

  it('rate-limits sign-in attempts per IP address', async () => {
    const { app } = await buildTestApp(db, {
      config: { rateLimits: { authPer15Min: 3, apiPerMinute: 10_000, providerCallsPerMinute: 1_000 } },
    });
    const statuses: number[] = [];
    for (let i = 0; i < 4; i += 1)
      statuses.push((await new TestClient(app).login(`u${i}@example.com`)).status);
    expect(statuses).toEqual([401, 401, 401, 429]);
    const limited = await new TestClient(app).login('again@example.com');
    expect(limited.body.error.code).toBe('rate_limited');
    expect(limited.headers['ratelimit-policy'] ?? limited.headers.ratelimit).toBeDefined();
  });
});

describe('profile and password (P3-10)', () => {
  it('updates the profile and rejects unknown timezones', async () => {
    const { app } = await buildTestApp(db);
    const admin = await bootstrapAdmin(app);
    const ok = await admin.write('patch', apiRoutes.profile, { name: 'Ada L.', timezone: 'Europe/Berlin' });
    expect(ok.status).toBe(200);
    expect(ok.body.user).toMatchObject({ name: 'Ada L.', timezone: 'Europe/Berlin' });
    const bad = await admin.write('patch', apiRoutes.profile, { name: 'Ada', timezone: 'Mars/Olympus' });
    expect(bad.status).toBe(400);
  });

  it('changes the password, keeps this session and signs out every other one', async () => {
    const { app } = await buildTestApp(db);
    const admin = await bootstrapAdmin(app);
    const otherDevice = new TestClient(app);
    await otherDevice.login('admin@example.com');

    const wrong = await admin.write('post', apiRoutes.password, {
      currentPassword: 'not it at all',
      newPassword: 'a brand new passphrase',
    });
    expect(wrong.status).toBe(400);

    const ok = await admin.write('post', apiRoutes.password, {
      currentPassword: STRONG_PASSWORD,
      newPassword: 'a brand new passphrase',
    });
    expect(ok.status).toBe(204);
    expect((await admin.get(apiRoutes.auth.me)).status).toBe(200);
    expect((await otherDevice.get(apiRoutes.auth.me)).status).toBe(401);
    expect((await new TestClient(app).login('admin@example.com')).status).toBe(401);
    expect((await new TestClient(app).login('admin@example.com', 'a brand new passphrase')).status).toBe(200);
    expect(await auditActions()).toEqual(
      expect.arrayContaining(['user.password_change:failure', 'user.password_change:success']),
    );
  });
});

describe('unauthenticated access', () => {
  it('returns 401 for protected endpoints without a session', async () => {
    const { app } = await buildTestApp(db);
    const res = await request(app).get(apiRoutes.auth.me).set('origin', WEB_ORIGIN);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('unauthorized');
  });
});
