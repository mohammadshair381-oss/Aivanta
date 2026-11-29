// Browser repositories (Phase 9): immutable task versions with compare-and-set saves, secrets and
// session profiles whose encrypted fields are never selected by default, artifacts, run steps,
// target lookup, and workspace isolation.
import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { ensureIndexes } from '../indexes';
import type { BrowserTaskSnapshotDoc } from '../models';
import { lookupTarget, targetNames } from '../targets';
import { type TestDatabase, createTestDatabase } from '../testing';
import { ArchivedError, DuplicateNameError, VersionConflictError } from './browser';
import { createRepositories } from './index';

let db: TestDatabase;
let repos: ReturnType<typeof createRepositories>;
let ctx: { workspaceId: string };
let other: { workspaceId: string };
const author = { id: null, name: 'Ada' };

const snapshot = (overrides: Partial<BrowserTaskSnapshotDoc> = {}): BrowserTaskSnapshotDoc => ({
  name: 'Price check',
  description: '',
  tags: [],
  startUrl: 'https://shop.example.com',
  steps: [{ id: 's1', type: 'goto', url: 'https://shop.example.com/a' }],
  variables: [
    { name: 'query', type: 'string', required: true, defaultValue: null, description: '', options: [] },
  ],
  viewport: { width: 1280, height: 800 },
  timeoutSeconds: 60,
  stepTimeoutMs: 5_000,
  allowedDomains: [],
  sessionProfileId: null,
  captureHtml: false,
  ...overrides,
});

beforeAll(async () => {
  db = await createTestDatabase(inject('mongoUri'), 'browser');
  await ensureIndexes(db);
  repos = createRepositories(db);
});

afterAll(async () => {
  await db.dropAndClose();
});

beforeEach(async () => {
  await Promise.all(Object.values(db.connection.collections).map((c) => c.deleteMany({})));
  const a = await db.models.Workspace.create({ name: 'A', slug: 'a' });
  const b = await db.models.Workspace.create({ name: 'B', slug: 'b' });
  ctx = { workspaceId: a._id.toString() };
  other = { workspaceId: b._id.toString() };
});

describe('browser tasks (P9-02)', () => {
  it('creates version 1, saves new immutable versions with compare-and-set, and archives', async () => {
    const id = new Types.ObjectId();
    const created = await repos.browserTasks.create(ctx, id, snapshot(), 'First', author);
    expect(created).toMatchObject({ latestVersion: 1, nameKey: 'price check' });
    await expect(
      repos.browserTasks.create(ctx, new Types.ObjectId(), snapshot({ name: 'PRICE CHECK' }), '', author),
    ).rejects.toBeInstanceOf(DuplicateNameError);
    // Names are unique per workspace only.
    await repos.browserTasks.create(other, new Types.ObjectId(), snapshot(), '', author);

    const saved = await repos.browserTasks.saveVersion(ctx, id.toString(), {
      baseVersion: 1,
      snapshot: snapshot({ timeoutSeconds: 90 }),
      note: 'Slower site',
      author,
    });
    expect(saved).toMatchObject({ latestVersion: 2, timeoutSeconds: 90 });
    await expect(
      repos.browserTasks.saveVersion(ctx, id.toString(), {
        baseVersion: 1,
        snapshot: snapshot(),
        note: '',
        author,
      }),
    ).rejects.toMatchObject({ latestVersion: 2 });
    expect((await repos.browserTasks.getVersion(ctx, id.toString(), 1))?.snapshot.timeoutSeconds).toBe(60);
    expect(
      (await repos.browserTasks.listVersions(ctx, id.toString())).map((v) => [v.version, v.note]),
    ).toEqual([
      [2, 'Slower site'],
      [1, 'First'],
    ]);

    await repos.browserTasks.setArchived(ctx, id.toString(), true, null);
    await expect(
      repos.browserTasks.saveVersion(ctx, id.toString(), {
        baseVersion: 2,
        snapshot: snapshot(),
        note: '',
        author,
      }),
    ).rejects.toBeInstanceOf(ArchivedError);
    expect(await repos.browserTasks.list(ctx, { archived: 'false' })).toEqual([]);
    expect(await repos.browserTasks.list(ctx, { archived: 'true' })).toHaveLength(1);
    expect(VersionConflictError).toBeDefined();
  });

  it('resolves browser tasks and prompts as trigger targets, scoped to the workspace', async () => {
    const id = new Types.ObjectId();
    await repos.browserTasks.create(ctx, id, snapshot(), '', author);
    const ref = { type: 'browser_task', id: id.toString(), versionPolicy: 'latest' as const, version: null };
    expect(await lookupTarget(repos, ctx, ref)).toMatchObject({
      ok: true,
      name: 'Price check',
      version: 1,
      archived: false,
    });
    expect(await lookupTarget(repos, ctx, { ...ref, versionPolicy: 'pinned', version: 4 })).toMatchObject({
      ok: false,
      field: 'version',
    });
    expect(await lookupTarget(repos, other, ref)).toMatchObject({
      ok: false,
      field: 'id',
      message: 'The browser task was not found',
    });
    expect(await lookupTarget(repos, ctx, { ...ref, type: 'workflow' })).toMatchObject({
      ok: false,
      field: 'id',
    });
    expect(await lookupTarget(repos, ctx, { ...ref, type: 'robot' })).toMatchObject({
      ok: false,
      field: 'type',
    });
    expect(await lookupTarget(repos, ctx, { ...ref, id: 'nope' })).toMatchObject({ ok: false, field: 'id' });
    expect([
      ...(await targetNames(repos, ctx, [{ type: 'browser_task', id: id.toString() }])).values(),
    ]).toEqual(['Price check']);
  });

  it('lists the tasks using a session profile', async () => {
    const session = new Types.ObjectId();
    await repos.browserTasks.create(
      ctx,
      new Types.ObjectId(),
      snapshot({ sessionProfileId: session }),
      '',
      author,
    );
    expect((await repos.browserTasks.usingSession(ctx, session.toString())).map((t) => t.name)).toEqual([
      'Price check',
    ]);
    expect(await repos.browserTasks.usingSession(other, session.toString())).toEqual([]);
  });
});

