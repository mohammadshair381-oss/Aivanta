// Phase 7 API behavior: schedule policies, nextFireAt/nextDueAt on save, pause/resume, upcoming
// fires and scheduler status.
import type { TestDatabase } from '@triggerx/db/testing';
import {
  type ScheduleConfig,
  type SchedulerStatus,
  type TriggerDetail,
  type UpcomingFires,
  apiRoutes,
} from '@triggerx/shared';
import type { Express } from 'express';
import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import {
  type TestClient,
  bootstrapAdmin,
  buildTestApp,
  clearDatabase,
  openTestDatabase,
} from '../../test-helpers';
import { createPrompt, createTrigger, triggerBody } from './trigger-test-helpers';

let db: TestDatabase;
let app: Express;
let admin: TestClient;
let promptId: string;
let clock = new Date('2099-03-01T10:00:00Z'); // a Sunday

const STATIC = { topic: { source: 'static' as const, value: 'news' } };
const hourly: ScheduleConfig = {
  kind: 'cron',
  cron: '0 * * * *',
  timezone: 'UTC',
  startAt: null,
  endAt: null,
  maxRuns: null,
  misfirePolicy: 'fire_once',
  catchUpLimit: 10,
  jitterSeconds: 0,
};
const scheduleTrigger = (schedule: Partial<ScheduleConfig>, name = 'Hourly') =>
  triggerBody(promptId, {
    name,
    type: 'schedule',
    schedule: { ...hourly, ...schedule } as ScheduleConfig,
    inputMapping: STATIC,
  });
const stored = (id: string) =>
  db.models.Trigger.findOne({ _id: new Types.ObjectId(id) })
    .setOptions({ crossWorkspace: true })
    .lean();

beforeAll(async () => {
  db = await openTestDatabase(inject('mongoUri'), 'api_scheduling');
});

afterAll(async () => {
  await db.dropAndClose();
});

beforeEach(async () => {
  clock = new Date('2099-03-01T10:00:00Z');
  await clearDatabase(db);
  ({ app } = await buildTestApp(db, { now: () => clock, random: () => 0.5 }));
  admin = await bootstrapAdmin(app);
  promptId = (await createPrompt(admin)).id;
});

describe('schedule policies (P7-05, P7-07)', () => {
  it('stores misfire policy, catch-up limit and jitter; the due time includes jitter', async () => {
    const trigger = await createTrigger(
      admin,
      scheduleTrigger({ misfirePolicy: 'catch_up', catchUpLimit: 5, jitterSeconds: 20 }),
    );
    expect(trigger.schedule).toMatchObject({ misfirePolicy: 'catch_up', catchUpLimit: 5, jitterSeconds: 20 });
    expect(trigger.nextFireAt).toBe('2099-03-01T11:00:00.000Z');
    expect(trigger.scheduleState).toEqual({
      misfireCount: 0,
      lastMisfireAt: null,
      completedAt: null,
      firedCount: 0,
      lastError: null,
    });
    expect((await stored(trigger.id))?.nextDueAt).toEqual(new Date('2099-03-01T11:00:10Z'));
  });

  it('defaults to fire_once, a catch-up limit of 10 and no jitter', async () => {
    const body = scheduleTrigger({});
    const schedule = body.schedule as Record<string, unknown>;
    delete schedule.misfirePolicy;
    delete schedule.catchUpLimit;
    delete schedule.jitterSeconds;
    const trigger = await createTrigger(admin, body);
    expect(trigger.schedule).toMatchObject({
      misfirePolicy: 'fire_once',
      catchUpLimit: 10,
      jitterSeconds: 0,
    });
  });

  it('accepts a seconds field but not more often than the minimum interval (P7-06)', async () => {
    await createTrigger(admin, scheduleTrigger({ cron: '30 0 9 * * 1-5' } as Partial<ScheduleConfig>));
    const res = await admin.write(
      'post',
      apiRoutes.triggers,
      scheduleTrigger({ cron: '*/5 * * * * *' } as Partial<ScheduleConfig>),
    );
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('must not fire more often than every 30 seconds');
  });
});

