import { type Repositories, type TriggerDoc, createRepositories, ensureIndexes } from '@aivanta/db';
import { type TestDatabase, createTestDatabase } from '@aivanta/db/testing';
import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { SCHEDULER_LEASE } from './scheduler';
import {
  FakeClock,
  createPrompt,
  createScheduleTrigger,
  everyMinute,
  makeScheduler,
  slotsOf,
} from './test-fixtures';

let db: TestDatabase;
let repos: Repositories;
let ctx: { workspaceId: string };
let promptId: Types.ObjectId;
const T0 = '2099-01-01T09:00:00.000Z';

const runsOf = (trigger: Pick<TriggerDoc, '_id'>) =>
  db.models.Run.find({ workspaceId: new Types.ObjectId(ctx.workspaceId), triggerId: trigger._id })
    .sort({ scheduledFor: 1 })
    .lean();
const reload = (trigger: Pick<TriggerDoc, '_id'>) =>
  db.models.Trigger.findOne({ workspaceId: new Types.ObjectId(ctx.workspaceId), _id: trigger._id }).lean();

beforeAll(async () => {
  db = await createTestDatabase(inject('mongoUri'), 'worker_scheduler');
  await ensureIndexes(db);
  repos = createRepositories(db);
});

afterAll(async () => {
  await db.dropAndClose();
});

beforeEach(async () => {
  await Promise.all(Object.values(db.connection.collections).map((c) => c.deleteMany({})));
  ctx = { workspaceId: new Types.ObjectId().toString() };
  promptId = await createPrompt(repos, ctx);
});

describe('firing due slots (P7-02)', () => {
  it('creates a queued run for the slot and advances nextFireAt', async () => {
    const clock = new FakeClock(Date.parse(T0) + 500);
    const trigger = await createScheduleTrigger(db, repos, ctx, promptId, {
      schedule: {},
      nextFireAt: new Date(T0),
    });
    const scheduler = makeScheduler(db, clock, { workerId: 'w1' });
    expect(await scheduler.tick()).toMatchObject({ role: 'leader', token: 1, processed: 1, runsCreated: 1 });
    const [run, ...rest] = await runsOf(trigger);
    expect(rest).toHaveLength(0);
    expect(run).toMatchObject({
      status: 'queued',
      source: 'schedule',
      scheduledFor: new Date(T0),
      idempotencyKey: `schedule:${trigger._id.toString()}:${T0}`,
      input: { when: T0 },
    });
    expect(await reload(trigger)).toMatchObject({
      nextFireAt: new Date('2099-01-01T09:01:00Z'),
      nextDueAt: new Date('2099-01-01T09:01:00Z'),
      firedCount: 1,
      lastFiredAt: new Date(T0),
      lastRunStatus: 'queued',
      // The trigger points at the run it describes, so the run's later status changes reach it.
      lastRunId: run!._id,
      lastRunVersion: 0,
      schedulerFence: 1,
    });
    // Nothing more until the next slot.
    expect((await scheduler.tick()).processed).toBe(0);
    expect(await db.models.SchedulerState.findById(SCHEDULER_LEASE).lean()).toMatchObject({
      leaderId: 'w1',
      runsCreated: 1,
    });
  });

  it('finds due triggers through the nextDueAt index (no COLLSCAN)', async () => {
    const plan = (await db.models.Trigger.find({ nextDueAt: db.mongoose.trusted({ $lte: new Date(T0) }) })
      .setOptions({ crossWorkspace: true })
      .sort({ nextDueAt: 1 })
      .limit(100)
      .explain('queryPlanner')) as unknown as Array<{ queryPlanner: { winningPlan: unknown } }>;
    const text = JSON.stringify(plan);
    expect(text).toContain('IXSCAN');
    expect(text).not.toContain('COLLSCAN');
  });

  it('applies jitter to the due time, never to the slot', async () => {
    const clock = new FakeClock(Date.parse(T0) + 500);
    const trigger = await createScheduleTrigger(db, repos, ctx, promptId, {
      schedule: {},
      policy: { jitterSeconds: 20 },
      nextFireAt: new Date(T0),
    });
    await makeScheduler(db, clock, { workerId: 'w1' }).tick();
    // The fake RNG returns 0.5: the next slot is due 10 s after it.
    expect(await reload(trigger)).toMatchObject({
      nextFireAt: new Date('2099-01-01T09:01:00Z'),
      nextDueAt: new Date('2099-01-01T09:01:10Z'),
    });
  });
});

