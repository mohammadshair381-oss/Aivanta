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

  it('applies the initial migration once and records it', async () => {
    expect(await pendingMigrations(db, migrations)).toEqual(['0001-initial-system-info']);

    const first = await runMigrations(db, migrations);
    expect(first).toEqual({ applied: ['0001-initial-system-info'], alreadyApplied: [] });

    const info = await db.models.SystemInfo.findById(SYSTEM_INFO_ID).lean();
    expect(info?.product).toBe('TriggerX');

    const second = await runMigrations(db, migrations);
    expect(second).toEqual({ applied: [], alreadyApplied: ['0001-initial-system-info'] });
    expect(await pendingMigrations(db, migrations)).toEqual([]);

    const record = await db.connection.collection(MIGRATIONS_COLLECTION).findOne({});
    expect(record).toMatchObject({ _id: '0001-initial-system-info', status: 'applied' });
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