describe('secrets and session profiles (P9-07, P9-08)', () => {
  it('never selects encrypted values unless asked, and keeps names unique per workspace', async () => {
    const id = new Types.ObjectId();
    const created = await repos.secrets.create(ctx, {
      id,
      name: 'TOKEN',
      description: '',
      encryptedValue: 'enc:1',
      preview: '5 characters',
      by: null,
    });
    expect(created).not.toHaveProperty('encryptedValue');
    await expect(
      repos.secrets.create(ctx, {
        id: new Types.ObjectId(),
        name: 'TOKEN',
        description: '',
        encryptedValue: 'x',
        preview: '1 character',
        by: null,
      }),
    ).rejects.toBeInstanceOf(DuplicateNameError);
    expect((await repos.secrets.list(ctx))[0]).not.toHaveProperty('encryptedValue');
    expect((await repos.secrets.withValues(ctx, ['TOKEN']))[0]?.encryptedValue).toBe('enc:1');
    expect(await repos.secrets.withValues(other, ['TOKEN'])).toEqual([]);
    expect((await repos.secrets.update(ctx, id.toString(), { preview: '9 characters' }))?.preview).toBe(
      '9 characters',
    );
    expect(await repos.secrets.delete(other, id.toString())).toBe(false);
    expect(await repos.secrets.delete(ctx, id.toString())).toBe(true);

    const sessionId = new Types.ObjectId();
    const profile = await repos.browserSessions.create(ctx, {
      id: sessionId,
      name: 'Admin',
      description: '',
      encryptedState: 'enc:state',
      domains: ['shop.example.com'],
      cookieCount: 2,
      source: 'import',
      createdBy: null,
    });
    expect(profile).not.toHaveProperty('encryptedState');
    expect(await repos.browserSessions.get(ctx, sessionId.toString())).not.toHaveProperty('encryptedState');
    expect((await repos.browserSessions.getWithState(ctx, sessionId.toString()))?.encryptedState).toBe(
      'enc:state',
    );
    expect(await repos.browserSessions.get(other, sessionId.toString())).toBeNull();
    expect(await repos.browserSessions.list(ctx)).toHaveLength(1);
    expect(await repos.browserSessions.delete(ctx, sessionId.toString())).toBe(true);
  });
});

describe('artifacts and run steps (P9-06, P9-10)', () => {
  it('records steps per attempt, lists artifacts per run, and finds expired ones', async () => {
    const runId = new Types.ObjectId();
    const step = {
      runId,
      attempt: 1,
      index: 1,
      type: 'goto',
      label: '',
      status: 'succeeded' as const,
      startedAt: new Date(),
      durationMs: 5,
      detail: null,
      error: null,
      selector: null,
      screenshotId: null,
      expiresAt: new Date(Date.now() + 86_400_000),
    };
    await repos.artifacts.recordStep(ctx, step);
    await repos.artifacts.recordStep(ctx, { ...step, status: 'failed', error: 'boom' });
    await repos.artifacts.recordStep(ctx, { ...step, index: 2 });
    expect((await repos.artifacts.steps(ctx, runId)).map((s) => [s.index, s.status])).toEqual([
      [1, 'failed'],
      [2, 'succeeded'],
    ]);
    expect(await repos.artifacts.steps(other, runId)).toEqual([]);

    const base = {
      runId,
      attempt: 1,
      kind: 'screenshot' as const,
      name: 'Shot',
      contentType: 'image/png',
      sizeBytes: 3,
      stepIndex: 1,
    };
    const old = await repos.artifacts.create(ctx, {
      ...base,
      _id: new Types.ObjectId(),
      storageKey: 'a/old.png',
      expiresAt: new Date(Date.now() - 1_000),
    });
    await repos.artifacts.create(ctx, {
      ...base,
      _id: new Types.ObjectId(),
      storageKey: 'a/new.png',
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    expect(await repos.artifacts.forRun(ctx, runId)).toHaveLength(2);
    expect((await repos.artifacts.get(ctx, old._id.toString()))?.storageKey).toBe('a/old.png');
    expect(await repos.artifacts.get(other, old._id.toString())).toBeNull();
    expect((await repos.artifacts.expired(new Date(), 10)).map((a) => a.storageKey)).toEqual(['a/old.png']);
    await repos.artifacts.deleteById(old._id);
    expect(await repos.artifacts.expired(new Date(), 10)).toEqual([]);
  });
});
