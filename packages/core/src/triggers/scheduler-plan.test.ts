import { describe, expect, it } from 'vitest';
import {
  type CronSchedule,
  type IntervalSchedule,
  checkCron,
  nextFireTimes,
  validateSchedule,
} from './schedule';
import {
  DEFAULT_SCHEDULE_POLICY,
  type SchedulePolicy,
  dueAtFor,
  firstSlot,
  planSlots,
} from './scheduler-plan';

const at = (iso: string) => new Date(iso);
const isoList = (dates: Date[]) => dates.map((d) => d.toISOString());

const every10min: IntervalSchedule = {
  kind: 'interval',
  intervalSeconds: 600,
  timezone: 'UTC',
  startAt: null,
  endAt: null,
  maxRuns: null,
};
const ANCHOR = at('2027-01-01T00:00:00Z');
const policy = (p: Partial<SchedulePolicy> = {}): SchedulePolicy => ({ ...DEFAULT_SCHEDULE_POLICY, ...p });

const plan = (
  now: string,
  p: Partial<SchedulePolicy> = {},
  extra: { firedCount?: number; schedule?: IntervalSchedule } = {},
) =>
  planSlots({
    schedule: extra.schedule ?? every10min,
    policy: policy(p),
    nextFireAt: at('2027-01-01T01:00:00Z'),
    firedCount: extra.firedCount ?? 0,
    anchor: ANCHOR,
    now: at(now),
  });

describe('planSlots: on-time slots', () => {
  it('fires a slot that is due and moves to the next one', () => {
    expect(plan('2027-01-01T01:00:01Z')).toEqual({
      fire: [at('2027-01-01T01:00:00Z')],
      misfireCount: 0,
      lastMisfireAt: null,
      nextFireAt: at('2027-01-01T01:10:00Z'),
      exhausted: false,
    });
  });

  it('does nothing before the slot is due', () => {
    expect(plan('2027-01-01T00:59:59Z').fire).toEqual([]);
  });

  it('treats a slightly late slot (within the grace period) as on time', () => {
    expect(isoList(plan('2027-01-01T01:00:59Z').fire)).toEqual(['2027-01-01T01:00:00.000Z']);
  });
});

describe('planSlots: misfire policies after downtime (P7-05)', () => {
  // Down from 01:00 to 01:45:30 → slots 01:00 … 01:40 were missed (5), none is on time.
  const NOW = '2027-01-01T01:45:30Z';

  it('skip: records every missed slot, fires nothing', () => {
    const result = plan(NOW, { misfirePolicy: 'skip' });
    expect(result.fire).toEqual([]);
    expect(result.misfireCount).toBe(5);
    expect(result.lastMisfireAt).toEqual(at('2027-01-01T01:40:00Z'));
    expect(result.nextFireAt).toEqual(at('2027-01-01T01:50:00Z'));
  });

  it('fire_once (default): one run for the latest missed slot', () => {
    const result = plan(NOW);
    expect(isoList(result.fire)).toEqual(['2027-01-01T01:40:00.000Z']);
    expect(result.misfireCount).toBe(4);
  });

  it('fire_once: no extra run when an on-time slot exists', () => {
    const result = plan('2027-01-01T01:40:10Z');
    expect(isoList(result.fire)).toEqual(['2027-01-01T01:40:00.000Z']);
    expect(result.misfireCount).toBe(4);
  });

  it('catch_up: replays missed slots up to the limit, newest first kept', () => {
    const result = plan(NOW, { misfirePolicy: 'catch_up', catchUpLimit: 3 });
    expect(isoList(result.fire)).toEqual([
      '2027-01-01T01:20:00.000Z',
      '2027-01-01T01:30:00.000Z',
      '2027-01-01T01:40:00.000Z',
    ]);
    expect(result.misfireCount).toBe(2);
  });

  it('copes with very long downtime without walking every slot forever', () => {
    const fast = { ...every10min, intervalSeconds: 30 };
    const result = plan('2027-06-01T00:00:00Z', { misfirePolicy: 'skip' }, { schedule: fast });
    expect(result.misfireCount).toBe(10_000);
    expect(result.nextFireAt).toEqual(at('2027-06-01T00:00:30Z'));
  });
});

describe('planSlots: limits and completion (P7-06)', () => {
  it('stops at max runs and reports the schedule as exhausted', () => {
    const limited = { ...every10min, maxRuns: 3 };
    const result = plan('2027-01-01T01:00:01Z', {}, { schedule: limited, firedCount: 2 });
    expect(result.fire).toHaveLength(1);
    expect(result).toMatchObject({ nextFireAt: null, exhausted: true });
    const capped = plan(
      '2027-01-01T01:45:30Z',
      { misfirePolicy: 'catch_up' },
      { schedule: limited, firedCount: 1 },
    );
    expect(isoList(capped.fire)).toEqual(['2027-01-01T01:00:00.000Z', '2027-01-01T01:10:00.000Z']);
    expect(capped.exhausted).toBe(true);
  });

  it('completes at the end date', () => {
    const ending = { ...every10min, endAt: at('2027-01-01T01:05:00Z') };
    expect(plan('2027-01-01T01:00:01Z', {}, { schedule: ending })).toMatchObject({
      nextFireAt: null,
      exhausted: true,
    });
  });

  it('completes a one-time schedule after its run, or after missing it with skip', () => {
    const once = { kind: 'once' as const, runAt: at('2027-01-01T01:00:00Z'), timezone: 'UTC' };
    const base = { schedule: once, nextFireAt: once.runAt, firedCount: 0, anchor: ANCHOR };
    expect(planSlots({ ...base, policy: policy(), now: at('2027-01-01T01:00:01Z') })).toMatchObject({
      fire: [once.runAt],
      exhausted: true,
    });
    expect(
      planSlots({ ...base, policy: policy({ misfirePolicy: 'skip' }), now: at('2027-01-02T00:00:00Z') }),
    ).toMatchObject({ fire: [], misfireCount: 1, exhausted: true });
  });
});

