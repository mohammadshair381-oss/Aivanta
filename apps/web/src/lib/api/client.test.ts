import { apiRoutes, runListSchema } from '@triggerx/shared';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { apiUrl, server } from '@/test/server';
import { ApiRequestError, apiRequest, describeError, withQuery } from './client';

describe('apiRequest', () => {
  it('validates responses against the shared contract', async () => {
    const list = await apiRequest(withQuery(apiRoutes.runs, { status: 'failed' }), runListSchema);
    expect(list.items.length).toBeGreaterThan(0);
    expect(list.items.every((run) => run.status === 'failed')).toBe(true);
  });

  it('turns the error envelope into an ApiRequestError', async () => {
    const error = await apiRequest(apiRoutes.run('does-not-exist'), z.unknown()).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(ApiRequestError);
    expect(error).toMatchObject({ status: 404, code: 'not_found', message: 'Run not found' });
    expect((error as ApiRequestError).requestId).toMatch(/^mock-/);
  });

  it('rejects responses that do not match the contract', async () => {
    server.use(http.get(apiUrl(apiRoutes.runs), () => HttpResponse.json({ nope: true })));
    await expect(apiRequest(apiRoutes.runs, runListSchema)).rejects.toMatchObject({
      code: 'invalid_response',
    });
  });

  it('reports network failures in plain language', async () => {
    server.use(http.get(apiUrl(apiRoutes.runs), () => HttpResponse.error()));
    const error = await apiRequest(apiRoutes.runs, runListSchema).catch((err: unknown) => err);
    expect(error).toMatchObject({ code: 'network_error' });
    expect(describeError(error)).toMatch(/Could not reach the TriggerX API/);
  });

  it('builds query strings without empty values', () => {
    expect(withQuery('/api/runs', { status: undefined, page: 2, search: '' })).toBe('/api/runs?page=2');
  });
});
