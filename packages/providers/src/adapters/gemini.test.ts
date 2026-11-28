import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { ProviderError } from '../errors';
import { createProvider } from '../factory';
import { runAdapterSuite } from '../testing/adapter-suite';
import { server } from '../testing/server';

const API_KEY = 'AIzaTestKey1234567890';
// The SDK targets /v1 (older releases used /v1beta); accept both.
const GENERATE_URL =
  /^https:\/\/generativelanguage\.googleapis\.com\/v1(?:beta)?\/models\/[^/]+:generateContent$/;
const MODELS_URL = /^https:\/\/generativelanguage\.googleapis\.com\/v1(?:beta)?\/models(?:\?.*)?$/;

function reply(text: string, finishReason = 'STOP', extra: Record<string, unknown> = {}) {
  return {
    candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason, index: 0 }],
    usageMetadata: { promptTokenCount: 11, candidatesTokenCount: 7, totalTokenCount: 18 },
    modelVersion: 'resolved-model',
    responseId: 'resp-1',
    ...extra,
  };
}

const errorBody = (status: number, message: string) => ({
  error: { code: status, message, status: status === 429 ? 'RESOURCE_EXHAUSTED' : 'ERROR' },
});

runAdapterSuite({
  label: 'gemini',
  model: 'gemini-test',
  create: (options = {}) => createProvider({ type: 'gemini', apiKey: API_KEY, timeoutMs: options.timeoutMs }),
  generateUrl: GENERATE_URL,
  modelsUrl: MODELS_URL,
  textReply: () => reply('Hello there'),
  jsonReply: () => reply('{"city":"Paris"}'),
  modelsReply: () => ({
    models: [
      { name: 'models/beta-model', displayName: 'Beta', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/alpha-model', displayName: 'Alpha', supportedGenerationMethods: ['generateContent'] },
      {
        name: 'models/embedder',
        displayName: 'Embeddings only',
        supportedGenerationMethods: ['embedContent'],
      },
    ],
  }),
  errorBody,
  // Gemini sends the wait as a RetryInfo detail in the body, not a Retry-After header.
  rateLimited: (seconds) =>
    HttpResponse.json(
      {
        error: {
          code: 429,
          message: 'Resource has been exhausted (e.g. check rate limits).',
          status: 'RESOURCE_EXHAUSTED',
          details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: `${seconds}s` }],
        },
      },
      { status: 429 },
    ),
  assertRequest: ({ body, headers, url }) => {
    expect(headers.get('x-goog-api-key')).toBe(API_KEY);
    expect(url).toContain('/models/gemini-test:generateContent');
    expect(body.contents).toEqual([{ role: 'user', parts: [{ text: 'Say hello' }] }]);
    expect(body.systemInstruction).toMatchObject({ parts: [{ text: 'Be brief.' }] });
    expect(body.generationConfig).toMatchObject({
      maxOutputTokens: 64,
      temperature: 0.2,
      topP: 0.9,
      stopSequences: ['END'],
    });
  },
  assertJsonRequest: ({ body }) => {
    expect(body.generationConfig).toMatchObject({
      responseMimeType: 'application/json',
      responseJsonSchema: { type: 'object', required: ['city'] },
    });
  },
});

describe('Gemini specifics', () => {
  const adapter = () => createProvider({ type: 'gemini', apiKey: API_KEY });

  it('maps assistant turns to the "model" role', async () => {
    let body: Record<string, unknown> = {};
    server.use(
      http.post(GENERATE_URL, async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(reply('ok'));
      }),
    );
    await adapter().generate({
      model: 'gemini-test',
      messages: [
        { role: 'user', content: 'a' },
        { role: 'assistant', content: 'b' },
        { role: 'user', content: 'c' },
      ],
    });
    expect((body.contents as Array<{ role: string }>).map((c) => c.role)).toEqual(['user', 'model', 'user']);
  });

  it('reports a blocked prompt as content_filtered', async () => {
    server.use(
      http.post(GENERATE_URL, () =>
        HttpResponse.json({
          promptFeedback: { blockReason: 'SAFETY' },
          usageMetadata: { promptTokenCount: 3 },
        }),
      ),
    );
    const error = await adapter()
      .generate({ model: 'gemini-test', messages: [{ role: 'user', content: 'x' }] })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).category).toBe('content_filtered');
    expect((error as ProviderError).retryable).toBe(false);
  });

  it('reports a response stopped for safety with no text as content_filtered', async () => {
    server.use(
      http.post(GENERATE_URL, () =>
        HttpResponse.json({ candidates: [{ finishReason: 'SAFETY', index: 0 }], usageMetadata: {} }),
      ),
    );
    const error = await adapter()
      .generate({ model: 'gemini-test', messages: [{ role: 'user', content: 'x' }] })
      .catch((e: unknown) => e);
    expect((error as ProviderError).category).toBe('content_filtered');
  });

  it('maps MAX_TOKENS to length', async () => {
    server.use(http.post(GENERATE_URL, () => HttpResponse.json(reply('partial', 'MAX_TOKENS'))));
    const result = await adapter().generate({
      model: 'gemini-test',
      messages: [{ role: 'user', content: 'x' }],
    });
    expect(result.finishReason).toBe('length');
  });

  it('extracts the readable message from the JSON error body', async () => {
    server.use(
      http.post(GENERATE_URL, () => HttpResponse.json(errorBody(400, 'API key not valid'), { status: 400 })),
    );
    const error = (await adapter()
      .generate({ model: 'gemini-test', messages: [{ role: 'user', content: 'x' }] })
      .catch((e: unknown) => e)) as ProviderError;
    expect(error.message).toContain('API key not valid');
    expect(error.message).not.toContain('{"error"');
  });
});
