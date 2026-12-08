// Schedule math (P6-02, P6-04): validation, human-readable descriptions and upcoming fire times for
// cron, fixed-interval, weekly (weekdays + times of day) and one-time schedules, always evaluated
// in the schedule's own timezone.
// The Phase 7 scheduler uses the same functions, so the preview shows exactly what will fire.
import { CronExpressionParser } from 'cron-parser';
import cronstrue from 'cronstrue';
import { DateTime, IANAZone } from 'luxon';

export interface CronSchedule {
  kind: 'cron';
  cron: string;
  timezone: string;
  startAt: Date | null;
  endAt: Date | null;
  maxRuns: number | null;
}

export interface IntervalSchedule {
  kind: 'interval';
  intervalSeconds: number;
  timezone: string;
  startAt: Date | null;
  endAt: Date | null;
  maxRuns: number | null;
}

export interface OnceSchedule {
  kind: 'once';
  runAt: Date;
  timezone: string;
}

/** One line of a weekly schedule: a time of day on some weekdays. */
export interface WeeklySlot {
  /** ISO weekdays: 1 = Monday … 7 = Sunday. */
  weekdays: number[];
  /** Wall-clock time "HH:mm" in the schedule's timezone. */
  time: string;
  /** A paused slot stays in the schedule but does not fire. */
  enabled: boolean;
}

export interface WeeklySchedule {
  kind: 'weekly';
  slots: WeeklySlot[];
  timezone: string;
  startAt: Date | null;
  endAt: Date | null;
  maxRuns: number | null;
}

export type Schedule = CronSchedule | IntervalSchedule | OnceSchedule | WeeklySchedule;

export interface ScheduleIssue {
  field: string;
  message: string;
}

export const DEFAULT_MIN_INTERVAL_SECONDS = 30;
export const MAX_WEEKLY_SLOTS = 50;
const WEEKLY_TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const WEEKDAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
/** Safety cap when walking a schedule that rarely matches (e.g. Feb 29 + a weekday). */
const MAX_CRON_ITERATIONS = 10_000;

export const isValidTimezone = (zone: string) => IANAZone.isValidZone(zone);

/**
 * Standard 5-field cron (minute hour day-of-month month day-of-week), an optional leading seconds
 * field (6 fields), plus the usual @aliases.
 */
const CRON_ALIASES = new Set(['@yearly', '@annually', '@monthly', '@weekly', '@daily', '@hourly']);

export function checkCron(expression: string): string | null {
  const trimmed = expression.trim();
  if (!trimmed) return 'Enter a cron expression';
  const fields = trimmed.split(/\s+/).length;
  if (!CRON_ALIASES.has(trimmed) && fields !== 5 && fields !== 6) {
    return 'Use five fields: minute hour day-of-month month day-of-week (e.g. "0 9 * * 1-5"), optionally with seconds first';
  }
  try {
    CronExpressionParser.parse(trimmed, { tz: 'UTC' });
    return null;
  } catch (error) {
    return `Invalid cron expression: ${error instanceof Error ? error.message : String(error)}`;
  }
}

export function validateSchedule(
  schedule: Schedule,
  options: { now: Date; minIntervalSeconds?: number },
): ScheduleIssue[] {
  const issues: ScheduleIssue[] = [];
  if (!isValidTimezone(schedule.timezone))
    issues.push({ field: 'timezone', message: 'Choose a valid IANA timezone' });
  if (schedule.kind === 'once') {
    if (schedule.runAt.getTime() <= options.now.getTime()) {
      issues.push({ field: 'runAt', message: 'The date and time must be in the future' });
    }
    return issues;
  }
  const min = options.minIntervalSeconds ?? DEFAULT_MIN_INTERVAL_SECONDS;
  if (schedule.kind === 'cron') {
    const problem = checkCron(schedule.cron);
    if (problem) issues.push({ field: 'cron', message: problem });
    else if (isValidTimezone(schedule.timezone) && firesTooOften(schedule, min, options.now, 6)) {
      issues.push({
        field: 'cron',
        message: `The schedule must not fire more often than every ${min} seconds`,
      });
    }
  } else if (schedule.kind === 'weekly') {
    const before = issues.length;
    issues.push(...weeklySlotIssues(schedule.slots));
    if (
      issues.length === before &&
      isValidTimezone(schedule.timezone) &&
      firesTooOften(schedule, min, options.now, weeklySlotTimes(schedule.slots).length + 1)
    ) {
      issues.push({
        field: 'slots',
        message: `Two times must be at least ${min} seconds apart`,
      });
    }
  } else {
    if (!Number.isInteger(schedule.intervalSeconds) || schedule.intervalSeconds < min) {
      issues.push({ field: 'intervalSeconds', message: `The interval must be at least ${min} seconds` });
    }
  }
  if (schedule.startAt && schedule.endAt && schedule.endAt.getTime() <= schedule.startAt.getTime()) {
    issues.push({ field: 'endAt', message: 'The end must be after the start' });
  }
  if (schedule.endAt && schedule.endAt.getTime() <= options.now.getTime()) {
    issues.push({ field: 'endAt', message: 'The end date is in the past' });
  }
  if (schedule.maxRuns !== null && (!Number.isInteger(schedule.maxRuns) || schedule.maxRuns < 1)) {
    issues.push({ field: 'maxRuns', message: 'Max runs must be a whole number of at least 1' });
  }
  // A weekly schedule whose slots are all paused is allowed: it simply has no next run.
  const allPaused = schedule.kind === 'weekly' && schedule.slots.every((slot) => !slot.enabled);
  if (
    issues.length === 0 &&
    !allPaused &&
    nextFireTimes(schedule, { from: options.now, count: 1 }).length === 0
  ) {
    issues.push({
      field: schedule.kind === 'weekly' ? 'slots' : 'cron',
      message: 'This schedule never fires within its start and end dates',
    });
  }
  return issues;
}

