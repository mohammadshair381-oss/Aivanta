// The JobQueue contract suite (P8-17): every implementation must pass it. Import it from a test
// file of the implementation and pass a factory that returns a fresh, empty queue on a fake clock.
import { describe, expect, it } from 'vitest';
import type { JobQueue } from './types';

export interface ContractClock {
  now: () => Date;
  advance(ms: number): void;
}

export interface ContractSetup {
  queue: JobQueue;
  clock: ContractClock;
}

const WS = 'ws1';
const job = (id: string, extra: Partial<Parameters<JobQueue['enqueue']>[0]> = {}) => ({
  id,
  workspaceId: WS,
  type: 'run',
  maxAttempts: 3,
  ...extra,
});

export function describeJobQueueContract(name: string, setup: () => Promise<ContractSetup>): void {
  describe(`JobQueue contract: ${name}`, () => {
    it('enqueues idempotently by ID', async () => {
      const { queue } = await setup();
      expect(await queue.enqueue(job('a', { payload: { x: 1 } }))).toBe(true);
      expect(await queue.enqueue(job('a', { payload: { x: 2 } }))).toBe(false);
      expect(await queue.get('a')).toMatchObject({ status: 'queued', attempt: 0, payload: { x: 1 } });
    });

    it('claims by priority, then oldest; delayed jobs wait', async () => {
      const { queue, clock } = await setup();
      await queue.enqueue(job('old'));
      clock.advance(10);
      await queue.enqueue(job('new'));
      await queue.enqueue(job('urgent', { priority: 5 }));
      await queue.enqueue(job('later', { availableAt: new Date(clock.now().getTime() + 60_000) }));
      const order = [];
      for (let i = 0; i < 4; i += 1)
        order.push((await queue.claim({ workerId: 'w', leaseMs: 30_000 }))?.id ?? null);
      expect(order).toEqual(['urgent', 'old', 'new', null]);
      clock.advance(60_000);
      expect((await queue.claim({ workerId: 'w', leaseMs: 30_000 }))?.id).toBe('later');
    });

    it('filters by job type', async () => {
      const { queue } = await setup();
      await queue.enqueue(job('d', { type: 'delivery' }));
      expect(await queue.claim({ workerId: 'w', leaseMs: 1_000, types: ['run'] })).toBeNull();
      expect((await queue.claim({ workerId: 'w', leaseMs: 1_000, types: ['delivery'] }))?.id).toBe('d');
    });

    it('never gives one job to two concurrent claimers', async () => {
      const { queue } = await setup();
      for (let i = 0; i < 20; i += 1) await queue.enqueue(job(`j${i}`));
      const claims = await Promise.all(
        Array.from({ length: 40 }, (_, i) => queue.claim({ workerId: `w${i}`, leaseMs: 30_000 })),
      );
      const ids = claims.filter((c) => c !== null).map((c) => c.id);
      expect(ids).toHaveLength(20);
      expect(new Set(ids).size).toBe(20);
      expect(new Set(claims.filter((c) => c !== null).map((c) => c.leaseToken)).size).toBe(20);
    });

    it('accepts results only from the current lease holder', async () => {
      const { queue, clock } = await setup();
      await queue.enqueue(job('a'));
      const first = (await queue.claim({ workerId: 'w1', leaseMs: 1_000 }))!;
      expect(await queue.complete('a', 'not-the-token')).toBe(false);
      expect(await queue.extendLease('a', first.leaseToken, 1_000)).toEqual({ cancelRequested: false });
      clock.advance(1_500);
      expect((await queue.recoverExpired()).map((r) => r.outcome)).toEqual(['requeued']);
      const second = (await queue.claim({ workerId: 'w2', leaseMs: 1_000 }))!;
      expect(second.attempt).toBe(2);
      // The stalled first worker comes back: everything it tries is rejected.
      expect(await queue.extendLease('a', first.leaseToken, 1_000)).toBeNull();
      expect(await queue.complete('a', first.leaseToken)).toBe(false);
      expect(await queue.fail('a', first.leaseToken, { error: 'late', retryAt: null })).toBeNull();
      expect(await queue.complete('a', second.leaseToken)).toBe(true);
      expect((await queue.get('a'))?.status).toBe('succeeded');
    });

    it('retries, fails, and dead-letters when attempts run out', async () => {
      const { queue, clock } = await setup();
      await queue.enqueue(job('r', { maxAttempts: 2 }));
      const a1 = (await queue.claim({ workerId: 'w', leaseMs: 1_000 }))!;
      const retryAt = new Date(clock.now().getTime() + 5_000);
      expect(await queue.fail('r', a1.leaseToken, { error: 'boom', retryAt })).toBe('retry_scheduled');
      expect(await queue.get('r')).toMatchObject({
        status: 'queued',
        availableAt: retryAt,
        lastError: 'boom',
      });
      expect(await queue.claim({ workerId: 'w', leaseMs: 1_000 })).toBeNull();
      clock.advance(5_000);
      const a2 = (await queue.claim({ workerId: 'w', leaseMs: 1_000 }))!;
      expect(await queue.fail('r', a2.leaseToken, { error: 'boom again', retryAt: new Date() })).toBe(
        'dead_lettered',
      );

      await queue.enqueue(job('n'));
      const n = (await queue.claim({ workerId: 'w', leaseMs: 1_000 }))!;
      expect(await queue.fail('n', n.leaseToken, { error: 'bad request', retryAt: null })).toBe('failed');
      expect((await queue.stats()).byStatus).toMatchObject({ dead_lettered: 1, failed: 1 });
    });

    it('releases a job without counting the attempt', async () => {
      const { queue, clock } = await setup();
      await queue.enqueue(job('a'));
      const claimed = (await queue.claim({ workerId: 'w', leaseMs: 1_000 }))!;
      expect(await queue.release('a', claimed.leaseToken, new Date(clock.now().getTime() + 1_000))).toBe(
        true,
      );
      expect(await queue.get('a')).toMatchObject({ status: 'queued', attempt: 0, leaseToken: null });
    });

    it('cancels queued jobs at once and asks running ones to stop', async () => {
      const { queue } = await setup();
      await queue.enqueue(job('q'));
      expect(await queue.cancel('q')).toBe('cancelled');
      expect(await queue.claim({ workerId: 'w', leaseMs: 1_000 })).toBeNull();
      await queue.enqueue(job('r'));
      const running = (await queue.claim({ workerId: 'w', leaseMs: 1_000 }))!;
      expect(await queue.cancel('r')).toBe('requested');
      expect(await queue.extendLease('r', running.leaseToken, 1_000)).toEqual({ cancelRequested: true });
      expect(await queue.markCancelled('r', running.leaseToken)).toBe(true);
      expect(await queue.cancel('r')).toBeNull();
      expect(await queue.cancel('missing')).toBeNull();
    });

    it('dead-letters an expired job that has no attempts left', async () => {
      const { queue, clock } = await setup();
      await queue.enqueue(job('once', { maxAttempts: 1 }));
      await queue.claim({ workerId: 'w', leaseMs: 1_000 });
      clock.advance(2_000);
      const [recovered] = await queue.recoverExpired();
      expect(recovered).toMatchObject({
        outcome: 'dead_lettered',
        job: { id: 'once', status: 'dead_lettered' },
      });
      expect(recovered?.job.lastError).toMatch(/worker_lost/);
      expect(await queue.recoverExpired()).toEqual([]);
    });

    it('revives a job that ended for good: same job, attempts reset, once under concurrency', async () => {
      const { queue, clock } = await setup();
      await queue.enqueue(job('post', { maxAttempts: 1 }));
      const claimed = await queue.claim({ workerId: 'w', leaseMs: 1_000 });
      await queue.fail('post', claimed!.leaseToken, { error: 'boom', retryAt: clock.now() });
      expect((await queue.get('post'))?.status).toBe('dead_lettered');

      const at = new Date(clock.now().getTime() + 5_000);
      const revived = await Promise.all([1, 2, 3, 4].map(() => queue.revive('post', at)));
      expect(revived.filter(Boolean)).toHaveLength(1);
      expect(await queue.get('post')).toMatchObject({
        status: 'queued',
        attempt: 0,
        revivals: 1,
        availableAt: at,
        leaseToken: null,
        lastError: 'boom',
      });
      // Ready only at `availableAt`, then claimed as usual.
      expect(await queue.claim({ workerId: 'w', leaseMs: 1_000 })).toBeNull();
      clock.advance(5_000);
      const again = await queue.claim({ workerId: 'w2', leaseMs: 1_000 });
      expect(again).toMatchObject({ id: 'post', attempt: 1, revivals: 1 });
      expect(await queue.complete('post', again!.leaseToken)).toBe(true);

      // A failed (not dead-lettered) job can be revived too.
      await queue.enqueue(job('f', { maxAttempts: 2 }));
      const f = await queue.claim({ workerId: 'w', leaseMs: 1_000 });
      await queue.fail('f', f!.leaseToken, { error: 'no', retryAt: null });
      expect((await queue.revive('f', clock.now()))?.status).toBe('queued');
    });

    it('never revives a job that is queued, running, succeeded, cancelled or unknown', async () => {
      const { queue, clock } = await setup();
      await queue.enqueue(job('queued'));
      await queue.enqueue(job('done'));
      await queue.enqueue(job('stop'));
      const done = await queue.claim({ workerId: 'w', leaseMs: 1_000 });
      await queue.complete(done!.id, done!.leaseToken);
      const running = await queue.claim({ workerId: 'w', leaseMs: 60_000 });
      await queue.cancel('stop');
      for (const id of ['queued', done!.id, running!.id, 'stop', 'missing'])
        expect(await queue.revive(id, clock.now()), id).toBeNull();
      expect((await queue.get(running!.id))?.status).toBe('running');
      expect((await queue.get(done!.id))?.revivals).toBe(0);
    });

    it('reports counts by status', async () => {
      const { queue } = await setup();
      await queue.enqueue(job('a'));
      await queue.enqueue(job('b'));
      await queue.claim({ workerId: 'w', leaseMs: 1_000 });
      const stats = await queue.stats();
      expect(stats.byStatus).toMatchObject({ queued: 1, running: 1 });
      expect(stats.ready).toBe(1);
      expect(stats.oldestReadyAt).toBeInstanceOf(Date);
      await queue.claim({ workerId: 'w', leaseMs: 1_000 });
      expect((await queue.stats()).oldestReadyAt).toBeNull();
    });
  });
}