describe('no duplicate or skipped slots (P7-03)', () => {
  for (const transactions of ['on', 'off'] as const) {
    it(`3 concurrent schedulers with crashes between run creation and advance (transactions ${transactions})`, async () => {
      const clock = new FakeClock(Date.parse(T0));
      const triggers = await Promise.all(
        Array.from({ length: 4 }, () =>
          createScheduleTrigger(db, repos, ctx, promptId, { schedule: {}, nextFireAt: new Date(T0) }),
        ),
      );
      const crashed = new Set<number>();
      let calls = 0;
      const schedulers = [0, 1, 2].map((i) =>
        makeScheduler(
          db,
          clock,
          { workerId: `w${i}`, transactions, misfireGraceSeconds: 3_600, leaseTtlMs: 10_000 },
          {
            afterRunsCreated: () => {
              calls += 1;
              // Whichever worker is writing at these moments dies mid-trigger (and restarts later).
              if ([3, 11, 23, 37].includes(calls)) {
                crashed.add(i);
                throw new Error(`worker w${i} crashed`);
              }
            },
          },
        ),
      );
      const steps = 15;
      for (let step = 0; step < steps; step += 1) {
        // The lease (10 s) lapses between steps (60 s), so all live workers race for it each time.
        await Promise.all(
          schedulers.map((s, i) => (crashed.has(i) && step % 2 === 0 ? null : s.tick().catch(() => null))),
        );
        if (step < steps - 1) clock.advance(60);
      }
      // A last pass by a healthy worker finishes any slot a crash interrupted.
      const survivor = makeScheduler(db, clock, { workerId: 'w9', transactions, misfireGraceSeconds: 3_600 });
      clock.advance(15);
      await survivor.tick();

      const expected = everyMinute(T0, steps);
      for (const trigger of triggers) {
        expect(slotsOf(await runsOf(trigger))).toEqual(expected);
        expect((await reload(trigger))?.firedCount).toBe(steps);
      }
      expect(crashed.size).toBeGreaterThan(0);
      expect(calls).toBeGreaterThanOrEqual(37);
    });
  }

  it('the unique slot index rejects a second run for the same slot', async () => {
    const trigger = await createScheduleTrigger(db, repos, ctx, promptId, {
      schedule: {},
      nextFireAt: new Date(T0),
    });
    const base = (
      await db.models.Run.create([
        {
          workspaceId: new Types.ObjectId(ctx.workspaceId),
          idempotencyKey: 'a',
          triggerId: trigger._id,
          triggerName: 'x',
          source: 'schedule',
          target: { type: 'prompt', id: promptId, name: 'p', version: 1 },
          status: 'queued',
          attempt: 0,
          maxAttempts: 1,
          chainDepth: 0,
          parentRunId: null,
          input: {},
          context: {},
          scheduledFor: new Date(T0),
          retry: {},
          timeoutSeconds: 10,
          concurrencyPolicy: 'allow',
        },
      ])
    )[0]!.toObject();
    await expect(
      db.models.Run.create([{ ...base, _id: new Types.ObjectId(), idempotencyKey: 'b' }]),
    ).rejects.toMatchObject({ code: 11000 });
  });
});