function weeklySlotIssues(slots: WeeklySlot[]): ScheduleIssue[] {
  if (slots.length === 0) return [{ field: 'slots', message: 'Add at least one day and time' }];
  if (slots.length > MAX_WEEKLY_SLOTS)
    return [{ field: 'slots', message: `Use at most ${MAX_WEEKLY_SLOTS} time slots` }];
  const issues: ScheduleIssue[] = [];
  slots.forEach((slot, index) => {
    if (!WEEKLY_TIME.test(slot.time))
      issues.push({ field: `slots.${index}.time`, message: 'Enter the time as HH:mm (24-hour)' });
    const days = slot.weekdays;
    if (days.length === 0)
      issues.push({ field: `slots.${index}.weekdays`, message: 'Choose at least one day' });
    else if (days.some((d) => !Number.isInteger(d) || d < 1 || d > 7) || new Set(days).size !== days.length)
      issues.push({ field: `slots.${index}.weekdays`, message: 'Use each day (1–7) at most once' });
  });
  return issues;
}

/** The distinct weekday + time pairs of the active slots ("3 09:00"). */
function weeklySlotTimes(slots: WeeklySlot[]): string[] {
  const pairs = new Set<string>();
  for (const slot of slots) {
    if (slot.enabled) for (const day of slot.weekdays) pairs.add(`${day} ${slot.time}`);
  }
  return [...pairs];
}

/** True when two of the next `sample` fire times are closer together than the minimum interval. */
function firesTooOften(
  schedule: CronSchedule | WeeklySchedule,
  minSeconds: number,
  now: Date,
  sample: number,
): boolean {
  const unbounded = { ...schedule, startAt: null, endAt: null, maxRuns: null };
  const times = nextFireTimes(unbounded, { from: now, count: sample });
  return times.some((t, i) => i > 0 && t.getTime() - (times[i - 1] as Date).getTime() < minSeconds * 1000);
}

function plural(n: number, unit: string) {
  return `${n} ${unit}${n === 1 ? '' : 's'}`;
}

function describeInterval(seconds: number): string {
  if (seconds % 86_400 === 0) return `Every ${seconds === 86_400 ? 'day' : plural(seconds / 86_400, 'day')}`;
  if (seconds % 3_600 === 0) return `Every ${seconds === 3_600 ? 'hour' : plural(seconds / 3_600, 'hour')}`;
  if (seconds % 60 === 0) return `Every ${seconds === 60 ? 'minute' : plural(seconds / 60, 'minute')}`;
  return `Every ${plural(seconds, 'second')}`;
}

function describeWeekdays(weekdays: number[]): string {
  const days = [...new Set(weekdays)].filter((d) => d >= 1 && d <= 7).sort((a, b) => a - b);
  const key = days.join('');
  if (key === '1234567') return 'Every day';
  if (key === '12345') return 'Weekdays';
  if (key === '67') return 'Weekends';
  return days.map((d) => WEEKDAY_NAMES[d - 1]).join(', ');
}

/** e.g. "Weekdays at 09:00; Sat at 18:30". Paused slots are left out. */
function describeWeekly(slots: WeeklySlot[]): string {
  const active = slots.filter((slot) => slot.enabled && slot.weekdays.length > 0);
  if (active.length === 0) return 'No active times';
  // Slots with the same days are shown together: "Weekdays at 09:00 and 17:00".
  const byDays = new Map<string, string[]>();
  for (const slot of active) {
    const days = describeWeekdays(slot.weekdays);
    byDays.set(days, [...(byDays.get(days) ?? []), slot.time]);
  }
  return [...byDays]
    .map(([days, times]) => {
      const sorted = [...new Set(times)].sort();
      const last = sorted.pop() as string;
      return `${days} at ${sorted.length ? `${sorted.join(', ')} and ${last}` : last}`;
    })
    .join('; ');
}

