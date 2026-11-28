// Shared behaviour suite run against every HTTP-backed adapter (P4-11): success, request mapping,
// structured JSON output, each error class, timeout, abort, model listing and test connection.
import { delay, http, HttpResponse, type JsonBodyType } from 'msw';
import { describe, expect, it } from 'vitest';
import { ProviderError, type ProviderErrorCategory } from '../errors';
import type { ProviderAdapter } from '../types';
import { server } from './server';

export interface CapturedRequest {
  body: Record<string, unknown>;
  headers: Headers;
  url: string;
}

export interface AdapterHarness {
  label: string;
  create(options?: { timeoutMs?: number }): ProviderAdapter;
  model: string;
  generateUrl: string | RegExp;
  modelsUrl: string | RegExp;
  /** Successful text reply: text "Hello there", 11 input / 7 output tokens, model "resolved-model". */
  textReply(): JsonBodyType;
  /** Successful structured reply carrying `{"city":"Paris"}` the way this provider returns JSON. */
  jsonReply(): JsonBodyType;
  /** Model list containing exactly `beta-model` and `alpha-model` (in that order). */
  modelsReply(): JsonBodyType;
  errorBody(status: number, message: string): JsonBodyType;
  /** 429 response asking the client to wait `seconds`. */
  rateLimited(seconds: number): Response;
  /** Assertions on the outgoing body for the standard request used by the suite. */
  assertRequest(captured: CapturedRequest): void;
  /** Assertions on the outgoing body for a JSON-schema request. */
  assertJsonRequest(captured: CapturedRequest): void;
}

const SCHEMA = {
  type: 'object',
  properties: { city: { type: 'string' } },
  required: ['city'],
  additionalProperties: false,
};

const STANDARD_REQUEST = {
  system: 'Be brief.',
  messages: [{ role: 'user' as const, content: 'Say hello' }],
  temperature: 0.2,
  maxTokens: 64,
  topP: 0.9,
  stop: ['END'],
};

function capture(url: string | RegExp, reply: () => Response | JsonBodyType) {
  const captured: CapturedRequest[] = [];
  server.use(
    http.post(url, async ({ request }) => {
      captured.push({
        body: (await request.json()) as Record<string, unknown>,
        headers: request.headers,
        url: request.url,
      });
      const result = reply();
      return result instanceof Response ? result : HttpResponse.json(result);
    }),
  );
  return captured;
}

async function expectProviderError(promise: Promise<unknown>, category: ProviderErrorCategory) {
  const error = await promise.then(
    () => {
      throw new Error('expected the call to fail');
    },
    (err: unknown) => err,
  );
  expect(error).toBeInstanceOf(ProviderError);
  expect((error as ProviderError).category).toBe(category);
  return error as ProviderError;
}

export function runAdapterSuite(h: AdapterHarness) {
  describe(`${h.label} adapter`, () => {
    it('maps a successful generation onto the normalized response', async () => {
      const captured = capture(h.generateUrl, () => h.textReply());
      const result = await h.create().generate({ model: h.model, ...STANDARD_REQUEST });
      expect(result).toMatchObject({
        text: 'Hello there',
        finishReason: 'stop',
        usage: { inputTokens: 11, outputTokens: 7 },
        model: 'resolved-model',
      });
      expect(result.latencyMs).toBeGreaterThanOrEqual(0);
      expect(captured).toHaveLength(1);
      h.assertRequest(captured[0]!);
    });

    it('requests and returns structured JSON output for a JSON Schema', async () => {
      const captured = capture(h.generateUrl, () => h.jsonReply());
      const result = await h.create().generate({
        model: h.model,
        messages: [{ role: 'user', content: 'Capital of France?' }],
        responseFormat: { type: 'json', schema: SCHEMA, name: 'answer' },
      });
      expect(JSON.parse(result.text)).toEqual({ city: 'Paris' });
      h.assertJsonRequest(captured[0]!);
    });

    const statusCases: Array<[number, string, ProviderErrorCategory, boolean]> = [
      [401, 'Invalid API key provided', 'auth', false],
      [403, 'Model access denied', 'permission', false],
      [
        429,
        'You exceeded your current quota, please check your plan and billing details',
        'quota_exceeded',
        false,
      ],
      [400, 'Unknown parameter: foo', 'invalid_request', false],
      [404, 'Model not found', 'invalid_request', false],
      [500, 'Internal error', 'provider_unavailable', true],
      [503, 'Overloaded', 'provider_unavailable', true],
    ];
    it.each(statusCases)('maps HTTP %i to %s', async (status, message, category, retryable) => {
      capture(h.generateUrl, () => HttpResponse.json(h.errorBody(status, message), { status }));
      const error = await expectProviderError(
        h.create().generate({ model: h.model, messages: [{ role: 'user', content: 'hi' }] }),
        category,
      );
      expect(error.retryable).toBe(retryable);
      expect(error.status).toBe(status);
    });

    it('maps 429 to rate_limited with the suggested retry delay', async () => {
      capture(h.generateUrl, () => h.rateLimited(7));
      const error = await expectProviderError(
        h.create().generate({ model: h.model, messages: [{ role: 'user', content: 'hi' }] }),
        'rate_limited',
      );
      expect(error.retryable).toBe(true);
      expect(error.retryAfterMs).toBe(7000);
    });

    it('maps a connection failure to network', async () => {
      capture(h.generateUrl, () => HttpResponse.error());
      const error = await expectProviderError(
        h.create().generate({ model: h.model, messages: [{ role: 'user', content: 'hi' }] }),
        'network',
      );
      expect(error.retryable).toBe(true);
    });

    it('times out with a normalized timeout error', async () => {
      server.use(http.post(h.generateUrl, async () => delay('infinite')));
      const error = await expectProviderError(
        h.create({ timeoutMs: 50 }).generate({ model: h.model, messages: [{ role: 'user', content: 'hi' }] }),
        'timeout',
      );
      expect(error.retryable).toBe(true);
    });

    it('passes a caller abort through as a cancellation, not a provider error', async () => {
      server.use(http.post(h.generateUrl, async () => delay('infinite')));
      const controller = new AbortController();
      const promise = h.create().generate({
        model: h.model,
        messages: [{ role: 'user', content: 'hi' }],
        signal: controller.signal,
      });
      setTimeout(() => controller.abort(), 20);
      const error = await promise.catch((err: unknown) => err);
      expect(error).not.toBeInstanceOf(ProviderError);
      expect(controller.signal.aborted).toBe(true);
    });

    it('lists models sorted by ID and tests the connection', async () => {
      server.use(http.get(h.modelsUrl, () => HttpResponse.json(h.modelsReply())));
      const adapter = h.create();
      const models = await adapter.listModels();
      expect(models.map((m) => m.id)).toEqual(['alpha-model', 'beta-model']);
      const test = await adapter.testConnection();
      expect(test.modelCount).toBe(2);
      expect(test.latencyMs).toBeGreaterThanOrEqual(0);
    });

    it('reports an invalid key during test connection as auth', async () => {
      server.use(
        http.get(h.modelsUrl, () => HttpResponse.json(h.errorBody(401, 'bad key'), { status: 401 })),
      );
      await expectProviderError(h.create().testConnection(), 'auth');
    });
  });
}

export { SCHEMA as TEST_SCHEMA };