describe('jitter (P7-07)', () => {
  it('delays the due time by 0 to N seconds, deterministically with an injected RNG', () => {
    const slot = at('2027-01-01T01:00:00Z');
    expect(dueAtFor(slot, 0, () => 0.9)).toBe(slot);
    expect(dueAtFor(slot, 30, () => 0)).toEqual(slot);
    expect(dueAtFor(slot, 30, () => 0.5)).toEqual(at('2027-01-01T01:00:15Z'));
    expect(dueAtFor(slot, 30, () => 0.999_999_99)).toEqual(at('2027-01-01T01:00:30Z'));
  });
});

describe('resume (P7-08)', () => {
  it('continues from now, unless catch-up replays what was missed while paused', () => {
    const options = { now: at('2027-01-01T03:05:00Z'), anchor: ANCHOR, firedCount: 0 };
    expect(firstSlot(every10min, options)).toEqual(at('2027-01-01T03:10:00Z'));
    expect(
      firstSlot(every10min, {
        ...options,
        policy: policy({ misfirePolicy: 'catch_up' }),
        resumeFrom: at('2027-01-01T02:00:00Z'),
      }),
    ).toEqual(at('2027-01-01T02:10:00Z'));
    expect(
      firstSlot(every10min, {
        ...options,
        policy: policy({ misfirePolicy: 'fire_once' }),
        resumeFrom: at('2027-01-01T02:00:00Z'),
      }),
    ).toEqual(at('2027-01-01T03:10:00Z'));
  });
});

describe('cron with seconds and DST (P7-04, P7-06)', () => {
  const cron = (expr: string, timezone: string): CronSchedule => ({
    kind: 'cron',
    cron: expr,
    timezone,
    startAt: null,
    endAt: null,
    maxRuns: null,
  });

  it('accepts an optional seconds field but keeps the minimum interval', () => {
    expect(checkCron('30 0 9 * * 1-5')).toBeNull();
    expect(checkCron('1 2 3 4 5 6 7')).toMatch(/five fields/);
    expect(
      isoList(nextFireTimes(cron('30 0 9 * * *', 'UTC'), { from: at('2027-01-01T00:00:00Z'), count: 1 })),
    ).toEqual(['2027-01-01T09:00:30.000Z']);
    const now = at('2027-01-01T00:00:00Z');
    expect(validateSchedule(cron('*/10 * * * * *', 'UTC'), { now })).toEqual([
      { field: 'cron', message: 'The schedule must not fire more often than every 30 seconds' },
    ]);
    expect(validateSchedule(cron('*/10 * * * * *', 'UTC'), { now, minIntervalSeconds: 5 })).toEqual([]);
    expect(validateSchedule(cron('0,30 * * * * *', 'UTC'), { now })).toEqual([]);
    // Regression: an invalid timezone is reported as such, not as a crash in the frequency check.
    expect(validateSchedule(cron('*/10 * * * * *', 'Mars/Base'), { now })).toEqual([
      { field: 'timezone', message: 'Choose a valid IANA timezone' },
    ]);
  });

  // US: 2027-03-14 02:00 → 03:00 and 2027-11-07 02:00 → 01:00. EU: 2027-03-28 02:00 → 03:00 and
  // 2027-10-31 03:00 → 02:00.
  const cases = [
    {
      zone: 'America/New_York',
      spring: '2027-03-13T12:00:00Z',
      fall: '2027-11-06T12:00:00Z',
      fallTime: '30 1 * * *',
    },
    {
      zone: 'Europe/Berlin',
      spring: '2027-03-27T12:00:00Z',
      fall: '2027-10-30T12:00:00Z',
      fallTime: '30 2 * * *',
    },
  ];

  for (const c of cases) {
    it(`${c.zone}: a skipped 02:30 fires once, at 03:30 after the clocks move`, () => {
      const times = nextFireTimes(cron('30 2 * * *', c.zone), { from: at(c.spring), count: 2 });
      expect(times.map((t) => t.toLocaleTimeString('en-GB', { timeZone: c.zone, hour12: false }))).toEqual([
        '03:30:00',
        '02:30:00',
      ]);
      expect(times[1]!.getTime() - times[0]!.getTime()).toBe(23 * 3_600_000);
    });

    it(`${c.zone}: a repeated time fires once`, () => {
      const times = nextFireTimes(cron(c.fallTime, c.zone), { from: at(c.fall), count: 2 });
      // One run on the change day and the next day's run 25 hours later: no second run in the repeated hour.
      expect(times[1]!.getTime() - times[0]!.getTime()).toBe(25 * 3_600_000);
    });
  }

  it('keeps sub-hourly schedules on real time through the repeated hour', () => {
    const times = nextFireTimes(cron('0 * * * *', 'America/New_York'), {
      from: at('2027-11-07T04:30:00Z'),
      count: 3,
    });
    expect(isoList(times)).toEqual([
      '2027-11-07T05:00:00.000Z',
      '2027-11-07T06:00:00.000Z',
      '2027-11-07T07:00:00.000Z',
    ]);
  });
});
