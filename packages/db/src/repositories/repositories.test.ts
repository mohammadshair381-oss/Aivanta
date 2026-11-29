import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { ensureIndexes } from '../indexes';
import { WorkspaceScopeError } from '../models';
import { type TestDatabase, createTestDatabase } from '../testing';
import { BootstrapConflictError, DuplicateEmailError, createRepositories } from './index';

let db: TestDatabase;
let repos: ReturnType<typeof createRepositories>;

const user = (email: string) => ({
  email,
  name: email.split('@')[0] as string,
  passwordHash: 'hash',
  timezone: 'UTC',
});

beforeAll(async () => {
  db = await createTestDatabase(inject('mongoUri'), 'repositories');
  await ensureIndexes(db);
  repos = createRepositories(db);
});

afterAll(async () => {
  await db.dropAndClose();
});

beforeEach(async () => {
  await Promise.all(Object.values(db.connection.collections).map((c) => c.deleteMany({})));
});

describe('workspace isolation (P3-15)', () => {
  it('rejects queries on workspace-owned models that do not filter by workspaceId', async () => {
    const { Membership, AuditEvent, Setting } = db.models;
    await expect(Membership.find({ role: 'admin' })).rejects.toBeInstanceOf(WorkspaceScopeError);
    await expect(AuditEvent.countDocuments({})).rejects.toBeInstanceOf(WorkspaceScopeError);
    await expect(Setting.updateOne({ key: 'x' }, { $set: { value: 1 } })).rejects.toBeInstanceOf(
      WorkspaceScopeError,
    );
    await expect(Membership.deleteMany({})).rejects.toBeInstanceOf(WorkspaceScopeError);
    await expect(Membership.aggregate([{ $match: { role: 'admin' } }])).rejects.toBeInstanceOf(
      WorkspaceScopeError,
    );
  });

  it('requires workspaceId on insert', async () => {
    await expect(
      db.models.Membership.create({ userId: new Types.ObjectId(), role: 'admin' }),
    ).rejects.toThrow(/workspaceId/);
  });

  it('never returns data from another workspace', async () => {
    const a = await db.models.Workspace.create({ name: 'A', slug: 'a' });
    const b = await db.models.Workspace.create({ name: 'B', slug: 'b' });
    const ctxA = { workspaceId: a._id.toString() };
    const ctxB = { workspaceId: b._id.toString() };
    const alice = await repos.identity.createUser(user('alice@example.com'));
    const bob = await repos.identity.createUser(user('bob@example.com'));
    await repos.identity.createMembership(ctxA, alice._id, 'admin');
    await repos.identity.createMembership(ctxB, bob._id, 'viewer');
    await repos.settings.set(ctxA, 'registrationOpen', true, null);
    await repos.audit.record(ctxA, { actorUserId: alice._id, action: 'user.login', outcome: 'success' });

    expect((await repos.identity.listMembers(ctxA)).map((m) => m.user.email)).toEqual(['alice@example.com']);
    expect((await repos.identity.listMembers(ctxB)).map((m) => m.user.email)).toEqual(['bob@example.com']);
    expect(await repos.identity.findMembership(ctxB, alice._id)).toBeNull();
    expect(await repos.settings.get(ctxB, 'registrationOpen', false)).toBe(false);
    expect(await repos.settings.get(ctxA, 'registrationOpen', false)).toBe(true);
    expect(await repos.audit.list(ctxB)).toEqual([]);
    expect(await repos.audit.list(ctxA)).toHaveLength(1);
    // Writes are scoped too: changing a role in B cannot touch A's membership.
    expect(await repos.identity.setRole(ctxB, alice._id, 'viewer')).toBeNull();
    expect((await repos.identity.findMembership(ctxA, alice._id))?.role).toBe('admin');
    // Deliberate cross-workspace reads must opt in.
    expect(await repos.identity.findMembershipsForUser(alice._id)).toHaveLength(1);
  });

  it('declares workspaceId first in every compound index of workspace-owned models', () => {
    for (const name of [
      'Membership',
      'AuditEvent',
      'Setting',
      'ProviderConnection',
      'Prompt',
      'PromptVersion',
      'PlaygroundRun',
      'Trigger',
      'Run',
    ] as const) {
      const compound = db.models[name].schema.indexes().filter(([fields]) => Object.keys(fields).length > 1);
      expect(compound.length).toBeGreaterThan(0);
      for (const [fields] of compound) expect(Object.keys(fields)[0]).toBe('workspaceId');
    }
  });
});

