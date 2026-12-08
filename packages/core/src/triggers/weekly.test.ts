// Weekly schedules: chosen weekdays with one or more times a day, as used by publishing automations.
import { describe, expect, it } from 'vitest';
import { type WeeklySchedule, describeSchedule, nextFireTimes, validateSchedule } from './schedule';
import { firstSlot, planSlots } from './scheduler-plan';

const MONDAY = new Date('2026-12-07T00:00:00Z'); // Monday 05:00 in Karachi (UTC+5, no DST)
const iso = (dates: Date[]) => dates.map((d) => d.toISOString());
const weekly = (slots: WeeklySchedule['slots'], timezone = 'Asia/Karachi'): WeeklySchedule => ({
  kind: 'weekly',
  slots,
  timezone,
  startAt: null,
  endAt: null,
  maxRuns: null,
});
const POLICY = { misfirePolicy: 'fire_once' as const, catchUpLimit: 10, jitterSeconds: 0 };

describe('weekly schedules', () => {
  const schedule = weekly([
    { weekdays: [1, 3, 5], time: '09:00', enabled: true },
    { weekdays: [1, 3, 5], time: '17:30', enabled: true },
    { weekdays: [6], time: '11:00', enabled: true },
  ]);

  it('fires on the chosen weekdays, several times a day, with different times per weekday', () => {
    expect(iso(nextFireTimes(schedule, { from: MONDAY, count: 8 }))).toEqual([
      '2026-12-07T04:00:00.000Z', // Mon 09:00
      '2026-12-07T12:30:00.000Z', // Mon 17:30
      '2026-12-09T04:00:00.000Z', // Wed 09:00
      '2026-12-09T12:30:00.000Z', // Wed 17:30
      '2026-12-11T04:00:00.000Z', // Fri 09:00
      '2026-12-11T12:30:00.000Z', // Fri 17:30
      '2026-12-12T06:00:00.000Z', // Sat 11:00
      '2026-12-14T04:00:00.000Z', // next Mon 09:00
    ]);
  });

  it('keeps repeating week after week', () => {
    const times = nextFireTimes(schedule, { from: MONDAY, count: 70 });
    expect(times).toHaveLength(70);
    // Seven posts a week for ten weeks.
    expect(times[69]?.getTime()).toBeLessThan(MONDAY.getTime() + 71 * 86_400_000);
    expect(new Set(iso(times)).size).toBe(70);
  });

  it('leaves out a paused slot and a removed slot, without touching the others', () => {
    const paused = weekly([
      { weekdays: [1, 3, 5], time: '09:00', enabled: true },
      { weekdays: [1, 3, 5], time: '17:30', enabled: false },
    ]);
    expect(iso(nextFireTimes(paused, { from: MONDAY, count: 3 }))).toEqual([
      '2026-12-07T04:00:00.000Z',
      '2026-12-09T04:00:00.000Z',
      '2026-12-11T04:00:00.000Z',
    ]);
    const removed = weekly([{ weekdays: [6], time: '11:00', enabled: true }]);
    expect(iso(nextFireTimes(removed, { from: MONDAY, count: 2 }))).toEqual([
      '2026-12-12T06:00:00.000Z',
      '2026-12-19T06:00:00.000Z',
    ]);
  });

  it('fires once when two slots name the same moment', () => {
    const overlap = weekly([
      { weekdays: [1, 2], time: '09:00', enabled: true },
      { weekdays: [1], time: '09:00', enabled: true },
    ]);
    expect(iso(nextFireTimes(overlap, { from: MONDAY, count: 3 }))).toEqual([
      '2026-12-07T04:00:00.000Z',
      '2026-12-08T04:00:00.000Z',
      '2026-12-14T04:00:00.000Z',
    ]);
  });

  it('keeps the wall-clock time across a daylight saving change', () => {
    const berlin = weekly(
      [{ weekdays: [1, 2, 3, 4, 5, 6, 7], time: '09:00', enabled: true }],
      'Europe/Berlin',
    );
    // Clocks go back on Sunday 25 October 2026: 09:00 is 07:00 UTC before and 08:00 UTC after.
    expect(iso(nextFireTimes(berlin, { from: new Date('2026-10-24T00:00:00Z'), count: 3 }))).toEqual([
      '2026-10-24T07:00:00.000Z',
      '2026-10-25T08:00:00.000Z',
      '2026-10-26T08:00:00.000Z',
    ]);
  });

  it('honours an end date and a maximum number of runs', () => {
    const bounded = { ...schedule, endAt: new Date('2026-12-09T05:00:00Z') };
    expect(nextFireTimes(bounded, { from: MONDAY, count: 10 })).toHaveLength(3);
    expect(
      nextFireTimes({ ...schedule, maxRuns: 5 }, { from: MONDAY, count: 10, firedCount: 3 }),
    ).toHaveLength(2);
  });

  it('describes the schedule for people', () => {
    expect(describeSchedule(schedule)).toBe('Mon, Wed, Fri at 09:00 and 17:30; Sat at 11:00 (Asia/Karachi)');
    expect(
      describeSchedule(
        weekly([
          { weekdays: [1, 2, 3, 4, 5], time: '08:15', enabled: true },
          { weekdays: [6, 7], time: '10:00', enabled: true },
          { weekdays: [7, 1, 2, 3, 4, 5, 6], time: '20:00', enabled: false },
        ]),
      ),
    ).toBe('Weekdays at 08:15; Weekends at 10:00 (Asia/Karachi)');
    expect(
      describeSchedule(weekly([{ weekdays: [1, 2, 3, 4, 5, 6, 7], time: '07:00', enabled: true }])),
    ).toBe('Every day at 07:00 (Asia/Karachi)');
    expect(describeSchedule(weekly([{ weekdays: [1], time: '07:00', enabled: false }]))).toBe(
      'No active times (Asia/Karachi)',
    );
  });

  it('validates slots, and allows a schedule whose slots are all paused', () => {
    const issues = (slots: WeeklySchedule['slots'], timezone?: string) =>
      validateSchedule(weekly(slots, timezone), { now: MONDAY }).map((issue) => issue.field);
    expect(issues(schedule.slots)).toEqual([]);
    expect(issues([])).toEqual(['slots']);
    expect(issues([{ weekdays: [1], time: '9:00', enabled: true }])).toEqual(['slots.0.time']);
    expect(issues([{ weekdays: [1], time: '24:00', enabled: true }])).toEqual(['slots.0.time']);
    expect(issues([{ weekdays: [], time: '09:00', enabled: true }])).toEqual(['slots.0.weekdays']);
    expect(issues([{ weekdays: [1, 1], time: '09:00', enabled: true }])).toEqual(['slots.0.weekdays']);
    expect(issues([{ weekdays: [0, 8], time: '09:00', enabled: true }])).toEqual(['slots.0.weekdays']);
    expect(issues(schedule.slots, 'Mars/Olympus')).toEqual(['timezone']);
    expect(issues([{ weekdays: [1], time: '09:00', enabled: false }])).toEqual([]);
    // A minimum interval longer than the gap between two slots is reported.
    expect(
      validateSchedule(
        weekly([
          { weekdays: [1], time: '09:00', enabled: true },
          { weekdays: [1], time: '09:10', enabled: true },
        ]),
        { now: MONDAY, minIntervalSeconds: 1_800 },
      ).map((issue) => issue.field),
    ).toEqual(['slots']);
  });
});

