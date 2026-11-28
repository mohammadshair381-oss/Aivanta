import {
  apiRoutes,
  dashboardSummarySchema,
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
    monitoringOverviewSchema.parse(data.monitoring);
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
