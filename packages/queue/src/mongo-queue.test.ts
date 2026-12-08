import { applyWorkerBlock, removeWorkerBlock } from '@aivanta/db';
import { type TestDatabase, createTestDatabase } from '@aivanta/db/testing';
import type { Db } from 'mongodb';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { type ContractClock, describeJobQueueContract } from './contract';
import { JOBS_COLLECTION, createMongoJobQueue, ensureQueueIndexes } from './mongo-queue';

let database: TestDatabase;
let db: Db;

function fakeClock(): ContractClock {
  let ms = Date.parse('2099-01-01T00:00:00Z');
  return { now: () => new Date(ms), advance: (delta) => (ms += delta) };
}

beforeAll(async () => {
  database = await createTestDatabase(inject('mongoUri'), 'queue');
  db = database.connection.db as unknown as Db;
  await ensureQueueIndexes(db);
});

afterAll(async () => {
  await database.dropAndClose();
});

describeJobQueueContract('MongoDB', async () => {
  await db.collection(JOBS_COLLECTION).deleteMany({});
  const clock = fakeClock();
  return { queue: createMongoJobQueue(db, { now: clock.now, changeStreams: false }), clock };
});

describe('MongoDB queue specifics (P8-01)', () => {
  it('claims through an index (no COLLSCAN)', async () => {
    const plan = await db
      .collection(JOBS_COLLECTION)
      .find({ status: 'queued', availableAt: { $lte: new Date() } })
      .sort({ priority: -1, availableAt: 1 })
      .limit(1)
      .explain('queryPlanner');
    const text = JSON.stringify(plan);
    expect(text).toContain('IXSCAN');
    expect(text).not.toContain('COLLSCAN');
  });

  it('wakes listeners through change streams when a job is enqueued', async () => {
    const queue = createMongoJobQueue(db);
    let woken = 0;
    const stop = queue.onReady(() => (woken += 1));
    // The change stream opens asynchronously; keep enqueueing until it reports.
    for (let i = 0; i < 50 && woken === 0; i += 1) {
      await queue.enqueue({ id: `wake-${i}`, workspaceId: 'w', type: 'run', maxAttempts: 1 });
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    stop();
    expect(woken).toBeGreaterThan(0);
  });

  it('works by polling alone (no change streams)', async () => {
    await db.collection(JOBS_COLLECTION).deleteMany({});
    const queue = createMongoJobQueue(db, { changeStreams: false });
    let woken = 0;
    const stop = queue.onReady(() => (woken += 1));
    await queue.enqueue({ id: 'p', workspaceId: 'w', type: 'run', maxAttempts: 1 });
    // No wake-up arrives, but a plain claim (what the consumer's poll does) finds the job.
    expect(woken).toBe(0);
    expect((await queue.claim({ workerId: 'w', leaseMs: 1_000 }))?.id).toBe('p');
    stop();
  });
});

describe('the unrecognized-worker block (PROGRESS D9)', () => {
  it('lets MongoDB refuse claims by the blocked worker, while other workers take the job', async () => {
    await db.collection(JOBS_COLLECTION).deleteMany({});
    const queue = createMongoJobQueue(db, { changeStreams: false });
    await queue.enqueue({ id: 'blocked-1', workspaceId: 'w', type: 'run', maxAttempts: 3 });
    await applyWorkerBlock(db);
    try {
      await expect(
        queue.claim({ workerId: 'applys-MacBook-Pro.local-23215', leaseMs: 30_000 }),
      ).rejects.toMatchObject({ code: 121 });
      // The refused claim changed nothing: the job is still waiting, unclaimed, attempt 0.
      expect(await queue.get('blocked-1')).toMatchObject({ status: 'queued', attempt: 0 });
      expect((await queue.claim({ workerId: 'IdeaPad-Gaming-3-2716', leaseMs: 30_000 }))?.id).toBe(
        'blocked-1',
      );
    } finally {
      await removeWorkerBlock(db);
    }
  });
});
