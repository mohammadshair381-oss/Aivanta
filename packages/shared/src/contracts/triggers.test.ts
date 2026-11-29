import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RETRY_POLICY,
  apiRoutes,
  outputActionSchema,
  retryPolicySchema,
  runNowRequestSchema,
  scheduleConfigSchema,
  triggerInputSchema,
  triggerTargetSchema,
} from '../index';

const paths = (result: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }) =>
  (result.error?.issues ?? []).map((issue) => issue.path.join('.')).sort();

const target = { type: 'prompt', id: '6650f0f0f0f0f0f0f0f0f0f0', versionPolicy: 'latest', version: null };
const cron = {
  kind: 'cron',
  cron: '0 9 * * 1-5',
  timezone: 'UTC',
  startAt: null,
  endAt: null,
  maxRuns: null,
};

describe('triggerInputSchema', () => {
  it('fills defaults for a manual trigger', () => {
    const parsed = triggerInputSchema.parse({ name: ' Notes ', type: 'manual', target });
    expect(parsed).toMatchObject({
      name: 'Notes',
      description: '',
      tags: [],
      enabled: true,
      schedule: null,
      event: null,
      webhook: null,
      inputMapping: {},
      retry: DEFAULT_RETRY_POLICY,
      timeoutSeconds: 300,
      concurrencyPolicy: 'allow',
      outputActions: [{ type: 'store' }],
    });
  });

  it('requires the settings of its own type and refuses the others', () => {
    expect(paths(triggerInputSchema.safeParse({ name: 'S', type: 'schedule', target }))).toEqual([
      'schedule',
    ]);
    expect(paths(triggerInputSchema.safeParse({ name: 'E', type: 'event', target }))).toEqual(['event']);
    expect(paths(triggerInputSchema.safeParse({ name: 'W', type: 'webhook', target }))).toEqual(['webhook']);
    expect(
      paths(
        triggerInputSchema.safeParse({
          name: 'M',
          type: 'manual',
          target,
          schedule: cron,
          webhook: { requireSignature: false },
        }),
      ),
    ).toEqual(['schedule', 'webhook']);
    expect(
      triggerInputSchema.safeParse({ name: 'S', type: 'schedule', target, schedule: cron }).success,
    ).toBe(true);
  });

  it('validates mapping keys', () => {
    const mapping = (key: string) =>
      triggerInputSchema.safeParse({
        name: 'M',
        type: 'manual',
        target,
        inputMapping: { [key]: { source: 'static', value: 1 } },
      }).success;
    expect(mapping('topic_1')).toBe(true);
    expect(mapping('1topic')).toBe(false);
    expect(mapping('a.b')).toBe(false);
  });
});

describe('trigger building blocks', () => {
  it('pins a version only together with a version number', () => {
    expect(triggerTargetSchema.safeParse({ ...target, versionPolicy: 'pinned', version: 2 }).success).toBe(
      true,
    );
    expect(paths(triggerTargetSchema.safeParse({ ...target, versionPolicy: 'pinned' }))).toEqual(['version']);
    expect(paths(triggerTargetSchema.safeParse({ ...target, version: 2 }))).toEqual(['version']);
  });

  it('keeps retry delays in order', () => {
    expect(paths(retryPolicySchema.safeParse({ ...DEFAULT_RETRY_POLICY, maxDelaySeconds: 10 }))).toEqual([
      'maxDelaySeconds',
    ]);
    expect(paths(retryPolicySchema.safeParse({ ...DEFAULT_RETRY_POLICY, maxAttempts: 11 }))).toEqual([
      'maxAttempts',
    ]);
  });

  it('accepts the three schedule kinds', () => {
    expect(scheduleConfigSchema.safeParse(cron).success).toBe(true);
    expect(
      scheduleConfigSchema.safeParse({ ...cron, kind: 'interval', cron: undefined, intervalSeconds: 60 })
        .success,
    ).toBe(true);
    expect(
      scheduleConfigSchema.safeParse({ kind: 'once', runAt: '2099-01-01T00:00:00Z', timezone: 'UTC' })
        .success,
    ).toBe(true);
    expect(paths(scheduleConfigSchema.safeParse({ ...cron, timezone: '' }))).toEqual(['timezone']);
  });

  it('validates output actions', () => {
    const webhook = { type: 'webhook', url: 'https://example.com/x', headers: {}, bodyTemplate: null };
    expect(outputActionSchema.safeParse(webhook).success).toBe(true);
    expect(paths(outputActionSchema.safeParse({ ...webhook, url: 'not a url' }))).toEqual(['url']);
    expect(outputActionSchema.safeParse({ ...webhook, headers: { 'Bad Header': 'x' } }).success).toBe(false);
    expect(outputActionSchema.safeParse({ type: 'chain', triggerId: target.id }).success).toBe(true);
  });

  it('defaults run-now input and builds trigger routes', () => {
    expect(runNowRequestSchema.parse({})).toEqual({ input: {} });
    expect(apiRoutes.triggerRun('a/b')).toBe('/api/triggers/a%2Fb/run');
    expect(apiRoutes.triggerWebhookRotate('t1')).toBe('/api/triggers/t1/webhook/rotate');
    expect(apiRoutes.webhookReceive('tok')).toBe('/hooks/tok');
  });
});
