// Plain helpers behind the shared time controls: times of day, calendar dates, timezones and
// durations. Times of day are "HH:mm" (24-hour); dates are "yyyy-MM-dd"; a date and time together
// is "yyyy-MM-ddTHH:mm", always read in the schedule's own timezone.

/** Times offered in the time list: every 15 minutes of the day. */
export const TIME_STEPS: readonly string[] = Array.from({ length: 96 }, (_, i) => {
  const minutes = i * 15;
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
});

function pad(n: number) {
  return String(n).padStart(2, '0');
}

/**
 * Read a typed time of day: "9", "930", "09:30", "9.30", "9:30 pm", "2pm", "12 am", "21:30".
 * Returns "HH:mm", or null when the text is not a time.
 */
export function parseTimeOfDay(text: string): string | null {
  const match = /^\s*(\d{1,2})(?:[:.h]?(\d{2}))?\s*([ap])?\.?\s*m?\.?\s*$/i.exec(text);
  if (!match) return null;
  let hours = Number(match[1]);
  const minutes = match[2] === undefined ? 0 : Number(match[2]);
  const half = match[3]?.toLowerCase();
  if (minutes > 59) return null;
  if (half) {
    if (hours < 1 || hours > 12) return null;
    if (half === 'a' && hours === 12) hours = 0;
    if (half === 'p' && hours !== 12) hours += 12;
  } else if (hours > 23) {
    return null;
  }
  return `${pad(hours)}:${pad(minutes)}`;
}

/** "14:50" → "2:50 PM", shown next to 24-hour times as a reading aid. */
export function twelveHour(time: string): string {
  const [h = 0, m = 0] = time.split(':').map(Number);
  const suffix = h < 12 ? 'AM' : 'PM';
  return `${h % 12 === 0 ? 12 : h % 12}:${pad(m)} ${suffix}`;
}

// ---- Weekdays (ISO: 1 = Monday … 7 = Sunday) ----

export const WEEKDAYS = [
  { value: 1, short: 'Mon', long: 'Monday' },
  { value: 2, short: 'Tue', long: 'Tuesday' },
  { value: 3, short: 'Wed', long: 'Wednesday' },
  { value: 4, short: 'Thu', long: 'Thursday' },
  { value: 5, short: 'Fri', long: 'Friday' },
  { value: 6, short: 'Sat', long: 'Saturday' },
  { value: 7, short: 'Sun', long: 'Sunday' },
] as const;

export const EVERY_DAY: readonly number[] = [1, 2, 3, 4, 5, 6, 7];
export const WORK_DAYS: readonly number[] = [1, 2, 3, 4, 5];

// ---- Calendar dates ----

/** Today's date in `zone`, as "yyyy-MM-dd". */
export function todayIn(zone: string, now: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
  } catch {
    return toDateKey(now);
  }
}

/** A local Date (time ignored) as "yyyy-MM-dd". */
export function toDateKey(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** "yyyy-MM-dd" as a local Date at midnight, or null. */
export function fromDateKey(key: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return toDateKey(date) === key ? date : null;
}

export function addDaysToKey(key: string, days: number): string {
  const date = fromDateKey(key) ?? new Date();
  date.setDate(date.getDate() + days);
  return toDateKey(date);
}

/** "2026-12-04" → "Fri, 4 Dec 2026" in the reader's language. */
export function formatDateKey(key: string): string {
  const date = fromDateKey(key);
  return date
    ? new Intl.DateTimeFormat(undefined, {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      }).format(date)
    : '';
}

/** The weeks shown for a month, Monday first: 6 rows of 7 dates (some from the months around it). */
export function monthGrid(year: number, month: number): Date[][] {
  const first = new Date(year, month, 1);
  const offset = (first.getDay() + 6) % 7; // days since Monday
  const start = new Date(year, month, 1 - offset);
  return Array.from({ length: 6 }, (_, week) =>
    Array.from(
      { length: 7 },
      (_, day) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + week * 7 + day),
    ),
  );
}

