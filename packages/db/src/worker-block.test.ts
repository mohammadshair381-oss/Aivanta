// The unrecognized-worker block (PROGRESS D9): MongoDB itself refuses leases held by the blocked
// worker, the command never replaces rules it did not create, and it can be undone.
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createRepositories } from './repositories';
import { type TestDatabase, createTestDatabase } from './testing';
import {
  BLOCKED_WORKER_PATTERN,
  WorkerBlockError,
  applyWorkerBlock,
  readWorkerBlock,
  removeWorkerBlock,
  workerBlockRules,
} from './worker-block';

const MAC = 'applys-MacBook-Pro.local-23215';
const PC = 'IdeaPad-Gaming-3-2716';
const NOW = new Date('2026-12-07T10:00:00Z');
let db: TestDatabase;
let repos: ReturnType<typeof createRepositories>;
const native = () => db.connection.db!;
const states = async () => (await readWorkerBlock(native())).collections.map((c) => [c.name, c.state]);

beforeAll(async () => {
  db = await createTestDatabase(inject('mongoUri'), 'worker_block');
  repos = createRepositories(db);
});
afterAll(async () => {
  await db.dropAndClose();
});
beforeEach(async () => {
  for (const name of ['jobs', 'locks', 'workers'])
    await native()
      .dropCollection(name)
      .catch(() => undefined);
});

describe('blocking an unrecognized worker (D9)', () => {
  it('creates the rules when the collections do not exist yet, and confirms them', async () => {
    expect((await readWorkerBlock(native())).collections).toEqual([
      { name: 'jobs', exists: false, state: 'absent', current: null },
      { name: 'locks', exists: false, state: 'absent', current: null },
      { name: 'workers', exists: false, state: 'absent', current: null },
    ]);
    const result = await applyWorkerBlock(native());
    expect(result.changed).toEqual(['jobs', 'locks', 'workers']);
    expect(await states()).toEqual([
      ['jobs', 'applied'],
      ['locks', 'applied'],
      ['workers', 'applied'],
    ]);
  });

  it('makes MongoDB refuse leases for the blocked worker only, and can be undone', async () => {
    // Existing collections with data (the usual case).
    await repos.leases.acquire('scheduler', PC, 30_000, NOW);
    expect((await applyWorkerBlock(native())).changed).toEqual(['jobs', 'locks', 'workers']);

    // The blocked worker can neither take a free lease nor renew one.
    await expect(repos.leases.acquire('alert-evaluator', MAC, 30_000, NOW)).rejects.toMatchObject({
      code: 121,
    });
    // Healthy workers carry on: renew, take over, take new leases.
    expect(await repos.leases.acquire('scheduler', PC, 30_000, NOW)).toMatchObject({ acquired: false });
    expect(await repos.leases.acquire('retention', 'other-host-1', 30_000, NOW)).toMatchObject({
      acquired: true,
    });

    // Running it again changes nothing.
    expect((await applyWorkerBlock(native())).changed).toEqual([]);

    // Undo: the rules go, and the same lease is allowed again.
    expect((await removeWorkerBlock(native())).changed).toEqual(['jobs', 'locks', 'workers']);
    expect(await states()).toEqual([
      ['jobs', 'absent'],
      ['locks', 'absent'],
      ['workers', 'absent'],
    ]);
    expect(await repos.leases.acquire('alert-evaluator', MAC, 30_000, NOW)).toMatchObject({ acquired: true });
  });

  it('never replaces or removes validation rules it did not create', async () => {
    await native().createCollection('locks', { validator: { holder: { $type: 'string' } } });
    expect(await states()).toEqual([
      ['jobs', 'absent'],
      ['locks', 'other'],
      ['workers', 'absent'],
    ]);
    await expect(applyWorkerBlock(native())).rejects.toThrow(WorkerBlockError);
    await expect(applyWorkerBlock(native())).rejects.toThrow(/locks already has other validation rules/);
    // Nothing was changed, not even the collection without rules.
    expect(await states()).toEqual([
      ['jobs', 'absent'],
      ['locks', 'other'],
      ['workers', 'absent'],
    ]);
    expect((await removeWorkerBlock(native())).changed).toEqual([]);
    expect(await states()).toEqual([
      ['jobs', 'absent'],
      ['locks', 'other'],
      ['workers', 'absent'],
    ]);
  });

  it('is the exact rule set applied by hand on 2026-12-05', () => {
    expect(BLOCKED_WORKER_PATTERN).toBe('^applys-MacBook-Pro\\.local');
    expect(workerBlockRules()).toEqual({
      jobs: {
        validator: {
          $or: [{ workerId: null }, { workerId: { $not: { $regex: '^applys-MacBook-Pro\\.local' } } }],
        },
        validationLevel: 'moderate',
        validationAction: 'error',
      },
      locks: {
        validator: {
          $or: [{ holder: null }, { holder: { $not: { $regex: '^applys-MacBook-Pro\\.local' } } }],
        },
        validationLevel: 'strict',
        validationAction: 'error',
      },
      workers: {
        validator: {
          $and: [
            { $or: [{ _id: null }, { _id: { $not: { $regex: '^applys-MacBook-Pro\\.local' } } }] },
            { $or: [{ hostname: null }, { hostname: { $not: { $regex: '^applys-MacBook-Pro\\.local' } } }] },
          ],
        },
        validationLevel: 'strict',
        validationAction: 'error',
      },
    });
  });

  it('keeps the blocked worker from registering as an online worker, under any ID; other workers are unaffected', async () => {
    const beat = (id: string, hostname: string) =>
      repos.execution.heartbeatWorker(
        {
          _id: id,
          hostname,
          pid: 1,
          version: '1.0.0',
          startedAt: NOW,
          lastHeartbeatAt: NOW,
          activeJobs: 0,
          rssMb: 100,
          status: 'running',
          capabilities: [],
        },
        60_000,
      );
    await beat(PC, 'IdeaPad-Gaming-3');
    await applyWorkerBlock(native());
    // Its own ID, and another ID from the same host: both refused by MongoDB.
    await expect(beat(MAC, 'applys-MacBook-Pro.local')).rejects.toMatchObject({ code: 121 });
    await expect(beat('renamed-worker-1', 'applys-MacBook-Pro.local')).rejects.toMatchObject({ code: 121 });
    // This PC keeps heartbeating, a new healthy worker can register, and records still expire.
    await expect(beat(PC, 'IdeaPad-Gaming-3')).resolves.toMatchObject({ acknowledged: true });
    await expect(beat('other-host-1', 'other-host')).resolves.toMatchObject({ acknowledged: true });
    expect((await repos.execution.workers()).map((w) => w._id).sort()).toEqual([PC, 'other-host-1']);
    await repos.execution.removeWorker('other-host-1');
    expect((await repos.execution.workers()).map((w) => w._id)).toEqual([PC]);
  });
});