/** e.g. "At 09:00, Monday through Friday (Europe/Berlin)". Invalid input yields a plain fallback. */
export function describeSchedule(schedule: Schedule): string {
  const zone = schedule.timezone;
  if (schedule.kind === 'once') {
    const at = DateTime.fromJSDate(schedule.runAt, { zone });
    const when = at.isValid
      ? at.setLocale('en').toFormat("ccc d LLL yyyy 'at' HH:mm")
      : schedule.runAt.toISOString();
    return `Once on ${when} (${zone})`;
  }
  let base: string;
  if (schedule.kind === 'cron') {
    try {
      base = cronstrue.toString(schedule.cron.trim(), { use24HourTimeFormat: true, verbose: false });
    } catch {
      base = `Cron "${schedule.cron}"`;
    }
  } else if (schedule.kind === 'weekly') base = describeWeekly(schedule.slots);
  else base = describeInterval(schedule.intervalSeconds);
  const extras = [
    schedule.maxRuns ? `at most ${plural(schedule.maxRuns, 'run')}` : '',
    schedule.endAt
      ? `until ${DateTime.fromJSDate(schedule.endAt, { zone }).toFormat('yyyy-LL-dd HH:mm')}`
      : '',
  ].filter(Boolean);
  return `${base} (${zone})${extras.length ? `, ${extras.join(', ')}` : ''}`;
}

export interface FireTimeOptions {
  /** Times at or before this instant are not returned. */
  from: Date;
  count: number;
  /** Runs already fired, counted against `maxRuns`. */
  firedCount?: number;
  /** Interval schedules without a start date are anchored here (usually the trigger's creation). */
  anchor?: Date;
}

/** The next `count` fire times after `from`, honouring start/end dates and max runs. */
export function nextFireTimes(schedule: Schedule, options: FireTimeOptions): Date[] {
  const fired = options.firedCount ?? 0;
  if (schedule.kind === 'once') {
    return fired === 0 && schedule.runAt.getTime() > options.from.getTime() && options.count > 0
      ? [schedule.runAt]
      : [];
  }
  const remaining =
    schedule.maxRuns === null ? options.count : Math.min(options.count, schedule.maxRuns - fired);
  if (remaining <= 0) return [];
  const startMs = schedule.startAt?.getTime() ?? Number.NEGATIVE_INFINITY;
  const endMs = schedule.endAt?.getTime() ?? Number.POSITIVE_INFINITY;
  const after = Math.max(options.from.getTime(), startMs - 1);
  const result: Date[] = [];

  if (schedule.kind === 'interval') {
    const stepMs = schedule.intervalSeconds * 1000;
    const anchorMs = schedule.startAt?.getTime() ?? options.anchor?.getTime() ?? options.from.getTime();
    // First slot strictly after `after` on the anchor's grid.
    let k = Math.max(0, Math.floor((after - anchorMs) / stepMs) + 1);
    if (anchorMs > after) k = 0;
    while (result.length < remaining) {
      const at = anchorMs + k * stepMs;
      if (at > endMs) break;
      if (at > after) result.push(new Date(at));
      k += 1;
    }
    return result;
  }

  if (schedule.kind === 'weekly') {
    // Each active slot is a cron line in the schedule's timezone (so DST is handled the same way);
    // the slots' times are merged, and a moment shared by two slots fires once.
    const merged = new Set<number>();
    for (const slot of schedule.slots) {
      const time = WEEKLY_TIME.exec(slot.time);
      const days = [...new Set(slot.weekdays)].filter((d) => Number.isInteger(d) && d >= 1 && d <= 7);
      if (!slot.enabled || !time || days.length === 0) continue;
      const cron = `${Number(time[2])} ${Number(time[1])} * * ${days.map((d) => d % 7).join(',')}`;
      for (const at of cronTimes(cron, schedule.timezone, after, endMs, remaining)) merged.add(at);
    }
    return [...merged]
      .sort((a, b) => a - b)
      .slice(0, remaining)
      .map((at) => new Date(at));
  }

  if (checkCron(schedule.cron)) return [];
  return cronTimes(schedule.cron.trim(), schedule.timezone, after, endMs, remaining).map(
    (at) => new Date(at),
  );
}

/** Up to `count` times (epoch ms) of a cron expression in `zone`, after `after` and not past `endMs`. */
function cronTimes(cron: string, zone: string, after: number, endMs: number, count: number): number[] {
  const result: number[] = [];
  const expression = CronExpressionParser.parse(cron, { tz: zone, currentDate: new Date(after) });
  for (let i = 0; i < MAX_CRON_ITERATIONS && result.length < count; i += 1) {
    let next: number;
    try {
      next = expression.next().toDate().getTime();
    } catch {
      break;
    }
    if (next > endMs) break;
    if (next > after) result.push(next);
  }
  return result;
}

/** A `datetime-local` value ("2026-12-24T18:00") read as wall-clock time in `zone`; null when invalid. */
export function wallTimeToUtc(local: string, zone: string): string | null {
  if (!local || !isValidTimezone(zone)) return null;
  const at = DateTime.fromISO(local, { zone });
  return at.isValid ? at.toUTC().toISO({ suppressMilliseconds: true }) : null;
}

/** The inverse of `wallTimeToUtc`: an instant shown as a `datetime-local` value in `zone`. */
export function utcToWallTime(iso: string, zone: string): string {
  const at = DateTime.fromISO(iso, { zone: isValidTimezone(zone) ? zone : 'UTC' });
  return at.isValid ? at.toFormat("yyyy-LL-dd'T'HH:mm") : '';
}
