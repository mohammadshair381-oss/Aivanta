import { describe, expect, it } from 'vitest';
import type { VariableDefinition } from '../template/variables';
import { DEFAULT_MAX_CHAIN_DEPTH, findChainCycle } from './chain';
import { resolveInputMapping, validateInputMapping } from './input-mapping';
import {
  checkCron,
  describeSchedule,
  nextFireTimes,
  utcToWallTime,
  validateSchedule,
  wallTimeToUtc,
} from './schedule';
import { signWebhookBody, verifyWebhookSignature } from './signature';

const NOW = new Date('2026-11-30T12:00:00Z'); // a Monday
const iso = (dates: Date[]) => dates.map((d) => d.toISOString());

describe('cron schedules (P6-04)', () => {
  const weekdays9 = {
    kind: 'cron' as const,
    cron: '0 9 * * 1-5',
    timezone: 'Europe/Berlin',
    startAt: null,
    endAt: null,
    maxRuns: null,
  };

  it('validates expressions', () => {
    expect(checkCron('0 9 * * 1-5')).toBeNull();
    expect(checkCron('@daily')).toBeNull();
    expect(checkCron('')).toMatch(/Enter a cron/);
    expect(checkCron('0 9 * *')).toMatch(/five fields/);
    // Phase 7 (P7-06) adds an optional leading seconds field.
    expect(checkCron('0 0 9 * * 1')).toBeNull();
    expect(checkCron('0 0 9 * * 1 2027')).toMatch(/five fields/);
    expect(checkCron('61 9 * * *')).toMatch(/Invalid cron/);
  });

  it('previews the next 10 fire times in the schedule timezone', () => {
    const times = nextFireTimes(weekdays9, { from: NOW, count: 10 });
    expect(times).toHaveLength(10);
    // 09:00 in Berlin is 08:00 UTC in winter; weekends are skipped.
    expect(iso(times.slice(0, 6))).toEqual([
      '2026-12-01T08:00:00.000Z',
      '2026-12-02T08:00:00.000Z',
      '2026-12-03T08:00:00.000Z',
      '2026-12-04T08:00:00.000Z',
      '2026-12-07T08:00:00.000Z',
      '2026-12-08T08:00:00.000Z',
    ]);
  });

  it('follows daylight saving time changes', () => {
    const daily = { ...weekdays9, cron: '0 9 * * *', timezone: 'America/New_York' };
    const times = nextFireTimes(daily, { from: new Date('2027-03-12T00:00:00Z'), count: 4 });
    // EST (UTC-5) until Sunday 14 March 2027, then EDT (UTC-4).
    expect(iso(times)).toEqual([
      '2027-03-12T14:00:00.000Z',
      '2027-03-13T14:00:00.000Z',
      '2027-03-14T13:00:00.000Z',
      '2027-03-15T13:00:00.000Z',
    ]);
  });

  it('describes schedules for people', () => {
    expect(describeSchedule(weekdays9)).toBe('At 09:00, Monday through Friday (Europe/Berlin)');
    expect(describeSchedule({ ...weekdays9, maxRuns: 3 })).toBe(
      'At 09:00, Monday through Friday (Europe/Berlin), at most 3 runs',
    );
    expect(
      describeSchedule({
        kind: 'interval',
        intervalSeconds: 900,
        timezone: 'UTC',
        startAt: null,
        endAt: null,
        maxRuns: null,
      }),
    ).toBe('Every 15 minutes (UTC)');
    expect(
      describeSchedule({ kind: 'once', runAt: new Date('2026-12-24T17:00:00Z'), timezone: 'Europe/Berlin' }),
    ).toBe('Once on Thu 24 Dec 2026 at 18:00 (Europe/Berlin)');
  });

  it('honours start, end and max runs', () => {
    const bounded = {
      ...weekdays9,
      startAt: new Date('2026-12-03T00:00:00Z'),
      endAt: new Date('2026-12-05T00:00:00Z'),
    };
    expect(iso(nextFireTimes(bounded, { from: NOW, count: 10 }))).toEqual([
      '2026-12-03T08:00:00.000Z',
      '2026-12-04T08:00:00.000Z',
    ]);
    expect(nextFireTimes({ ...weekdays9, maxRuns: 5 }, { from: NOW, count: 10, firedCount: 3 })).toHaveLength(
      2,
    );
    expect(nextFireTimes({ ...weekdays9, maxRuns: 5 }, { from: NOW, count: 10, firedCount: 5 })).toEqual([]);
  });
});

