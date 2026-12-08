import { describe, expect, it } from 'vitest';
import { type TaskPlanLike, taskRunPolicy, validateTaskPlan } from './plan';

const NOW = new Date('2026-12-05T06:00:00Z'); // a Saturday
const base: TaskPlanLike = {
  summary: 'Summarize sales every weekday at 9am.',
  engine: 'agent_folder',
  steps: ['Read sales.csv', 'Write summary.md'],
  constraints: [],
  timing_kind: 'none',
  timing_phrase: '',
  timing_weekdays: [],
  timing_time: '',
  timing_interval_seconds: 0,
  timing_cron: '',
  timing_run_at: '',
  verification: [{ type: 'file_changed', path: 'summary.md', text: '', url: '' }],
  clarification: '',
};
const ctx = (instruction: string, extra: Partial<Parameters<typeof validateTaskPlan>[1]> = {}) => ({
  targetKind: 'folder' as const,
  instruction,
  timezone: 'Asia/Kolkata',
  now: NOW,
  ...extra,
});
const weekly = (overrides: Partial<TaskPlanLike> = {}): TaskPlanLike => ({
  ...base,
  timing_kind: 'weekly',
  timing_phrase: 'every weekday at 9am',
  timing_weekdays: [1, 2, 3, 4, 5],
  timing_time: '09:00',
  ...overrides,
});

describe('validateTaskPlan', () => {
  it('accepts a quoted, consistent weekly schedule', () => {
    const check = validateTaskPlan(
      weekly(),
      ctx('Every weekday at 9am, summarize sales.csv into summary.md'),
    );
    expect(check.issues).toEqual([]);
    expect(check.schedule).toMatchObject({
      kind: 'weekly',
      timezone: 'Asia/Kolkata',
      slots: [{ weekdays: [1, 2, 3, 4, 5], time: '09:00' }],
    });
  });

  it('drops an invented schedule: the task runs once, now', () => {
    const check = validateTaskPlan(weekly(), ctx('Summarize sales.csv into summary.md'));
    expect(check).toMatchObject({ issues: [], schedule: null });
    expect(check.timingNote).toMatch(/runs once, now/);
  });

  it('rejects structured timing that contradicts its quoted phrase', () => {
    const instruction = 'Every weekday at 9am, summarize sales.csv';
    expect(
      validateTaskPlan(weekly({ timing_weekdays: [1, 2, 3, 4, 5, 6, 7] }), ctx(instruction)).issues[0],
    ).toMatch(/weekdays do not match/);
    expect(validateTaskPlan(weekly({ timing_time: '21:00' }), ctx(instruction)).issues[0]).toMatch(
      /time 21:00 does not match/,
    );
    // A quoted daily phrase cannot become an every-minute interval or cron.
    expect(
      validateTaskPlan(
        { ...base, timing_kind: 'interval', timing_phrase: 'every day', timing_interval_seconds: 60 },
        ctx('Every day, check sales'),
      ).issues[0],
    ).toMatch(/more often than daily/);
    expect(
      validateTaskPlan(
        { ...base, timing_kind: 'cron', timing_phrase: 'every day', timing_cron: '* * * * *' },
        ctx('Every day, check sales'),
      ).issues[0],
    ).toMatch(/more often than hourly/);
    // But a phrase that asks for minutes may have them.
    expect(
      validateTaskPlan(
        { ...base, timing_kind: 'interval', timing_phrase: 'every 15 minutes', timing_interval_seconds: 900 },
        ctx('Every 15 minutes, check sales'),
      ).issues,
    ).toEqual([]);
  });

  it('reads 12-hour and 24-hour times and weekday names', () => {
    const plan = weekly({
      timing_phrase: 'on Mondays and Fridays at 2:50 pm',
      timing_weekdays: [5, 1],
      timing_time: '14:50',
    });
    expect(validateTaskPlan(plan, ctx('Post the report on Mondays and Fridays at 2:50 pm')).issues).toEqual(
      [],
    );
  });

  it('accepts a one-time run in the future, in the user timezone', () => {
    const check = validateTaskPlan(
      { ...base, timing_kind: 'once', timing_phrase: 'tomorrow at 10:00', timing_run_at: '2026-12-06T10:00' },
      ctx('Tomorrow at 10:00, summarize sales'),
    );
    expect(check.issues).toEqual([]);
    expect(check.schedule).toMatchObject({ kind: 'once', runAt: new Date('2026-12-06T04:30:00Z') });
  });

  it('allows only the engine the target permits', () => {
    expect(validateTaskPlan({ ...base, engine: 'answer', verification: [] }, ctx('Do it')).issues[0]).toMatch(
      /engine must be agent_folder/,
    );
    expect(
      validateTaskPlan(
        { ...base, engine: 'answer', verification: [] },
        ctx('Do it', { targetKind: 'webhook' }),
      ).issues,
    ).toEqual([]);
  });

  it('keeps verification inside the target', () => {
    const bad = (path: string) =>
      validateTaskPlan(
        { ...base, verification: [{ type: 'file_changed', path, text: '', url: '' }] },
        ctx('Do it'),
      ).issues;
    expect(bad('..\\secrets.txt')[0]).toMatch(/relative to the target folder/);
    expect(bad('C:\\Windows\\win.ini')[0]).toMatch(/relative/);
    expect(bad('/etc/passwd')[0]).toMatch(/relative/);
    expect(bad('reports/summary.md')).toEqual([]);
    const site = { targetKind: 'website' as const, targetUrl: 'https://shop.example.com/orders' };
    const page = (url: string) =>
      validateTaskPlan(
        {
          ...base,
          engine: 'agent_website',
          verification: [{ type: 'page_contains', path: '', text: 'Paid', url }],
        },
        ctx('Do it', site),
      ).issues;
    expect(page('https://shop.example.com/orders/1')).toEqual([]);
    expect(page('https://evil.example.net/')[0]).toMatch(/must be on the target website/);
    // No page named: the final page the agent shows is checked.
    expect(page('')).toEqual([]);
  });

  it('sets run policies itself: agents never repeat on their own', () => {
    expect(taskRunPolicy('agent_folder')).toEqual({
      maxAttempts: 1,
      timeoutSeconds: 600,
      concurrencyPolicy: 'skip_if_running',
    });
    expect(taskRunPolicy('answer').maxAttempts).toBe(3);
  });
});
