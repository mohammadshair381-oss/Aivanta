import type { TestDatabase } from '@aivanta/db/testing';
import { CSRF_HEADER, apiRoutes } from '@aivanta/shared';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { inject } from 'vitest';
import {
  STRONG_PASSWORD,
  WEB_ORIGIN,
  bootstrapAdmin,
  buildTestApp,
  clearDatabase,
  openTestDatabase,
} from '../test-helpers';
import { isStateChanging } from './route';

let db: TestDatabase;
beforeAll(async () => {
  db = await openTestDatabase(inject('mongoUri'), 'api_csrf');
});
afterAll(async () => {
  await db.dropAndClose();
});
beforeEach(async () => {
  await clearDatabase(db);
});

describe('CSRF protection (P3-07)', () => {
  it('rejects state-changing requests without the CSRF token, or with a wrong one', async () => {
    const { app } = await buildTestApp(db);
    const admin = await bootstrapAdmin(app);
    const body = { name: 'Changed', timezone: 'UTC' };

    const missing = await admin.agent.patch(apiRoutes.profile).set('origin', WEB_ORIGIN).send(body);
    expect(missing.status).toBe(403);
    expect(missing.body.error.message).toBe('Missing or invalid CSRF token');

    const wrong = await admin.agent
      .patch(apiRoutes.profile)
      .set('origin', WEB_ORIGIN)
      .set(CSRF_HEADER, 'x'.repeat(43))
      .send(body);
    expect(wrong.status).toBe(403);

    const ok = await admin.write('patch', apiRoutes.profile, body);
    expect(ok.status).toBe(200);
  });

  it('rejects requests from foreign origins even with a valid token', async () => {
    const { app } = await buildTestApp(db);
    const admin = await bootstrapAdmin(app);
    const res = await admin.agent
      .patch(apiRoutes.profile)
      .set('origin', 'https://evil.example')
      .set(CSRF_HEADER, admin.csrfToken)
      .send({ name: 'Pwned', timezone: 'UTC' });
    expect(res.status).toBe(403);
    expect(res.body.error.message).toBe('Cross-origin request rejected');
  });

  it('rejects cross-site browser requests that omit Origin', async () => {
    const { app } = await buildTestApp(db);
    const admin = await bootstrapAdmin(app);
    const res = await admin.agent
      .post(apiRoutes.auth.logout)
      .set('sec-fetch-site', 'cross-site')
      .set(CSRF_HEADER, admin.csrfToken);
    expect(res.status).toBe(403);
  });

  it('protects sign-in and sign-up against cross-origin posts (login CSRF)', async () => {
    const { app } = await buildTestApp(db);
    const res = await request(app)
      .post(apiRoutes.auth.register)
      .set('origin', 'https://evil.example')
      .send({ name: 'Eve', email: 'eve@example.com', password: 'correct horse battery staple' });
    expect(res.status).toBe(403);
  });

  it('lets a browser that still holds a session cookie sign in again without the CSRF token', async () => {
    const { app } = await buildTestApp(db);
    const admin = await bootstrapAdmin(app);
    // Same cookie agent, so the request carries tx_session; login() sends no X-CSRF-Token header.
    const again = await admin.login('admin@example.com');
    expect(again.status).toBe(200);

    const forged = await admin.agent
      .post(apiRoutes.auth.login)
      .set('origin', 'https://evil.example')
      .send({ email: 'admin@example.com', password: STRONG_PASSWORD });
    expect(forged.status).toBe(403);
    expect(forged.body.error.message).toBe('Cross-origin request rejected');
  });

  it('skips the session token only on sign-in and sign-up (the public state-changing routes)', async () => {
    const { routes } = await buildTestApp(db);
    const open = routes
      .filter((route) => route.access === 'public' && isStateChanging(route.method))
      .map((route) => `${route.method} ${route.path}`);
    expect(open.sort()).toEqual([`post ${apiRoutes.auth.login}`, `post ${apiRoutes.auth.register}`].sort());
  });

  it('does not require a token for safe (GET) requests', async () => {
    const { app } = await buildTestApp(db);
    const admin = await bootstrapAdmin(app);
    expect((await admin.agent.get(apiRoutes.auth.me)).status).toBe(200);
  });
});
