import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { ensureIndexes } from '../indexes';
import { ImmutableDocumentError, type PromptSnapshotDoc, WorkspaceScopeError } from '../models';
import { type TestDatabase, createTestDatabase } from '../testing';
import {
  DuplicatePromptNameError,
  PromptArchivedError,
  PromptVersionConflictError,
  createRepositories,
} from './index';

let db: TestDatabase;
let repos: ReturnType<typeof createRepositories>;
let ctx: { workspaceId: string };
let other: { workspaceId: string };
const author = { id: null, name: 'Ada' };

const snapshot = (name: string, template = 'Hello {{ name }}', tags: string[] = []): PromptSnapshotDoc => ({
  name,
  description: `${name} description`,
  tags,
  systemPrompt: '',
  template,
  variables: [
    { name: 'name', type: 'string', required: true, defaultValue: null, description: '', options: [] },
  ],
  settings: {
    connectionId: null,
    model: null,
    temperature: 0.2,
    maxTokens: null,
    topP: null,
    outputFormat: 'json',
    jsonSchema: { type: 'object', properties: {} },
  },
});

const create = (c: { workspaceId: string }, name: string, tags: string[] = []) =>
  repos.prompts.create(c, {
    id: new Types.ObjectId(),
    snapshot: snapshot(name, 'Hello {{ name }}', tags),
    note: 'first',
    author,
  });

