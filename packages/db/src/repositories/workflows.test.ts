// Workflow repositories (Phase 10): immutable versions with compare-and-set saves, node steps that
// only the run's current lease holder can write, and running time across parked segments.
import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { ensureIndexes } from '../indexes';
import type { WorkflowSnapshotDoc } from '../models';
import { lookupTarget } from '../targets';
import { type TestDatabase, createTestDatabase } from '../testing';
import { ArchivedError, DuplicateNameError, VersionConflictError } from './browser';
import { createRepositories } from './index';
import type { WorkflowStepRecord } from './workflows';

let db: TestDatabase;
let repos: ReturnType<typeof createRepositories>;
let ctx: { workspaceId: string };
let other: { workspaceId: string };
const author = { id: null, name: 'Ada' };

const snapshot = (overrides: Partial<WorkflowSnapshotDoc> = {}): WorkflowSnapshotDoc => ({
  name: 'Digest flow',
  description: '',
  tags: [],
  nodes: [{ id: 'start', type: 'start' }],
  edges: [],
  variables: [
    { name: 'topic', type: 'string', required: true, defaultValue: null, description: '', options: [] },
  ],
  timeoutSeconds: 600,
  ...overrides,
});

const step = (overrides: Partial<WorkflowStepRecord> = {}): WorkflowStepRecord => ({
  key: 'fetch',
  nodeId: 'fetch',
  type: 'http',
  label: 'Fetch',
  status: 'running',
  exit: null,
  attempt: 1,
  startedAt: new Date('2099-01-01T09:00:00Z'),
  finishedAt: null,
  resumeAt: null,
  input: { url: 'https://api.example.com' },
  output: null,
  error: null,
  usage: null,
  ...overrides,
});

beforeAll(async () => {
  db = await createTestDatabase(inject('mongoUri'), 'workflows');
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

async function runningRun(leaseToken: string) {
  const runId = new Types.ObjectId();
  await db.models.Run.collection.insertOne({
    _id: runId,
    workspaceId: new Types.ObjectId(ctx.workspaceId),
    status: 'running',
    leaseToken,
    workflowActiveMs: 0,
  });
  return runId.toString();
}

describe('workflows and versions (P10-01)', () => {
  it('creates version 1, saves immutable versions with compare-and-set, and archives', async () => {
    const id = new Types.ObjectId();
    expect(await repos.workflows.create(ctx, id, snapshot(), 'First', author)).toMatchObject({
      latestVersion: 1,
    });
    await expect(
      repos.workflows.create(ctx, new Types.ObjectId(), snapshot({ name: 'DIGEST FLOW' }), '', author),
    ).rejects.toBeInstanceOf(DuplicateNameError);
    await repos.workflows.create(other, new Types.ObjectId(), snapshot(), '', author);

    const saved = await repos.workflows.saveVersion(ctx, id.toString(), {
      baseVersion: 1,
      snapshot: snapshot({ timeoutSeconds: 900 }),
      note: 'Longer',
      author,
    });
    expect(saved).toMatchObject({ latestVersion: 2, timeoutSeconds: 900 });
    await expect(
      repos.workflows.saveVersion(ctx, id.toString(), {
        baseVersion: 1,
        snapshot: snapshot(),
        note: '',
        author,
      }),
    ).rejects.toBeInstanceOf(VersionConflictError);
    expect((await repos.workflows.getVersion(ctx, id.toString(), 1))?.snapshot.timeoutSeconds).toBe(600);
    expect((await repos.workflows.listVersions(ctx, id.toString())).map((v) => v.version)).toEqual([2, 1]);
    await expect(db.models.WorkflowVersion.updateOne({}, { note: 'x' })).rejects.toThrow();

    await repos.workflows.setArchived(ctx, id.toString(), true, null);
    await expect(
      repos.workflows.saveVersion(ctx, id.toString(), {
        baseVersion: 2,
        snapshot: snapshot(),
        note: '',
        author,
      }),
    ).rejects.toBeInstanceOf(ArchivedError);
    expect(await repos.workflows.list(ctx, { archived: 'false' })).toEqual([]);
    expect(await repos.workflows.getMany(ctx, [id.toString()])).toHaveLength(1);
    await repos.workflows.setLastRunStatus(ctx, id, 'succeeded');
    expect((await repos.workflows.get(ctx, id.toString()))?.lastRunStatus).toBe('succeeded');
  });

  it('is a trigger target with its declared inputs', async () => {
    const id = new Types.ObjectId();
    await repos.workflows.create(ctx, id, snapshot(), '', author);
    expect(
      await lookupTarget(repos, ctx, {
        type: 'workflow',
        id: id.toString(),
        versionPolicy: 'latest',
        version: null,
      }),
    ).toMatchObject({ ok: true, name: 'Digest flow', version: 1, variables: [{ name: 'topic' }] });
  });
});

describe('node steps of workflow runs (P10-05)', () => {
  it('upserts steps by key while the lease is held, and refuses a stale lease holder', async () => {
    const runId = await runningRun('lease-a');
    expect(await repos.workflows.saveStep(ctx, runId, 'lease-a', step(), 30, new Date())).toBe(true);
    const done = step({
      status: 'succeeded',
      exit: 'next',
      finishedAt: new Date('2099-01-01T09:00:02Z'),
      output: { ok: true },
    });
    expect(await repos.workflows.saveStep(ctx, runId, 'lease-a', done, 30, new Date())).toBe(true);
    expect(
      await repos.workflows.saveStep(ctx, runId, 'lease-b', step({ status: 'failed' }), 30, new Date()),
    ).toBe(false);
    const steps = await repos.workflows.steps(ctx, runId);
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({
      kind: 'workflow',
      key: 'fetch',
      status: 'succeeded',
      durationMs: 2_000,
      output: { ok: true },
    });
    // Browser step listings never include workflow steps.
    expect(await repos.artifacts.steps(ctx, new Types.ObjectId(runId))).toEqual([]);
    expect(await repos.workflows.steps(other, runId)).toEqual([]);
  });

  it('adds up running time across segments', async () => {
    const runId = await runningRun('lease-a');
    expect(await repos.workflows.activeMs(ctx, runId)).toBe(0);
    await repos.workflows.addActiveMs(ctx, runId, 1_500.4);
    await repos.workflows.addActiveMs(ctx, runId, -20);
    await repos.workflows.addActiveMs(ctx, runId, 500);
    expect(await repos.workflows.activeMs(ctx, runId)).toBe(2_000);
  });
});
