// Mock-mode emulation of the provider connection, model listing and pricing endpoints. Behaviour
// mirrors the real API: keys are masked, tests return a result (not an HTTP error), private base URLs
// need the workspace setting, and only the mock provider has prices by default.
import {
  type ModelPrice,
  type ProviderConnection,
  type ProviderModel,
  type ProviderType,
  CUSTOM_ENDPOINT_PROVIDERS,
  EMPTY_DEFAULT_PARAMS,
  NO_PROVIDER_LIMITS,
  KEYLESS_PROVIDERS,
  apiRoutes,
  createProviderConnectionSchema,
  routePattern,
  updatePricingTableSchema,
  updateProviderConnectionSchema,
} from '@triggerx/shared';
import { http, HttpResponse, type HttpHandler } from 'msw';
import type { MockFixtures } from './fixtures';
import { errorResponse, validationError } from './responses';

export interface ProviderHandlerContext {
  data: MockFixtures;
  settings: { allowPrivateNetworkProviders: boolean };
  at: (path: string) => string;
  wait: () => Promise<unknown>;
  list: <T>(path: string, items: () => T[]) => HttpHandler;
}

/** Sample model IDs per provider type (mock mode only). */
const MOCK_MODELS: Record<ProviderType, string[]> = {
  openai: ['gpt-4.1', 'gpt-4.1-mini', 'o4-mini'],
  anthropic: ['claude-haiku-5-5', 'claude-opus-5-5', 'claude-sonnet-5-5'],
  gemini: ['gemini-2.5-flash', 'gemini-2.5-pro'],
  openrouter: ['anthropic/claude-sonnet-5-5', 'meta-llama/llama-3.3-70b-instruct', 'openai/gpt-4.1'],
  openai_compatible: ['llama3.1', 'mistral', 'qwen2.5'],
  mock: ['mock-echo', 'mock-error-auth', 'mock-error-rate_limited', 'mock-json', 'mock-slow'],
};

