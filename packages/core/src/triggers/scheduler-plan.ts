// What the scheduler does with a due trigger (P7-03, P7-05, P7-06, P7-07): which slots get a run,
// which are recorded as misfires, and where the schedule goes next. Pure and clock-free, so the
// worker, the API (resume) and tests share one definition.
import { type Schedule, nextFireTimes } from './schedule';

export const MISFIRE_POLICIES = ['skip', 'fire_once', 'catch_up'] as const;
export type MisfirePolicy = (typeof MISFIRE_POLICIES)[number];

export const DEFAULT_MISFIRE_POLICY: MisfirePolicy = 'fire_once';
export const DEFAULT_CATCH_UP_LIMIT = 10;
export const MAX_CATCH_UP_LIMIT = 100;
/** A slot this late (or later) counts as missed, e.g. after downtime. */
export const DEFAULT_MISFIRE_GRACE_SECONDS = 60;
export const MAX_JITTER_SECONDS = 3_600;
/** Upper bound on slots examined per plan (an every-30-seconds schedule after weeks of downtime). */
const MAX_SLOTS_SCANNED = 10_000;

export interface SchedulePolicy {
  misfirePolicy: MisfirePolicy;
  catchUpLimit: number;
  jitterSeconds: number;
}

export const DEFAULT_SCHEDULE_POLICY: SchedulePolicy = {
  misfirePolicy: DEFAULT_MISFIRE_POLICY,
  catchUpLimit: DEFAULT_CATCH_UP_LIMIT,
  jitterSeconds: 0,
};

export interface SlotPlanInput {
  schedule: Schedule;
  policy: SchedulePolicy;
  /** The trigger's stored next slot. */
  nextFireAt: Date;
  /** Runs already created for this schedule (counted against `maxRuns`). */
  firedCount: number;
  /** Interval schedules without a start date are anchored here (the trigger's creation). */
  anchor: Date;
  now: Date;
  graceSeconds?: number;
}

export interface SlotPlan {
  /** Slots that get a run, oldest first. */
  fire: Date[];
  /** Missed slots that get no run (at least this many when the scan limit was reached). */
  misfireCount: number;
  lastMisfireAt: Date | null;
  /** The next slot after `now`; null when the schedule has nothing left to fire. */
  nextFireAt: Date | null;
  /** No further slots: one-time schedule done, end date passed or max runs reached. */
  exhausted: boolean;
}

const withoutRunLimit = (schedule: Schedule): Schedule =>
  schedule.kind === 'once' ? schedule : { ...schedule, maxRuns: null };

/** Slots from `first` up to and including `now` (at most MAX_SLOTS_SCANNED). */
function dueSlots(schedule: Schedule, first: Date, now: Date, anchor: Date): Date[] {
  const slots = [first];
  if (schedule.kind === 'once') return slots;
  while (slots.length < MAX_SLOTS_SCANNED) {
    const last = slots[slots.length - 1] as Date;
    const batch = nextFireTimes(schedule, { from: last, count: 500, anchor });
    const due = batch.filter((t) => t.getTime() <= now.getTime());
    slots.push(...due.slice(0, MAX_SLOTS_SCANNED - slots.length));
    if (due.length < batch.length || batch.length < 500) break;
  }
  return slots;
}

export function planSlots(input: SlotPlanInput): SlotPlan {
  const { now, policy } = input;
  const schedule = withoutRunLimit(input.schedule);
  const graceMs = (input.graceSeconds ?? DEFAULT_MISFIRE_GRACE_SECONDS) * 1000;
  const endMs = input.schedule.kind === 'once' ? Infinity : (input.schedule.endAt?.getTime() ?? Infinity);
  const maxRuns = input.schedule.kind === 'once' ? 1 : input.schedule.maxRuns;
  const remaining = maxRuns === null ? Infinity : Math.max(0, maxRuns - input.firedCount);

  const next = (): Date | null =>
    nextFireTimes(schedule, { from: now, count: 1, anchor: input.anchor })[0] ?? null;

  if (input.nextFireAt.getTime() > now.getTime()) {
    return { fire: [], misfireCount: 0, lastMisfireAt: null, nextFireAt: input.nextFireAt, exhausted: false };
  }
  const slots =
    input.nextFireAt.getTime() > endMs ? [] : dueSlots(schedule, input.nextFireAt, now, input.anchor);
  const onTime = slots.filter((s) => now.getTime() - s.getTime() <= graceMs);
  const missed = slots.filter((s) => now.getTime() - s.getTime() > graceMs);

  let rescued: Date[] = [];
  if (policy.misfirePolicy === 'fire_once' && onTime.length === 0) rescued = missed.slice(-1);
  if (policy.misfirePolicy === 'catch_up') rescued = missed.slice(-Math.max(1, policy.catchUpLimit));
  const misfired = missed.filter((s) => !rescued.includes(s));

  const fire = [...rescued, ...onTime].slice(0, remaining === Infinity ? undefined : remaining);
  const nextFireAt = input.firedCount + fire.length >= (maxRuns ?? Infinity) ? null : next();
  return {
    fire,
    misfireCount: misfired.length,
    lastMisfireAt: misfired.at(-1) ?? null,
    nextFireAt,
    exhausted: nextFireAt === null,
  };
}

/** The moment a slot becomes due: the slot plus a random delay of 0–`jitterSeconds` (P7-07). */
export function dueAtFor(slot: Date, jitterSeconds: number, random: () => number = Math.random): Date {
  if (jitterSeconds <= 0) return slot;
  return new Date(slot.getTime() + Math.floor(random() * (jitterSeconds * 1000 + 1)));
}

/**
 * Where a schedule continues when a trigger is created, edited or resumed (P7-08, P7-09): the
 * first slot after `now`. With `catch_up`, slots missed since `resumeFrom` (the last fire) are
 * replayed by the scheduler, capped by the catch-up limit; other policies never burst on resume.
 */
export function firstSlot(
  schedule: Schedule,
  options: { now: Date; anchor: Date; firedCount: number; policy?: SchedulePolicy; resumeFrom?: Date | null },
): Date | null {
  const from =
    options.policy?.misfirePolicy === 'catch_up' && options.resumeFrom ? options.resumeFrom : options.now;
  return (
    nextFireTimes(schedule, { from, count: 1, firedCount: options.firedCount, anchor: options.anchor })[0] ??
    null
  );
}
