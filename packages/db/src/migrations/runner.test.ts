import { Types } from 'mongoose';
import { afterEach, beforeEach, describe, expect, inject, it } from 'vitest';
import { SYSTEM_INFO_ID } from '../models';
import { type TestDatabase, createTestDatabase, testDbName } from '../testing';
import { createDatabase } from '../connection';
import {
  MIGRATIONS_COLLECTION,
  type Migration,
  MigrationError,
  migrations,
  pendingMigrations,
  runMigrations,
} from './index';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('runMigrations', () => {
  let db: TestDatabase;

  beforeEach(async () => {
    db = await createTestDatabase(inject('mongoUri'), 'migrations');
  });

  afterEach(async () => {
    await db.dropAndClose();
  });

  it('applies every migration once, in order, and records them', async () => {
    const ids = migrations.map((m) => m.id);
    expect(ids.slice(0, 3)).toEqual([
      '0001-initial-system-info',
      '0002-run-step-kinds',
      '0003-trigger-last-run',
    ]);
    expect(await pendingMigrations(db, migrations)).toEqual(ids);

    const first = await runMigrations(db, migrations);
    expect(first).toEqual({ applied: ids, alreadyApplied: [] });

    const info = await db.models.SystemInfo.findById(SYSTEM_INFO_ID).lean();
    // Migration 0001 was applied under the former name and applied migrations are never edited.
    expect(info?.product).toBe('TriggerX');

    const second = await runMigrations(db, migrations);
    expect(second).toEqual({ applied: [], alreadyApplied: ids });
    expect(await pendingMigrations(db, migrations)).toEqual([]);

    const record = await db.connection.collection(MIGRATIONS_COLLECTION).findOne({ _id: ids[0] as never });
    expect(record).toMatchObject({ _id: '0001-initial-system-info', status: 'applied' });
  });

  it("0003 points each trigger at its newest run and copies that run's current status", async () => {
    const triggers = db.connection.collection('triggers');
    const runs = db.connection.collection('runs');
    const workspaceId = new Types.ObjectId();
    const [stale, unused, synced] = [new Types.ObjectId(), new Types.ObjectId(), new Types.ObjectId()];
    const alreadyShown = new Types.ObjectId();
    // Before the fix: "queued" stored when the run was created, never updated, and no pointer.
    await triggers.insertMany([
      { _id: stale, workspaceId, lastRunStatus: 'queued', lastFiredAt: new Date('2099-01-02T09:20:00Z') },
      { _id: unused, workspaceId, lastRunStatus: null, lastFiredAt: null },
      { _id: synced, workspaceId, lastRunId: alreadyShown, lastRunVersion: 2, lastRunStatus: 'running' },
    ]);
    const newest = new Types.ObjectId();
    await runs.insertMany([
      {
        workspaceId,
        triggerId: stale,
        status: 'failed',
        createdAt: new Date('2099-01-01T09:20:01Z'),
        scheduledFor: new Date('2099-01-01T09:20:00Z'),
      },
      {
        _id: newest,
        workspaceId,
        triggerId: stale,
        status: 'succeeded',
        statusVersion: 2,
        createdAt: new Date('2099-01-02T09:20:01Z'),
        scheduledFor: new Date('2099-01-02T09:20:00Z'),
      },
      { workspaceId, triggerId: synced, status: 'succeeded', createdAt: new Date('2099-01-03T00:00:00Z') },
    ]);

    await runMigrations(db, migrations);
    expect(await triggers.findOne({ _id: stale })).toMatchObject({
      lastRunId: newest,
      lastRunVersion: 2,
      lastRunStatus: 'succeeded',
      lastFiredAt: new Date('2099-01-02T09:20:00Z'),
    });
    expect(await triggers.findOne({ _id: unused })).toMatchObject({ lastRunId: null, lastRunStatus: null });
    // A trigger already kept in step is left alone.
    expect(await triggers.findOne({ _id: synced })).toMatchObject({
      lastRunId: alreadyShown,
      lastRunStatus: 'running',
    });
  });

  it('0002 marks old run steps as browser steps and replaces the browser-only unique index', async () => {
    const steps = db.connection.collection('runSteps');
    await steps.createIndex(
      { workspaceId: 1, runId: 1, attempt: 1, index: 1 },
      { unique: true, name: 'workspaceId_1_runId_1_attempt_1_index_1' },
    );
    await steps.insertOne({ runId: 'r1', attempt: 1, index: 1, type: 'goto', status: 'succeeded' });
    await runMigrations(db, migrations);
    expect(await steps.findOne({ runId: 'r1' })).toMatchObject({ kind: 'browser' });
    expect((await steps.indexes()).map((i) => i.name)).not.toContain(
      'workspaceId_1_runId_1_attempt_1_index_1',
    );
  });

  it('lets exactly one of two concurrent runners apply a migration', async () => {
    let executions = 0;
    const slow: Migration = {
      id: '0001-slow',
      description: 'slow',
      async up() {
        executions += 1;
        await sleep(200);
      },
    };
    const other = createDatabase({ uri: inject('mongoUri'), dbName: db.config.dbName, connectRetries: 1 });
    await other.connect();
    try {
      const results = await Promise.allSettled([runMigrations(db, [slow]), runMigrations(other, [slow])]);
      // Whatever the interleaving, the migration body runs once and is recorded as applied once.
      // The losing runner either fails with MigrationError (overlap) or sees it already applied.
      expect(executions).toBe(1);
      const applied = results.flatMap((r) => (r.status === 'fulfilled' ? r.value.applied : []));
      expect(applied).toEqual(['0001-slow']);
      for (const r of results) {
        if (r.status === 'rejected') expect(r.reason).toBeInstanceOf(MigrationError);
      }
    } finally {
      await other.disconnect();
    }
  });

  it('marks a failing migration as failed and retries it on the next run', async () => {
    let shouldFail = true;
    const flaky: Migration = {
      id: '0001-flaky',
      description: 'flaky',
      async up() {
        if (shouldFail) throw new Error(`boom with ${db.config.uri}`);
      },
    };
    const error = await runMigrations(db, [flaky]).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(MigrationError);
    const failed = await db.connection.collection(MIGRATIONS_COLLECTION).findOne({});
    expect(failed).toMatchObject({ status: 'failed' });
    expect(String(failed?.error)).not.toContain(db.config.uri);

    shouldFail = false;
    expect((await runMigrations(db, [flaky])).applied).toEqual(['0001-flaky']);
  });

  it('refuses to continue past a migration left in the running state', async () => {
    await db.connection
      .collection<{ _id: string }>(MIGRATIONS_COLLECTION)
      .insertOne({ _id: '0001-initial-system-info', status: 'running', startedAt: new Date() } as never);
    await expect(runMigrations(db, migrations)).rejects.toThrow(/marked as running/);
  });

  it('rejects duplicate or unordered migration lists', async () => {
    const m = (id: string): Migration => ({ id, description: id, up: async () => undefined });
    await expect(runMigrations(db, [m('0002-b'), m('0001-a')])).rejects.toThrow(/id order/);
    await expect(runMigrations(db, [m('0001-a'), m('0001-a')])).rejects.toThrow(/Duplicate/);
  });

  it('uses unique database names per test', () => {
    expect(testDbName('x')).not.toBe(testDbName('x'));
  });
});