describe('interval and one-time schedules (P6-02, P6-04)', () => {
  const every15 = {
    kind: 'interval' as const,
    intervalSeconds: 900,
    timezone: 'UTC',
    startAt: null,
    endAt: null,
    maxRuns: null,
  };

  it('fires on the anchor grid and rejects intervals below the minimum', () => {
    const anchor = new Date('2026-11-30T11:50:00Z');
    expect(iso(nextFireTimes(every15, { from: NOW, count: 3, anchor }))).toEqual([
      '2026-11-30T12:05:00.000Z',
      '2026-11-30T12:20:00.000Z',
      '2026-11-30T12:35:00.000Z',
    ]);
    expect(validateSchedule({ ...every15, intervalSeconds: 10 }, { now: NOW })).toEqual([
      { field: 'intervalSeconds', message: 'The interval must be at least 30 seconds' },
    ]);
    expect(
      validateSchedule({ ...every15, intervalSeconds: 45 }, { now: NOW, minIntervalSeconds: 60 })[0]?.message,
    ).toMatch(/at least 60/);
  });

  it('rejects past one-time dates and bad timezones', () => {
    expect(
      validateSchedule(
        { kind: 'once', runAt: new Date('2026-11-01T00:00:00Z'), timezone: 'UTC' },
        { now: NOW },
      ),
    ).toEqual([{ field: 'runAt', message: 'The date and time must be in the future' }]);
    expect(validateSchedule({ ...every15, timezone: 'Mars/Olympus' }, { now: NOW })[0]?.field).toBe(
      'timezone',
    );
    expect(
      validateSchedule(
        { kind: 'once', runAt: new Date('2026-12-01T00:00:00Z'), timezone: 'UTC' },
        { now: NOW },
      ),
    ).toEqual([]);
  });

  it('rejects schedules that can never fire', () => {
    const feb30 = {
      kind: 'cron' as const,
      cron: '0 0 30 2 *',
      timezone: 'UTC',
      startAt: null,
      endAt: null,
      maxRuns: null,
    };
    expect(validateSchedule(feb30, { now: NOW })[0]?.message).toMatch(/never fires|Invalid cron/);
    const ended = { ...every15, endAt: new Date('2026-11-01T00:00:00Z') };
    expect(validateSchedule(ended, { now: NOW }).map((i) => i.field)).toContain('endAt');
  });
});

describe('wall-clock conversion for date pickers', () => {
  it('reads a local date-time in the schedule timezone, across DST', () => {
    expect(wallTimeToUtc('2027-01-10T09:00', 'America/New_York')).toBe('2027-01-10T14:00:00Z');
    expect(wallTimeToUtc('2027-07-10T09:00', 'America/New_York')).toBe('2027-07-10T13:00:00Z');
    expect(utcToWallTime('2027-07-10T13:00:00Z', 'America/New_York')).toBe('2027-07-10T09:00');
  });

  it('rejects empty, malformed and unknown-zone input', () => {
    expect(wallTimeToUtc('', 'UTC')).toBeNull();
    expect(wallTimeToUtc('not a date', 'UTC')).toBeNull();
    expect(wallTimeToUtc('2027-01-10T09:00', 'Mars/Olympus')).toBeNull();
    expect(utcToWallTime('garbage', 'UTC')).toBe('');
    expect(utcToWallTime('2027-01-10T09:00:00Z', 'Mars/Olympus')).toBe('2027-01-10T09:00');
  });
});

