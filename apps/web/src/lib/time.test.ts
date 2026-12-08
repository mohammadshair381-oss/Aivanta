import { describe, expect, it } from 'vitest';
import {
  TIME_STEPS,
  addDaysToKey,
  bestUnit,
  formatDuration,
  fromDateKey,
  matchesQuery,
  monthGrid,
  parseTimeOfDay,
  timezoneLabel,
  timezoneOption,
  timezoneOptions,
  timezoneSearchText,
  todayIn,
  twelveHour,
} from './time';

describe('times of day', () => {
  it('lists every quarter hour', () => {
    expect(TIME_STEPS).toHaveLength(96);
    expect(TIME_STEPS[0]).toBe('00:00');
    expect(TIME_STEPS[37]).toBe('09:15');
    expect(TIME_STEPS.at(-1)).toBe('23:45');
  });

  it.each([
    ['9', '09:00'],
    ['930', '09:30'],
    ['09:30', '09:30'],
    ['9.30', '09:30'],
    ['2130', '21:30'],
    ['21:30', '21:30'],
    ['2pm', '14:00'],
    ['2:50 PM', '14:50'],
    ['12 am', '00:00'],
    ['12:15 pm', '12:15'],
    ['7 a.m.', '07:00'],
  ])('reads "%s" as %s', (text, expected) => {
    expect(parseTimeOfDay(text)).toBe(expected);
  });

  it.each(['', 'noon', '24:00', '9:75', '13pm', '0am', '9:5'])('rejects "%s"', (text) => {
    expect(parseTimeOfDay(text)).toBeNull();
  });

  it('shows a 12-hour reading aid', () => {
    expect(twelveHour('00:00')).toBe('12:00 AM');
    expect(twelveHour('09:05')).toBe('9:05 AM');
    expect(twelveHour('12:30')).toBe('12:30 PM');
    expect(twelveHour('14:50')).toBe('2:50 PM');
  });
});

describe('calendar dates', () => {
  it('finds today in a timezone', () => {
    const at = new Date('2026-12-03T22:30:00Z');
    expect(todayIn('UTC', at)).toBe('2026-12-03');
    expect(todayIn('Asia/Karachi', at)).toBe('2026-12-04');
    expect(todayIn('America/New_York', at)).toBe('2026-12-03');
  });

  it('checks and moves date keys', () => {
    expect(fromDateKey('2026-02-30')).toBeNull();
    expect(fromDateKey('2026-12-04')?.getDate()).toBe(4);
    expect(addDaysToKey('2026-12-31', 1)).toBe('2027-01-01');
  });

  it('lays out a month from Monday', () => {
    const weeks = monthGrid(2026, 11); // December 2026 starts on a Tuesday
    expect(weeks).toHaveLength(6);
    expect(weeks[0]?.[0]?.getDate()).toBe(30); // Mon 30 Nov
    expect(weeks[0]?.[1]?.getDate()).toBe(1);
    expect(weeks.flat().every((d, i, all) => i === 0 || d.getTime() > all[i - 1]!.getTime())).toBe(true);
  });
});

describe('timezones', () => {
  const at = new Date('2026-12-03T12:00:00Z');

  it('labels a zone by city and offset', () => {
    expect(timezoneLabel('Asia/Karachi', at)).toBe('Karachi (GMT+5)');
    expect(timezoneLabel('Asia/Kolkata', at)).toBe('Kolkata (GMT+5:30)');
    expect(timezoneLabel('UTC', at)).toBe('UTC (GMT)');
    expect(timezoneOption('America/Argentina/Buenos_Aires', at).city).toBe('Buenos Aires');
  });

  it('sorts by offset and finds zones by city, region or offset', () => {
    const options = timezoneOptions(['Asia/Karachi', 'America/New_York', 'UTC', 'Asia/Kolkata'], at);
    expect(options.map((o) => o.value)).toEqual(['America/New_York', 'UTC', 'Asia/Karachi', 'Asia/Kolkata']);
    const karachi = timezoneSearchText(options.find((o) => o.value === 'Asia/Karachi')!);
    expect(matchesQuery(karachi, 'karachi')).toBe(true);
    expect(matchesQuery(karachi, 'asia/kar')).toBe(true);
    expect(matchesQuery(karachi, 'GMT+5')).toBe(true);
    expect(matchesQuery(karachi, 'york')).toBe(false);
    expect(matchesQuery(timezoneSearchText(options[0]!), 'new york')).toBe(true);
    expect(matchesQuery(karachi, '  ')).toBe(true);
  });
});

describe('durations', () => {
  it('picks the unit that keeps a whole number', () => {
    expect(bestUnit(300, ['seconds', 'minutes', 'hours'])).toBe('minutes');
    expect(bestUnit(90, ['seconds', 'minutes'])).toBe('seconds');
    expect(bestUnit(7_200, ['seconds', 'minutes', 'hours'])).toBe('hours');
    expect(bestUnit(0, ['minutes', 'hours'])).toBe('hours');
  });

  it('writes durations in words', () => {
    expect(formatDuration(30)).toBe('30 seconds');
    expect(formatDuration(300)).toBe('5 minutes');
    expect(formatDuration(5_400)).toBe('1 hour 30 minutes');
    expect(formatDuration(86_400)).toBe('1 day');
    expect(formatDuration(61)).toBe('1 minute 1 second');
  });
});