const PRIVATE_HOST = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[::1\])/i;
const isPrivateUrl = (url: string) => PRIVATE_HOST.test(url.replace(/^https?:\/\//i, ''));
const mask = (key: string) => (key.length < 12 ? '••••' : `${key.slice(0, 3)}…${key.slice(-4)}`);

export function providerHandlers({ data, settings, at, wait, list }: ProviderHandlerContext): HttpHandler[] {
  let pricing: { entries: ModelPrice[]; updatedAt: string | null } = {
    entries: [{ provider: 'mock', model: 'mock-*', inputUsdPerMTok: 1, outputUsdPerMTok: 2 }],
    updatedAt: null,
  };
  const find = (id: unknown) => data.providers.find((p) => p.id === id);
  const baseUrlProblem = (baseUrl: string) =>
    isPrivateUrl(baseUrl) && !settings.allowPrivateNetworkProviders
      ? errorResponse(400, 'validation_failed', 'Request validation failed', [
          {
            path: 'body.baseUrl',
            message:
              'This address is private or loopback; an admin must enable private network providers first',
          },
        ])
      : null;

  return [
    list(apiRoutes.providers, () => data.providers),
    http.get(at(routePattern(apiRoutes.provider)), async ({ params }) => {
      await wait();
      const connection = find(params.id);
      return connection
        ? HttpResponse.json(connection)
        : errorResponse(404, 'not_found', 'Provider connection not found');
    }),
    http.post(at(apiRoutes.providers), async ({ request }) => {
      await wait();
      const parsed = createProviderConnectionSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return validationError(parsed.error);
      const input = parsed.data;
      if (data.providers.some((p) => p.name.toLowerCase() === input.name.toLowerCase())) {
        return errorResponse(409, 'conflict', 'A provider connection with this name already exists');
      }
      if (input.baseUrl) {
        const problem = baseUrlProblem(input.baseUrl);
        if (problem) return problem;
      }
      const now = new Date().toISOString();
      const connection: ProviderConnection = {
        id: `prov_${Date.now().toString(36)}`,
        name: input.name,
        type: input.type,
        baseUrl: CUSTOM_ENDPOINT_PROVIDERS.includes(input.type) ? input.baseUrl || null : null,
        keyPreview: input.apiKey ? mask(input.apiKey) : null,
        defaultModel: input.defaultModel || null,
        defaultParams: { ...EMPTY_DEFAULT_PARAMS, ...input.defaultParams },
        limits: { ...NO_PROVIDER_LIMITS, ...input.limits },
        enabled: input.enabled ?? true,
        status: 'untested',
        lastTestedAt: null,
        lastError: null,
        createdAt: now,
        updatedAt: now,
      };
      data.providers.push(connection);
      return HttpResponse.json(connection, { status: 201 });
    }),
    http.patch(at(routePattern(apiRoutes.provider)), async ({ params, request }) => {
      await wait();
      const connection = find(params.id);
      if (!connection) return errorResponse(404, 'not_found', 'Provider connection not found');
      const parsed = updateProviderConnectionSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return validationError(parsed.error);
      const input = parsed.data;
      if (
        input.name &&
        data.providers.some((p) => p !== connection && p.name.toLowerCase() === input.name?.toLowerCase())
      ) {
        return errorResponse(409, 'conflict', 'A provider connection with this name already exists');
      }
      if (input.baseUrl !== undefined && input.baseUrl !== (connection.baseUrl ?? '')) {
        const problem = baseUrlProblem(input.baseUrl);
        if (problem) return problem;
        connection.baseUrl = input.baseUrl || null;
        connection.status = 'untested';
      }
      if (input.removeApiKey && !KEYLESS_PROVIDERS.includes(connection.type)) {
        return errorResponse(
          400,
          'bad_request',
          'This provider requires an API key; replace it instead of removing it',
        );
      }
      if (input.apiKey) {
        connection.keyPreview = mask(input.apiKey);
        connection.status = 'untested';
        connection.lastError = null;
      } else if (input.removeApiKey) {
        connection.keyPreview = null;
      }
      if (input.name !== undefined) connection.name = input.name;
      if (input.defaultModel !== undefined) connection.defaultModel = input.defaultModel || null;
      if (input.limits) connection.limits = { ...connection.limits, ...input.limits };
      if (input.defaultParams)
        connection.defaultParams = { ...connection.defaultParams, ...input.defaultParams };
      if (input.enabled !== undefined) connection.enabled = input.enabled;
      connection.updatedAt = new Date().toISOString();
      return HttpResponse.json(connection);
    }),
    http.delete(at(routePattern(apiRoutes.provider)), async ({ params }) => {
      await wait();
      const index = data.providers.findIndex((p) => p.id === params.id);
      if (index < 0) return errorResponse(404, 'not_found', 'Provider connection not found');
      data.providers.splice(index, 1);
      return new HttpResponse(null, { status: 204 });
    }),
    http.post(at(routePattern(apiRoutes.providerTest)), async ({ params }) => {
      await wait();
      const connection = find(params.id);
      if (!connection) return errorResponse(404, 'not_found', 'Provider connection not found');
      // Connections that already show an error keep failing, so the error state can be explored.
      const fails = connection.lastError !== null;
      const testedAt = new Date().toISOString();
      connection.status = fails ? 'error' : 'ok';
      connection.lastTestedAt = testedAt;
      return HttpResponse.json({
        ok: !fails,
        latencyMs: fails ? null : 240,
        modelCount: fails ? null : MOCK_MODELS[connection.type].length,
        error: fails ? { category: 'auth', message: connection.lastError, retryable: false } : null,
        testedAt,
        connection,
      });
    }),
    http.get(at(routePattern(apiRoutes.providerModels)), async ({ params }) => {
      await wait();
      const connection = find(params.id);
      if (!connection) return errorResponse(404, 'not_found', 'Provider connection not found');
      const models: ProviderModel[] = MOCK_MODELS[connection.type].map((id) => ({ id, name: id }));
      return HttpResponse.json({ models, fetchedAt: new Date().toISOString(), cached: false, error: null });
    }),
    http.get(at(apiRoutes.pricing), async () => {
      await wait();
      return HttpResponse.json(pricing);
    }),
    http.put(at(apiRoutes.pricing), async ({ request }) => {
      await wait();
      const parsed = updatePricingTableSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return validationError(parsed.error);
      pricing = { entries: parsed.data.entries, updatedAt: new Date().toISOString() };
      return HttpResponse.json(pricing);
    }),
  ];
}