describe('pause, resume, edit and delete (P7-08, P7-09)', () => {
  it('pausing clears the due time; resuming continues from now', async () => {
    // Every 10 minutes; short clock moves keep the test's sign-in session alive.
    const every10 = { cron: '*/10 * * * *' } as Partial<ScheduleConfig>;
    const trigger = await createTrigger(admin, scheduleTrigger(every10));
    const paused = (await admin.write('put', apiRoutes.triggerEnabled(trigger.id), { enabled: false }))
      .body as TriggerDetail;
    expect(paused.nextFireAt).toBeNull();
    expect(await stored(trigger.id)).toMatchObject({ nextFireAt: null, nextDueAt: null });
    clock = new Date('2099-03-01T10:25:00Z');
    const resumed = (await admin.write('put', apiRoutes.triggerEnabled(trigger.id), { enabled: true }))
      .body as TriggerDetail;
    expect(resumed.nextFireAt).toBe('2099-03-01T10:30:00.000Z');
  });

  it('with catch-up, resuming replays the slots missed while paused', async () => {
    const trigger = await createTrigger(
      admin,
      scheduleTrigger({ cron: '*/10 * * * *', misfirePolicy: 'catch_up' } as Partial<ScheduleConfig>),
    );
    await admin.write('put', apiRoutes.triggerEnabled(trigger.id), { enabled: false });
    await db.models.Trigger.collection.updateOne(
      { _id: new Types.ObjectId(trigger.id) },
      { $set: { lastFiredAt: new Date('2099-03-01T10:00:00Z') } },
    );
    clock = new Date('2099-03-01T10:45:00Z');
    const resumed = (await admin.write('put', apiRoutes.triggerEnabled(trigger.id), { enabled: true }))
      .body as TriggerDetail;
    // The scheduler sees 10:10 as overdue and replays the missed slots (up to the catch-up limit).
    expect(resumed.nextFireAt).toBe('2099-03-01T10:10:00.000Z');
  });

  it('editing recalculates the next fire time; deleting stops it', async () => {
    const trigger = await createTrigger(admin, scheduleTrigger({}));
    const edited = (
      await admin.write(
        'put',
        apiRoutes.trigger(trigger.id),
        scheduleTrigger({ cron: '30 18 * * *' } as Partial<ScheduleConfig>),
      )
    ).body as TriggerDetail;
    expect(edited.nextFireAt, JSON.stringify(edited)).toBe('2099-03-01T18:30:00.000Z');
    expect((await stored(trigger.id))?.nextDueAt).toEqual(new Date('2099-03-01T18:30:00Z'));
    expect((await admin.write('delete', apiRoutes.trigger(trigger.id))).status).toBe(204);
    expect(await stored(trigger.id)).toMatchObject({ nextFireAt: null, nextDueAt: null, enabled: false });
  });
});

describe('upcoming fires and scheduler status (P7-11, P7-12)', () => {
  it('lists the next 7 days across schedule triggers, soonest first', async () => {
    await createTrigger(admin, scheduleTrigger({ cron: '0 9 * * *' } as Partial<ScheduleConfig>, 'Daily 9'));
    await createTrigger(
      admin,
      scheduleTrigger({ cron: '0 12 * * 1' } as Partial<ScheduleConfig>, 'Monday noon'),
    );
    const off = await createTrigger(admin, scheduleTrigger({}, 'Paused hourly'));
    await admin.write('put', apiRoutes.triggerEnabled(off.id), { enabled: false });

    const res = await admin.get(`${apiRoutes.triggerUpcoming}?days=7`);
    expect(res.status).toBe(200);
    const body = res.body as UpcomingFires;
    expect(body.items).toHaveLength(8); // 7 × daily + 1 × Monday
    expect(body.items.slice(0, 3).map((i) => `${i.at} ${i.triggerName}`)).toEqual([
      '2099-03-02T09:00:00.000Z Daily 9',
      '2099-03-02T12:00:00.000Z Monday noon',
      '2099-03-03T09:00:00.000Z Daily 9',
    ]);
    expect(body).toMatchObject({
      from: '2099-03-01T10:00:00.000Z',
      to: '2099-03-08T10:00:00.000Z',
      truncated: false,
    });
    expect((await admin.get(`${apiRoutes.triggerUpcoming}?days=0`)).status).toBe(400);
  });

  it('reports the scheduler as healthy while it ticks', async () => {
    expect((await admin.get(apiRoutes.schedulerStatus)).body).toEqual({
      healthy: false,
      leaderId: null,
      lastTickAt: null,
      lagMs: null,
      runsCreated: 0,
      misfires: 0,
    } satisfies SchedulerStatus);
    await db.models.SchedulerState.create({
      _id: 'scheduler',
      leaderId: 'worker-1',
      token: 3,
      lastTickAt: new Date(clock.getTime() - 2_000),
      lagMs: 120,
      runsCreated: 42,
      misfires: 1,
      updatedAt: clock,
    });
    expect((await admin.get(apiRoutes.schedulerStatus)).body).toMatchObject({
      healthy: true,
      leaderId: 'worker-1',
      lagMs: 120,
    });
    clock = new Date(clock.getTime() + 60_000);
    expect((await admin.get(apiRoutes.schedulerStatus)).body).toMatchObject({ healthy: false });
  });
});
