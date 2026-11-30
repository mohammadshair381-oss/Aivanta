import {
  apiRoutes,
  dashboardSummarySchema,
  alertRuleSchema,
  auditEventSchema,
  channelSchema,
  monitoringOverviewSchema,
  promptDetailSchema,
  providerConnectionListSchema,
  runDetailSchema,
  triggerDetailSchema,
} from '@triggerx/shared';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { apiRequest } from '@/lib/api/client';
import { createFixtures } from './fixtures';

describe('mock fixtures and handlers', () => {
  it('produce data that satisfies every shared contract', () => {
    const data = createFixtures(new Date('2026-06-01T12:00:00Z'));
    for (const run of data.runs) runDetailSchema.parse(run);
    for (const trigger of data.triggers) triggerDetailSchema.parse(trigger);
    for (const prompt of data.prompts) promptDetailSchema.parse(prompt);
    dashboardSummarySchema.parse(data.dashboard);
    for (const rule of data.security.rules) alertRuleSchema.parse(rule);
    for (const channel of data.security.channels) channelSchema.parse(channel);
    for (const event of data.security.audit) auditEventSchema.parse(event);
  });

  it('serves a monitoring overview for every range', async () => {
    for (const range of ['1h', '24h', '7d', '30d']) {
      const overview = await apiRequest(`${apiRoutes.monitoring}?range=${range}`, monitoringOverviewSchema);
      expect(overview.range).toBe(range);
      expect(overview.series.length).toBeGreaterThan(0);
    }
  });

  it('is deterministic for a fixed clock', () => {
    const now = new Date('2026-06-01T12:00:00Z');
    expect(JSON.stringify(createFixtures(now))).toBe(JSON.stringify(createFixtures(now)));
  });

  it('creates provider connections and rejects invalid input with field errors', async () => {
    const created = await apiRequest(
      apiRoutes.providers,
      z.object({ id: z.string(), keyPreview: z.string() }),
      {
        method: 'POST',
        body: { name: 'Team OpenAI', type: 'openai', apiKey: 'sk-test-1234567890' },
      },
    );
    expect(created.keyPreview).toBe('sk-…7890');
    const list = await apiRequest(apiRoutes.providers, providerConnectionListSchema);
    expect(list.items.some((p) => p.name === 'Team OpenAI')).toBe(true);

    const error = await apiRequest(apiRoutes.providers, z.unknown(), {
      method: 'POST',
      body: { name: '', type: 'openai_compatible' },
    }).catch((err: unknown) => err);
    expect(error).toMatchObject({ status: 400, code: 'validation_failed' });
    expect((error as { details: { path: string }[] }).details.map((d) => d.path).sort()).toEqual([
      'baseUrl',
      'name',
    ]);
  });
});