// ---- Timezones ----

export interface TimezoneOption {
  /** IANA name, e.g. "Asia/Karachi". */
  value: string;
  /** "Karachi" */
  city: string;
  /** "GMT+5", "GMT-3:30", "GMT" */
  offset: string;
  /** Minutes east of UTC, for sorting. */
  offsetMinutes: number;
}

function offsetOf(zone: string, at: Date): { label: string; minutes: number } {
  try {
    const part = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' })
      .formatToParts(at)
      .find((p) => p.type === 'timeZoneName')?.value;
    const match = /GMT([+-])(\d{1,2})(?::(\d{2}))?/.exec(part ?? '');
    if (!match) return { label: 'GMT', minutes: 0 };
    const minutes = (Number(match[2]) * 60 + Number(match[3] ?? 0)) * (match[1] === '-' ? -1 : 1);
    return { label: minutes === 0 ? 'GMT' : (part ?? 'GMT'), minutes };
  } catch {
    return { label: 'GMT', minutes: 0 };
  }
}

/** "America/Argentina/Buenos_Aires" → "Buenos Aires". */
export const cityOf = (zone: string) => (zone.split('/').at(-1) ?? zone).replaceAll('_', ' ');

export function timezoneOption(zone: string, at: Date = new Date()): TimezoneOption {
  const { label, minutes } = offsetOf(zone, at);
  return { value: zone, city: cityOf(zone), offset: label, offsetMinutes: minutes };
}

/** "Karachi (GMT+5)" */
export const timezoneLabel = (zone: string, at?: Date) => {
  const option = timezoneOption(zone, at);
  return `${option.city} (${option.offset})`;
};

/** Every zone, sorted by offset and then city. */
export function timezoneOptions(zones: readonly string[], at: Date = new Date()): TimezoneOption[] {
  return zones
    .map((zone) => timezoneOption(zone, at))
    .sort((a, b) => a.offsetMinutes - b.offsetMinutes || a.city.localeCompare(b.city));
}

/** Search text for a zone: its city, IANA name and offset. */
export const timezoneSearchText = (option: TimezoneOption) =>
  `${option.city} ${option.value} ${option.offset}`;

/** Every typed word appears in `text`: "karachi", "asia/kar", "gmt+5", "new york". */
export function matchesQuery(text: string, query: string): boolean {
  const normalize = (s: string) => s.toLowerCase().replaceAll('_', ' ');
  const haystack = normalize(text);
  return normalize(query)
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => haystack.includes(word));
}

// ---- Durations ----

export const DURATION_UNITS = { seconds: 1, minutes: 60, hours: 3_600, days: 86_400 } as const;
export type DurationUnit = keyof typeof DURATION_UNITS;

/** The largest of `units` that expresses `seconds` as a whole number. */
export function bestUnit(seconds: number, units: readonly DurationUnit[]): DurationUnit {
  const sorted = [...units].sort((a, b) => DURATION_UNITS[b] - DURATION_UNITS[a]);
  return sorted.find((unit) => seconds % DURATION_UNITS[unit] === 0) ?? sorted.at(-1) ?? 'seconds';
}

/** 30 → "30 seconds", 300 → "5 minutes", 5400 → "1 hour 30 minutes", 86400 → "1 day". */
export function formatDuration(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) return '0 seconds';
  const parts: string[] = [];
  let rest = Math.round(totalSeconds);
  for (const [unit, size] of [
    ['day', 86_400],
    ['hour', 3_600],
    ['minute', 60],
    ['second', 1],
  ] as const) {
    const count = Math.floor(rest / size);
    rest -= count * size;
    if (count > 0) parts.push(`${count} ${unit}${count === 1 ? '' : 's'}`);
    if (parts.length === 2) break;
  }
  return parts.join(' ');
}