describe('input mapping (P6-05)', () => {
  const vars: VariableDefinition[] = [
    { name: 'topic', type: 'string', required: true, defaultValue: null, description: '', options: [] },
    { name: 'count', type: 'number', required: false, defaultValue: '3', description: '', options: [] },
    { name: 'data', type: 'json', required: false, defaultValue: null, description: '', options: [] },
  ];

  it('validates against the target variables and the trigger type', () => {
    expect(
      validateInputMapping(
        {
          topic: { source: 'template', template: '{{ payload.subject }}' },
          count: { source: 'static', value: 5 },
        },
        vars,
        'webhook',
      ),
    ).toEqual([]);
    const issues = validateInputMapping(
      {
        topic: { source: 'template', template: '{{ upstream.output }}' },
        count: { source: 'static', value: 'many' },
        ghost: { source: 'static', value: 1 },
        data: { source: 'template', template: '{{ payload | shout }}' },
      },
      vars,
      'schedule',
    );
    expect(issues.map((i) => i.message)).toEqual([
      'topic: {{ upstream.output }} is not available for schedule triggers (use trigger.*)',
      'count must be a number',
      '"ghost" is not a variable of the target',
      'data: Unknown filter "shout" (available: upper, lower, trim, json, default)',
    ]);
  });

  it('requires required variables except for manual triggers', () => {
    expect(validateInputMapping({}, vars, 'webhook')).toEqual([
      { variable: 'topic', message: 'topic is required: map it to a value' },
    ]);
    expect(validateInputMapping({}, vars, 'manual')).toEqual([]);
  });

  it('resolves templates, passes raw values through and applies overrides', () => {
    const context = {
      // Parsed like a real request body: "__proto__" becomes an ordinary own key, not the prototype.
      payload: JSON.parse(
        '{"subject":"Release","items":[{"id":7}],"__proto__":{"polluted":true}}',
      ) as unknown,
      trigger: { id: 't1', name: 'Inbox', type: 'webhook' as const, firedAt: '2026-11-30T12:00:00.000Z' },
    };
    const { values, errors } = resolveInputMapping(
      {
        topic: { source: 'template', template: 'News: {{ payload.subject | upper }} via {{ trigger.name }}' },
        data: { source: 'template', template: '{{ payload.items }}' },
        count: { source: 'static', value: 4 },
      },
      context,
      { count: 9 },
    );
    expect(errors).toEqual([]);
    expect(values).toEqual({ topic: 'News: RELEASE via Inbox', data: [{ id: 7 }], count: 9 });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('chain cycles (P6-07)', () => {
  it('detects loops through event and chain edges', () => {
    const existing = [
      { from: 'A', to: 'B' },
      { from: 'B', to: 'C' },
    ];
    expect(findChainCycle(existing, [{ from: 'C', to: 'D' }])).toBeNull();
    expect(findChainCycle(existing, [{ from: 'C', to: 'A' }])).toEqual(['C', 'A', 'B', 'C']);
    expect(findChainCycle([], [{ from: 'A', to: 'A' }])).toEqual(['A', 'A']);
    expect(DEFAULT_MAX_CHAIN_DEPTH).toBeGreaterThan(0);
  });
});

describe('webhook signatures (P6-06)', () => {
  const secret = 'whsec_test';
  const body = Buffer.from('{"hello":"world"}');
  const ts = Math.floor(NOW.getTime() / 1000);

  it('accepts a valid signature and rejects tampering, replays and malformed headers', () => {
    const signature = signWebhookBody(secret, ts, body);
    const check = (overrides: Partial<Parameters<typeof verifyWebhookSignature>[0]>) =>
      verifyWebhookSignature({ secret, body, signature, timestamp: String(ts), now: NOW, ...overrides });
    expect(check({})).toEqual({ ok: true });
    expect(check({ body: Buffer.from('{"hello":"there"}') })).toMatchObject({
      ok: false,
      reason: 'mismatch',
    });
    expect(check({ secret: 'other' })).toMatchObject({ ok: false, reason: 'mismatch' });
    expect(check({ now: new Date(NOW.getTime() + 301_000) })).toMatchObject({ ok: false, reason: 'expired' });
    expect(check({ signature: undefined })).toMatchObject({ ok: false, reason: 'missing' });
    expect(check({ signature: 'md5=abc' })).toMatchObject({ ok: false, reason: 'malformed' });
    expect(check({ timestamp: 'yesterday' })).toMatchObject({ ok: false, reason: 'malformed' });
  });
});