describe('leader election (P7-01)', () => {
  it('one leader at a time; a standby takes over within 15 s of the leader dying', async () => {
    const clock = new FakeClock(Date.parse(T0));
    const a = makeScheduler(db, clock, { workerId: 'a' });
    const b = makeScheduler(db, clock, { workerId: 'b' });
    expect((await a.tick()).role).toBe('leader');
    expect((await b.tick()).role).toBe('standby');
    // `a` dies without releasing the lease. `b` keeps ticking every second.
    let waited = 0;
    while ((await b.tick()).role !== 'leader') {
      clock.advance(1);
      waited += 1;
    }
    expect(waited).toBeLessThanOrEqual(15);
    expect(b.status()).toMatchObject({ role: 'leader', leaderToken: 2 });
    expect((await a.tick()).role).toBe('standby');
  });

  it('a graceful stop hands leadership over immediately', async () => {
    const clock = new FakeClock(Date.parse(T0));
    const a = makeScheduler(db, clock, { workerId: 'a' });
    const b = makeScheduler(db, clock, { workerId: 'b' });
    await a.tick();
    await a.stop();
    expect(a.status().role).toBe('stopped');
    expect((await b.tick()).role).toBe('leader');
  });

  it("rejects a deposed leader's writes", async () => {
    const clock = new FakeClock(Date.parse(T0) + 500);
    const trigger = await createScheduleTrigger(db, repos, ctx, promptId, {
      schedule: {},
      nextFireAt: new Date(T0),
    });
    const b = makeScheduler(db, clock, { workerId: 'b', transactions: 'off' });
    const a = makeScheduler(
      db,
      clock,
      { workerId: 'a', transactions: 'off' },
      {
        // While `a` is between its two writes, it stalls past its lease and `b` takes over.
        afterRunsCreated: async () => {
          clock.advance(11);
          expect((await b.tick()).role).toBe('leader');
        },
      },
    );
    await a.tick();
    expect(slotsOf(await runsOf(trigger))).toEqual([T0]);
    expect(await reload(trigger)).toMatchObject({ schedulerFence: 2, firedCount: 1 });
    // Fencing at the storage level: a stale token can neither advance a trigger nor pass the lease check.
    const current = (await reload(trigger)) as TriggerDoc;
    expect(await repos.scheduler.advance(current, 1, { set: { nextFireAt: null }, inc: {} })).toBe(false);
    expect(await repos.leases.holds(SCHEDULER_LEASE, 'a', 1, clock.now())).toBe(false);
    const session = await db.connection.startSession();
    try {
      await session.withTransaction(async () => {
        expect(await repos.leases.fence(SCHEDULER_LEASE, 'a', 1, clock.now(), session)).toBe(false);
      });
    } finally {
      await session.endSession();
    }
  });
});

describe('misfires after downtime (P7-05)', () => {
  // Every 10 minutes; the worker was down from 09:00 to 09:45:30.
  const setup = (misfirePolicy: 'skip' | 'fire_once' | 'catch_up') =>
    createScheduleTrigger(db, repos, ctx, promptId, {
      schedule: { intervalSeconds: 600 },
      policy: { misfirePolicy, catchUpLimit: 3 },
      nextFireAt: new Date(T0),
    });
  const restart = () =>
    makeScheduler(db, new FakeClock(Date.parse('2099-01-01T09:45:30Z')), { workerId: 'w1' }).tick();

  it('skip records them and fires nothing', async () => {
    const trigger = await setup('skip');
    await restart();
    expect(await runsOf(trigger)).toHaveLength(0);
    expect(await reload(trigger)).toMatchObject({
      misfireCount: 5,
      lastMisfireAt: new Date('2099-01-01T09:40:00Z'),
      nextFireAt: new Date('2099-01-01T09:50:00Z'),
    });
  });

  it('fire_once runs the latest missed slot once', async () => {
    const trigger = await setup('fire_once');
    await restart();
    expect(slotsOf(await runsOf(trigger))).toEqual(['2099-01-01T09:40:00.000Z']);
    expect((await reload(trigger))?.misfireCount).toBe(4);
  });

  it('catch_up replays up to the limit', async () => {
    const trigger = await setup('catch_up');
    await restart();
    expect(slotsOf(await runsOf(trigger))).toEqual([
      '2099-01-01T09:20:00.000Z',
      '2099-01-01T09:30:00.000Z',
      '2099-01-01T09:40:00.000Z',
    ]);
    expect((await reload(trigger))?.misfireCount).toBe(2);
  });
});

