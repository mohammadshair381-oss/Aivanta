// Admin bootstrap command (P12-04): creates the workspace and first admin once, then does nothing.
import type { TestDatabase } from '@triggerx/db/testing';
import { apiRoutes } from '@triggerx/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { ZodError } from 'zod';
import { bootstrapAdmin } from './bootstrap';
import { createPasswordHasher } from './modules/auth/passwords';
import { TestClient, buildTestApp, clearDatabase, openTestDatabase, testConfig } from './test-helpers';

let db: TestDatabase;
beforeAll(async () => {
  db = await openTestDatabase(inject('mongoUri'), 'api_bootstrap');
});
afterAll(async () => {
  await db.dropAndClose();
});
beforeEach(async () => {
  await clearDatabase(db);
});

describe('admin bootstrap (P12-04)', () => {
  it('creates the workspace and an admin who can sign in, then is a no-op', async () => {
    const { app, repos } = await buildTestApp(db);
    const passwords = await createPasswordHasher(testConfig().password);
    const input = { email: ' Ops@Example.com ', name: 'Ops Admin', password: 'a long bootstrap password' };
    const first = await bootstrapAdmin(repos, passwords, input);
    expect(first).toMatchObject({ created: true, email: 'ops@example.com' });
    expect(await bootstrapAdmin(repos, passwords, { ...input, email: 'other@example.com' })).toEqual({
      created: false,
      users: 1,
    });

    const client = new TestClient(app);
    const login = await client.login('ops@example.com', 'a long bootstrap password');
    expect(login.status).toBe(200);
    expect(login.body.user.role).toBe('admin');
    // Registration is closed: the workspace already exists.
    expect((await client.get(apiRoutes.auth.registration)).body).toMatchObject({ bootstrap: false });
    const events = await db.connection
      .collection('auditEvents')
      .find({ action: 'workspace.bootstrap' })
      .toArray();
    expect(events).toHaveLength(1);
    expect(events[0]?.userAgent).toBe('triggerx admin:bootstrap');
  });

  it('validates the email, name, password and timezone before touching the database', async () => {
    const { repos } = await buildTestApp(db);
    const passwords = await createPasswordHasher(testConfig().password);
    await expect(
      bootstrapAdmin(repos, passwords, { email: 'nope', name: '', password: 'short', timezone: 'Mars/Base' }),
    ).rejects.toBeInstanceOf(ZodError);
    expect(await repos.identity.countUsers()).toBe(0);
  });
});