describe('weekly schedules in the scheduler plan', () => {
  const schedule = weekly([
    { weekdays: [1, 2, 3, 4, 5, 6, 7], time: '09:00', enabled: true },
    { weekdays: [1, 2, 3, 4, 5, 6, 7], time: '18:00', enabled: true },
  ]);
  const plan = (nextFireAt: string, now: string, misfirePolicy: 'skip' | 'fire_once' = 'fire_once') =>
    planSlots({
      schedule,
      policy: { ...POLICY, misfirePolicy },
      nextFireAt: new Date(nextFireAt),
      firedCount: 0,
      anchor: MONDAY,
      now: new Date(now),
    });

  it('fires a due slot once and moves to the next time of the same day', () => {
    const result = plan('2026-12-07T04:00:00Z', '2026-12-07T04:00:01Z');
    expect(iso(result.fire)).toEqual(['2026-12-07T04:00:00.000Z']);
    expect(result.nextFireAt?.toISOString()).toBe('2026-12-07T13:00:00.000Z');
    expect(result.exhausted).toBe(false);
  });

  it('after downtime publishes one late post (fire_once) or none (skip), then continues', () => {
    // Down from Monday morning until Wednesday 10:00 Karachi time: five slots were missed.
    const late = plan('2026-12-07T04:00:00Z', '2026-12-09T05:00:00Z');
    expect(iso(late.fire)).toEqual(['2026-12-09T04:00:00.000Z']);
    expect(late.misfireCount).toBe(4);
    expect(late.nextFireAt?.toISOString()).toBe('2026-12-09T13:00:00.000Z');

    const skipped = plan('2026-12-07T04:00:00Z', '2026-12-09T05:00:00Z', 'skip');
    expect(skipped.fire).toEqual([]);
    expect(skipped.misfireCount).toBe(5);
    expect(skipped.nextFireAt?.toISOString()).toBe('2026-12-09T13:00:00.000Z');
  });

  it('resumes at the next slot after now, never in the past', () => {
    const next = firstSlot(schedule, {
      now: new Date('2026-12-09T05:00:00Z'),
      anchor: MONDAY,
      firedCount: 4,
      policy: POLICY,
      resumeFrom: new Date('2026-12-07T04:00:00Z'),
    });
    expect(next?.toISOString()).toBe('2026-12-09T13:00:00.000Z');
  });
});
