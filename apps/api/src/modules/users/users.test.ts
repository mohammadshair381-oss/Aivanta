import type { TestDatabase } from '@triggerx/db/testing';
import { apiRoutes, userListSchema, userSchema } from '@triggerx/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import {
  STRONG_PASSWORD,
  TestClient,
  addMember,
  bootstrapAdmin,
  buildTestApp,
  clearDatabase,
  openTestDatabase,
} from '../../test-helpers';

let db: TestDatabase;
beforeAll(async () => {
  db = await openTestDatabase(inject('mongoUri'), 'api_users');
});
afterAll(async () => {
  await db.dropAndClose();
});
beforeEach(async () => {
  await clearDatabase(db);
});

const audit = async (action: string) => db.connection.collection('auditEvents').find({ action }).toArray();

describe('user management (P3-10)', () => {
  it('lists, creates and updates members', async () => {
    const { app } = await buildTestApp(db);
    const admin = await bootstrapAdmin(app);

    const created = await admin.write('post', apiRoutes.users, {
      name: 'Eli Editor',
      email: 'Eli@Example.com',
      role: 'editor',
      password: STRONG_PASSWORD,
    });
    expect(created.status).toBe(201);
    const eli = userSchema.parse(created.body);
    expect(eli).toMatchObject({ email: 'eli@example.com', role: 'editor', status: 'active' });

    const list = userListSchema.parse((await admin.get(apiRoutes.users)).body);
    expect(list.items.map((u) => `${u.email}:${u.role}`).sort()).toEqual([
      'admin@example.com:admin',
      'eli@example.com:editor',
    ]);

    const updated = await admin.write('patch', apiRoutes.user(eli.id), { name: 'Eli E.', role: 'viewer' });
    expect(updated.body).toMatchObject({ name: 'Eli E.', role: 'viewer' });
    expect(await audit('user.create')).toHaveLength(1);
    const roleChanges = await audit('user.role_change');
    expect(roleChanges[0]?.metadata).toEqual({ from: 'editor', to: 'viewer' });

    expect(
      (
        await admin.write('post', apiRoutes.users, {
          name: 'Dup',
          email: 'eli@example.com',
          role: 'viewer',
          password: STRONG_PASSWORD,
        })
      ).status,
    ).toBe(409);
  });

  it('applies role changes on the very next request', async () => {
    const { app } = await buildTestApp(db);
    const admin = await bootstrapAdmin(app);
    const editor = await addMember(app, admin, 'editor');
    expect((await editor.get(apiRoutes.users)).status).toBe(403);
    await admin.write('patch', apiRoutes.user(editor.me?.user.id as string), { role: 'admin' });
    expect((await editor.get(apiRoutes.users)).status).toBe(200);
  });

  it('disabling a member signs them out everywhere and blocks sign-in', async () => {
    const { app } = await buildTestApp(db);
    const admin = await bootstrapAdmin(app);
    const viewer = await addMember(app, admin, 'viewer', 'vee@example.com');
    const id = viewer.me?.user.id as string;

    expect((await admin.write('patch', apiRoutes.user(id), { status: 'disabled' })).body.status).toBe(
      'disabled',
    );
    expect((await viewer.get(apiRoutes.auth.me)).status).toBe(401);
    expect((await new TestClient(app).login('vee@example.com')).status).toBe(401);

    await admin.write('patch', apiRoutes.user(id), { status: 'active' });
    expect((await new TestClient(app).login('vee@example.com')).status).toBe(200);
    expect((await audit('user.disable')).length).toBe(1);
    expect((await audit('user.enable')).length).toBe(1);
  });

  it('resetting a password revokes the member’s sessions', async () => {
    const { app } = await buildTestApp(db);
    const admin = await bootstrapAdmin(app);
    const editor = await addMember(app, admin, 'editor', 'ed@example.com');
    const res = await admin.write('post', apiRoutes.userPassword(editor.me?.user.id as string), {
      password: 'a fresh temporary pass',
    });
    expect(res.status).toBe(204);
    expect((await editor.get(apiRoutes.auth.me)).status).toBe(401);
    expect((await new TestClient(app).login('ed@example.com', 'a fresh temporary pass')).status).toBe(200);
    expect(await audit('user.password_reset')).toHaveLength(1);
  });

  it('never lets the workspace lose its last active admin', async () => {
    const { app } = await buildTestApp(db);
    const admin = await bootstrapAdmin(app);
    const adminId = admin.me?.user.id as string;

    expect((await admin.write('patch', apiRoutes.user(adminId), { role: 'editor' })).status).toBe(409);
    expect((await admin.write('patch', apiRoutes.user(adminId), { status: 'disabled' })).status).toBe(400);

    // With a second admin, demoting the first one is allowed.
    const second = await addMember(app, admin, 'admin');
    expect((await second.write('patch', apiRoutes.user(adminId), { role: 'editor' })).status).toBe(200);
    expect(
      (await second.write('patch', apiRoutes.user(second.me?.user.id as string), { role: 'viewer' })).status,
    ).toBe(409);
  });

  it('treats unknown and malformed ids as not found', async () => {
    const { app } = await buildTestApp(db);
    const admin = await bootstrapAdmin(app);
    expect(
      (await admin.write('patch', apiRoutes.user('64b7f0f0f0f0f0f0f0f0f0f0'), { name: 'X' })).status,
    ).toBe(404);
    expect((await admin.write('patch', apiRoutes.user('not-an-id'), { name: 'X' })).status).toBe(404);
    expect((await admin.write('patch', apiRoutes.user('64b7f0f0f0f0f0f0f0f0f0f0'), {})).status).toBe(400);
  });

  it('toggles open registration and audits it', async () => {
    const { app } = await buildTestApp(db);
    const admin = await bootstrapAdmin(app);
    expect((await admin.get(apiRoutes.workspaceSettings)).body).toEqual({
      registrationOpen: false,
      allowPrivateNetworkProviders: false,
    });
    expect(
      (await admin.write('patch', apiRoutes.workspaceSettings, { registrationOpen: true })).body,
    ).toEqual({ registrationOpen: true, allowPrivateNetworkProviders: false });
    expect((await audit('settings.update'))[0]?.metadata).toEqual({ registrationOpen: true });
  });
});