beforeAll(async () => {
  db = await createTestDatabase(inject('mongoUri'), 'prompts');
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

describe('prompt versioning (P5-01, P5-05)', () => {
  it('creates version 1 with the prompt and keeps empty JSON schemas intact', async () => {
    const prompt = await create(ctx, 'Digest');
    expect(prompt.latestVersion).toBe(1);
    const v1 = await repos.prompts.getVersion(ctx, prompt._id.toString(), 1);
    expect(v1).toMatchObject({ version: 1, note: 'first', authorName: 'Ada', restoredFrom: null });
    expect(v1?.snapshot.settings.jsonSchema).toEqual({ type: 'object', properties: {} });
  });

  it('saves immutable versions with compare-and-set on the base version', async () => {
    const prompt = await create(ctx, 'Digest');
    const id = prompt._id.toString();
    const v2 = await repos.prompts.saveVersion(ctx, id, {
      baseVersion: 1,
      snapshot: snapshot('Digest', 'Hi {{ name }}!'),
      note: 'friendlier',
      author,
    });
    expect(v2).toMatchObject({ latestVersion: 2, template: 'Hi {{ name }}!' });
    await expect(
      repos.prompts.saveVersion(ctx, id, {
        baseVersion: 1,
        snapshot: snapshot('Digest', 'stale'),
        note: '',
        author,
      }),
    ).rejects.toEqual(new PromptVersionConflictError(2));
    const versions = await repos.prompts.listVersions(ctx, id);
    expect(versions.map((v) => v.version)).toEqual([2, 1]);
    expect(versions[0]).not.toHaveProperty('snapshot');
    expect((await repos.prompts.getVersion(ctx, id, 1))?.snapshot.template).toBe('Hello {{ name }}');
  });

  it('lets exactly one of two concurrent saves from the same base win', async () => {
    const prompt = await create(ctx, 'Race');
    const id = prompt._id.toString();
    const results = await Promise.allSettled(
      ['a', 'b', 'c'].map((t) =>
        repos.prompts.saveVersion(ctx, id, {
          baseVersion: 1,
          snapshot: snapshot('Race', t),
          note: t,
          author,
        }),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of results.filter((r) => r.status === 'rejected')) {
      expect((r as PromiseRejectedResult).reason).toBeInstanceOf(PromptVersionConflictError);
    }
    expect((await repos.prompts.listVersions(ctx, id)).map((v) => v.version)).toEqual([2, 1]);
    const live = await repos.prompts.get(ctx, id);
    const stored = await repos.prompts.getVersion(ctx, id, 2);
    expect(live?.template).toBe(stored?.snapshot.template);
  });

  it('refuses to modify stored versions', async () => {
    const prompt = await create(ctx, 'Locked');
    const filter = { workspaceId: new Types.ObjectId(ctx.workspaceId), promptId: prompt._id };
    await expect(
      db.models.PromptVersion.updateOne(filter, { $set: { note: 'edited' } }),
    ).rejects.toBeInstanceOf(ImmutableDocumentError);
    await expect(
      db.models.PromptVersion.findOneAndUpdate(filter, { $set: { note: 'edited' } }),
    ).rejects.toBeInstanceOf(ImmutableDocumentError);
    const doc = await db.models.PromptVersion.findOne(filter);
    doc!.set('note', 'edited');
    await expect(doc!.save()).rejects.toBeInstanceOf(ImmutableDocumentError);
    expect((await repos.prompts.getVersion(ctx, prompt._id.toString(), 1))?.note).toBe('first');
  });

  it('archives instead of deleting, and archived prompts are read-only', async () => {
    const prompt = await create(ctx, 'Old');
    const id = prompt._id.toString();
    expect((await repos.prompts.setArchived(ctx, id, true, null))?.archivedAt).toBeInstanceOf(Date);
    await expect(
      repos.prompts.saveVersion(ctx, id, { baseVersion: 1, snapshot: snapshot('Old'), note: '', author }),
    ).rejects.toBeInstanceOf(PromptArchivedError);
    expect((await repos.prompts.setArchived(ctx, id, false, null))?.archivedAt).toBeNull();
    expect(await repos.prompts.get(ctx, id)).not.toBeNull();
  });

  it('keeps names unique per workspace, ignoring case', async () => {
    await create(ctx, 'Digest');
    await expect(create(ctx, 'DIGEST')).rejects.toBeInstanceOf(DuplicatePromptNameError);
    await expect(create(other, 'Digest')).resolves.toBeTruthy();
    const second = await create(ctx, 'Second');
    await expect(
      repos.prompts.saveVersion(ctx, second._id.toString(), {
        baseVersion: 1,
        snapshot: snapshot('digest'),
        note: '',
        author,
      }),
    ).rejects.toBeInstanceOf(DuplicatePromptNameError);
    // The failed save left no partial version behind.
    expect((await repos.prompts.listVersions(ctx, second._id.toString())).map((v) => v.version)).toEqual([1]);
  });
});

describe('prompt listing (P5-09)', () => {
  it('filters by search, tag and archive state and sorts', async () => {
    await create(ctx, 'Beta digest', ['news']);
    const alpha = await create(ctx, 'Alpha (a+b)', ['support', 'news']);
    await create(ctx, 'Gamma', []);
    await repos.prompts.setArchived(ctx, alpha._id.toString(), true, null);
    const base = { archived: 'false' as const, sort: 'name' as const, page: 1, pageSize: 50 };

    expect((await repos.prompts.list(ctx, base)).items.map((p) => p.name)).toEqual(['Beta digest', 'Gamma']);
    expect((await repos.prompts.list(ctx, { ...base, archived: 'all' })).total).toBe(3);
    expect((await repos.prompts.list(ctx, { ...base, archived: 'true' })).items.map((p) => p.name)).toEqual([
      'Alpha (a+b)',
    ]);
    expect((await repos.prompts.list(ctx, { ...base, archived: 'all', tag: 'news' })).total).toBe(2);
    // Search is literal text, not a regular expression.
    expect(
      (await repos.prompts.list(ctx, { ...base, archived: 'all', search: '(a+b)' })).items.map((p) => p.name),
    ).toEqual(['Alpha (a+b)']);
    expect((await repos.prompts.list(ctx, { ...base, search: 'DIGEST' })).total).toBe(1);
    expect(await repos.prompts.tags(ctx)).toEqual(['news']);
    expect(
      (await repos.prompts.list(ctx, { ...base, pageSize: 1, page: 2 })).items.map((p) => p.name),
    ).toEqual(['Gamma']);
  });

  it('never returns another workspace’s prompts', async () => {
    const mine = await create(ctx, 'Mine', ['x']);
    await create(other, 'Theirs', ['y']);
    const base = { archived: 'all' as const, sort: 'name' as const, page: 1, pageSize: 50 };
    expect((await repos.prompts.list(ctx, base)).items.map((p) => p.name)).toEqual(['Mine']);
    expect(await repos.prompts.get(other, mine._id.toString())).toBeNull();
    expect(await repos.prompts.getVersion(other, mine._id.toString(), 1)).toBeNull();
    expect(await repos.prompts.tags(other)).toEqual(['y']);
    await expect(db.models.Prompt.find({ name: 'Mine' })).rejects.toBeInstanceOf(WorkspaceScopeError);
  });

  it('uses indexes for the list queries', async () => {
    await create(ctx, 'Indexed', ['t']);
    const workspaceId = new Types.ObjectId(ctx.workspaceId);
    for (const [filter, sort] of [
      [{ workspaceId, archivedAt: null }, { updatedAt: -1 }],
      [{ workspaceId, archivedAt: null }, { nameKey: 1 }],
      [{ workspaceId, tags: 't' }, { updatedAt: -1 }],
    ] as const) {
      const plan = JSON.stringify(await db.models.Prompt.find(filter).sort(sort).explain());
      expect(plan).not.toContain('COLLSCAN');
    }
  });
});

describe('playground history (P5-07)', () => {
  it('keeps only the newest runs per prompt', async () => {
    const prompt = await create(ctx, 'Play');
    const otherPrompt = await create(ctx, 'Other');
    const run = (promptId: Types.ObjectId, i: number) => ({
      promptId,
      baseVersion: 1,
      userId: null,
      authorName: 'Ada',
      connection: null,
      model: 'mock-echo',
      values: { i },
      renderedSystem: '',
      renderedUser: `run ${i}`,
      output: `out ${i}`,
      finishReason: 'stop',
      usage: { inputTokens: 1, outputTokens: 1 },
      costMicroUsd: 3,
      latencyMs: 1,
      jsonValidation: null,
      error: null,
    });
    await repos.prompts.addPlaygroundRun(ctx, run(otherPrompt._id, 0), 3);
    for (let i = 1; i <= 5; i += 1) await repos.prompts.addPlaygroundRun(ctx, run(prompt._id, i), 3);
    const kept = await repos.prompts.listPlaygroundRuns(ctx, prompt._id.toString(), 20);
    expect(kept.map((r) => r.renderedUser)).toEqual(['run 5', 'run 4', 'run 3']);
    expect(await repos.prompts.listPlaygroundRuns(ctx, otherPrompt._id.toString(), 20)).toHaveLength(1);
  });
});