describe('identity repository', () => {
  it('bootstraps the workspace atomically and only once, even when raced', async () => {
    const attempts = await Promise.allSettled([
      repos.identity.bootstrapWorkspace({ workspaceName: 'One', user: user('first@example.com') }),
      repos.identity.bootstrapWorkspace({ workspaceName: 'Two', user: user('second@example.com') }),
    ]);
    const ok = attempts.filter((a) => a.status === 'fulfilled');
    expect(ok).toHaveLength(1);
    const failed = attempts.find((a) => a.status === 'rejected');
    expect(failed?.status === 'rejected' && failed.reason).toBeInstanceOf(BootstrapConflictError);
    // Nothing half-created by the losing attempt.
    expect(await db.models.Workspace.countDocuments({})).toBe(1);
    expect(await repos.identity.countUsers()).toBe(1);
    const workspace = await repos.identity.getDefaultWorkspace();
    expect(await repos.identity.countActiveAdmins({ workspaceId: String(workspace?._id) })).toBe(1);
  });

  it('enforces unique emails (case-insensitive) and hides password hashes by default', async () => {
    await repos.identity.createUser(user('Case@Example.com'));
    await expect(repos.identity.createUser(user('case@example.com'))).rejects.toBeInstanceOf(
      DuplicateEmailError,
    );
    const plain = await repos.identity.findUserByEmail('CASE@example.com');
    expect(plain?.email).toBe('case@example.com');
    expect(plain && 'passwordHash' in plain).toBe(false);
    const withHash = await repos.identity.findUserByEmail('case@example.com', { withPassword: true });
    expect(withHash?.passwordHash).toBe('hash');
  });

  it('counts only active admins', async () => {
    const ws = await db.models.Workspace.create({ name: 'W', slug: 'w' });
    const ctx = { workspaceId: ws._id.toString() };
    const a = await repos.identity.createUser(user('a@example.com'));
    const b = await repos.identity.createUser(user('b@example.com'));
    await repos.identity.createMembership(ctx, a._id, 'admin');
    await repos.identity.createMembership(ctx, b._id, 'admin');
    expect(await repos.identity.countActiveAdmins(ctx)).toBe(2);
    await repos.identity.updateUser(b._id, { status: 'disabled' });
    expect(await repos.identity.countActiveAdmins(ctx)).toBe(1);
  });

  it('revokes all sessions of a user except the current one', async () => {
    const u = await repos.identity.createUser(user('s@example.com'));
    const ws = new Types.ObjectId();
    const base = {
      userId: u._id,
      workspaceId: ws,
      expiresAt: new Date(Date.now() + 60_000),
      absoluteExpiresAt: new Date(Date.now() + 60_000),
      lastSeenAt: new Date(),
      ip: null,
      userAgent: null,
    };
    const keep = await repos.identity.createSession({ ...base, tokenHash: 't1', csrfToken: 'c1' });
    await repos.identity.createSession({ ...base, tokenHash: 't2', csrfToken: 'c2' });
    await repos.identity.deleteSessionsForUser(u._id, keep._id);
    expect(await repos.identity.findSessionByTokenHash('t1')).not.toBeNull();
    expect(await repos.identity.findSessionByTokenHash('t2')).toBeNull();
  });
});

describe('counter repository', () => {
  it('counts atomically within a window and starts a new window afterwards', async () => {
    const now = new Date('2026-01-01T00:00:00Z');
    const results = await Promise.all(
      Array.from({ length: 20 }, () => repos.counters.hit('ip:1', 60_000, now)),
    );
    expect(results.map((r) => r.count).sort((x, y) => x - y)).toEqual(
      Array.from({ length: 20 }, (_, i) => i + 1),
    );

    const later = new Date(now.getTime() + 61_000);
    const fresh = await repos.counters.hit('ip:1', 60_000, later);
    expect(fresh.count).toBe(1);
    expect(fresh.resetAt.getTime()).toBe(later.getTime() + 60_000);
  });

  it('locks and resets keys', async () => {
    const until = new Date(Date.now() + 900_000);
    await repos.counters.hit('acct:x', 900_000);
    await repos.counters.lock('acct:x', until);
    expect((await repos.counters.get('acct:x'))?.lockedUntil?.getTime()).toBe(until.getTime());
    await repos.counters.reset('acct:x');
    expect(await repos.counters.get('acct:x')).toBeNull();
  });

  it('has TTL indexes for sessions and counters', async () => {
    const sessionIndexes = await db.connection.collection('sessions').indexes();
    expect(sessionIndexes.find((i) => i.key.expiresAt === 1)?.expireAfterSeconds).toBe(0);
    const counterIndexes = await db.connection.collection('counters').indexes();
    expect(counterIndexes.find((i) => i.key.expiresAt === 1)?.expireAfterSeconds).toBe(0);
  });
});
