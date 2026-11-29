// Schedule math (P6-02, P6-04): validation, human-readable descriptions and upcoming fire times for
// cron, fixed-interval and one-time schedules, always evaluated in the schedule's own timezone.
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

export type Schedule = CronSchedule | IntervalSchedule | OnceSchedule;

export interface ScheduleIssue {
  field: string;
  message: string;
}

export const DEFAULT_MIN_INTERVAL_SECONDS = 30;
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
    else if (isValidTimezone(schedule.timezone) && cronFiresTooOften(schedule, min, options.now)) {
      issues.push({
        field: 'cron',
        message: `The schedule must not fire more often than every ${min} seconds`,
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
  if (issues.length === 0 && nextFireTimes(schedule, { from: options.now, count: 1 }).length === 0) {
    issues.push({ field: 'cron', message: 'This schedule never fires within its start and end dates' });
  }
  return issues;
}

/** True when two of the next fire times are closer together than the minimum interval. */
function cronFiresTooOften(schedule: CronSchedule, minSeconds: number, now: Date): boolean {
  const unbounded: CronSchedule = { ...schedule, startAt: null, endAt: null, maxRuns: null };
  const times = nextFireTimes(unbounded, { from: now, count: 6 });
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

/** e.g. "At 09:00, Monday through Friday (Europe/Berlin)". Invalid input yields a plain fallback. */
export function describeSchedule(schedule: Schedule): string {
  const zone = schedule.timezone;
  if (schedule.kind === 'once') {
    const at = DateTime.fromJSDate(schedule.runAt, { zone });
    return `Once on ${at.isValid ? at.toFormat('yyyy-LL-dd HH:mm') : schedule.runAt.toISOString()} (${zone})`;
  }
  let base: string;
  if (schedule.kind === 'cron') {
    try {
      base = cronstrue.toString(schedule.cron.trim(), { use24HourTimeFormat: true, verbose: false });
    } catch {
      base = `Cron "${schedule.cron}"`;
    }
  } else base = describeInterval(schedule.intervalSeconds);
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

  if (checkCron(schedule.cron)) return [];
  const expression = CronExpressionParser.parse(schedule.cron.trim(), {
    tz: schedule.timezone,
    currentDate: new Date(after),
  });
  for (let i = 0; i < MAX_CRON_ITERATIONS && result.length < remaining; i += 1) {
    let next: Date;
    try {
      next = expression.next().toDate();
    } catch {
      break;
    }
    if (next.getTime() > endMs) break;
    if (next.getTime() > after) result.push(next);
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