describe('completion, errors and pausing (P7-06, P7-08, P7-09)', () => {
  it('completes a one-time schedule and turns it off', async () => {
    const trigger = await createScheduleTrigger(db, repos, ctx, promptId, {
      schedule: { kind: 'once', intervalSeconds: null, runAt: new Date(T0) },
      nextFireAt: new Date(T0),
    });
    const clock = new FakeClock(Date.parse(T0) + 200);
    await makeScheduler(db, clock, { workerId: 'w1' }).tick();
    expect(await runsOf(trigger)).toHaveLength(1);
    expect(await reload(trigger)).toMatchObject({
      enabled: false,
      nextFireAt: null,
      nextDueAt: null,
      scheduleCompletedAt: clock.now(),
    });
  });

  it('stops after max runs', async () => {
    const trigger = await createScheduleTrigger(db, repos, ctx, promptId, {
      schedule: { maxRuns: 2 },
      nextFireAt: new Date(T0),
    });
    const clock = new FakeClock(Date.parse(T0));
    const scheduler = makeScheduler(db, clock, { workerId: 'w1' });
    for (let i = 0; i < 4; i += 1) {
      await scheduler.tick();
      clock.advance(60);
    }
    expect(slotsOf(await runsOf(trigger))).toEqual(everyMinute(T0, 2));
    expect(await reload(trigger)).toMatchObject({ enabled: false, firedCount: 2, nextFireAt: null });
  });

  it('records a slot that cannot get a run and keeps going', async () => {
    const trigger = await createScheduleTrigger(db, repos, ctx, promptId, {
      schedule: {},
      nextFireAt: new Date(T0),
    });
    await repos.prompts.setArchived(ctx, promptId.toString(), true, null);
    await makeScheduler(db, new FakeClock(Date.parse(T0) + 100), { workerId: 'w1' }).tick();
    expect(await runsOf(trigger)).toHaveLength(0);
    expect(await reload(trigger)).toMatchObject({
      firedCount: 0,
      nextFireAt: new Date('2099-01-01T09:01:00Z'),
      lastScheduleError: { message: expect.stringMatching(/archived/), slot: new Date(T0) },
    });
  });

  it('never fires a paused trigger, and ignores a trigger changed since it was read', async () => {
    const paused = await createScheduleTrigger(db, repos, ctx, promptId, {
      schedule: {},
      nextFireAt: new Date(T0),
      enabled: false,
    });
    const clock = new FakeClock(Date.parse(T0) + 100);
    await makeScheduler(db, clock, { workerId: 'w1' }).tick();
    expect(await runsOf(paused)).toHaveLength(0);

    const edited = await createScheduleTrigger(db, repos, ctx, promptId, {
      schedule: {},
      nextFireAt: new Date(T0),
    });
    // The API moved the schedule (edit or pause) after the scheduler read the trigger.
    await repos.triggers.update(ctx, edited._id.toString(), { nextFireAt: null, nextDueAt: null }, null);
    expect(await repos.scheduler.advance(edited, 1, { set: { nextFireAt: new Date() }, inc: {} })).toBe(
      false,
    );
  });
});

describe('accuracy (P7-10)', () => {
  it('creates 100 runs within 2 s of their scheduled time, on the real clock', async () => {
    const start = Date.now() + 1_500;
    const triggers = await Promise.all(
      Array.from({ length: 100 }, (_, i) => {
        const at = new Date(Math.ceil((start + (i % 20) * 400) / 1000) * 1000);
        return createScheduleTrigger(db, repos, ctx, promptId, {
          schedule: { kind: 'once', intervalSeconds: null, runAt: at },
          nextFireAt: at,
        });
      }),
    );
    const scheduler = makeScheduler(db, { now: () => new Date() } as never, {
      workerId: 'w1',
      tickMs: 1_000,
    });
    scheduler.start();
    const deadline = Date.now() + 20_000;
    let runs: Awaited<ReturnType<typeof runsOf>> = [];
    while (Date.now() < deadline) {
      runs = await db.models.Run.find({ workspaceId: new Types.ObjectId(ctx.workspaceId) }).lean();
      if (runs.length >= triggers.length) break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    await scheduler.stop();
    expect(runs).toHaveLength(100);
    const delays = runs.map((r) => r.createdAt.getTime() - (r.scheduledFor as Date).getTime());
    expect(Math.min(...delays)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...delays)).toBeLessThanOrEqual(2_000);
  }, 40_000);
});
