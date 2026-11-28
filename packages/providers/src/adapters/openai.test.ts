import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { ProviderError } from '../errors';
import { createProvider } from '../factory';
import { runAdapterSuite, type AdapterHarness } from '../testing/adapter-suite';
import { server } from '../testing/server';
import type { ProviderType } from '../types';

const API_KEY = 'sk-test-1234567890abcdef';

function chatCompletion(content: string, finish = 'stop') {
  return {
    id: 'chatcmpl-1',
    object: 'chat.completion',
    created: 1_780_000_000,
    model: 'resolved-model',
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content, refusal: null },
        finish_reason: finish,
        logprobs: null,
      },
    ],
    usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
  };
}

function harness(type: ProviderType, base: string, baseUrl?: string): AdapterHarness {
  return {
    label: type,
    model: 'gpt-test',
    create: (options = {}) =>
      createProvider({ type, apiKey: API_KEY, baseUrl, timeoutMs: options.timeoutMs }),
    generateUrl: `${base}/chat/completions`,
    modelsUrl: `${base}/models`,
    textReply: () => chatCompletion('Hello there'),
    jsonReply: () => chatCompletion('{"city":"Paris"}'),
    modelsReply: () => ({
      object: 'list',
      data: [
        { id: 'beta-model', object: 'model', created: 1, owned_by: 'x' },
        { id: 'alpha-model', object: 'model', created: 1, owned_by: 'x' },
      ],
    }),
    errorBody: (_status, message) => ({ error: { message, type: 'error', code: null } }),
    rateLimited: (seconds) =>
      HttpResponse.json(
        { error: { message: 'Rate limit reached', type: 'requests', code: 'rate_limit_exceeded' } },
        { status: 429, headers: { 'retry-after': String(seconds) } },
      ),
    assertRequest: ({ body, headers }) => {
      expect(headers.get('authorization')).toBe(`Bearer ${API_KEY}`);
      expect(body.model).toBe('gpt-test');
      expect(body.messages).toEqual([
        { role: 'system', content: 'Be brief.' },
        { role: 'user', content: 'Say hello' },
      ]);
      expect(body.temperature).toBe(0.2);
      expect(body.top_p).toBe(0.9);
      expect(body.stop).toEqual(['END']);
      // The official API takes max_completion_tokens; compatible servers expect max_tokens.
      if (type === 'openai') expect(body.max_completion_tokens).toBe(64);
      else expect(body.max_tokens).toBe(64);
    },
    assertJsonRequest: ({ body }) => {
      expect(body.response_format).toMatchObject({
        type: 'json_schema',
        json_schema: { name: 'answer', schema: { type: 'object', required: ['city'] } },
      });
    },
  };
}

runAdapterSuite(harness('openai', 'https://api.openai.com/v1'));
runAdapterSuite(harness('openrouter', 'https://openrouter.ai/api/v1'));
runAdapterSuite(harness('openai_compatible', 'http://localhost:11434/v1', 'http://localhost:11434/v1'));

describe('OpenAI-family specifics', () => {
  it('requires a base URL for OpenAI-compatible endpoints', () => {
    expect(() => createProvider({ type: 'openai_compatible', apiKey: null })).toThrow(ProviderError);
  });

  it('requires an explicit API key for hosted providers instead of reading the environment', () => {
    for (const type of ['openai', 'openrouter', 'anthropic', 'gemini'] as const) {
      expect(() => createProvider({ type, apiKey: '' })).toThrow(/API key is required/);
    }
  });

  it('works without an API key for local OpenAI-compatible servers', async () => {
    let auth: string | null = null;
    server.use(
      http.post('http://127.0.0.1:1234/v1/chat/completions', ({ request }) => {
        auth = request.headers.get('authorization');
        return HttpResponse.json(chatCompletion('ok'));
      }),
    );
    const adapter = createProvider({ type: 'openai_compatible', baseUrl: 'http://127.0.0.1:1234/v1' });
    const result = await adapter.generate({ model: 'llama3', messages: [{ role: 'user', content: 'hi' }] });
    expect(result.text).toBe('ok');
    expect(auth).toBe('Bearer not-required');
  });

  it('identifies TriggerX to OpenRouter', async () => {
    let title: string | null = null;
    server.use(
      http.post('https://openrouter.ai/api/v1/chat/completions', ({ request }) => {
        title = request.headers.get('x-title');
        return HttpResponse.json(chatCompletion('ok'));
      }),
    );
    await createProvider({ type: 'openrouter', apiKey: API_KEY }).generate({
      model: 'openai/gpt-test',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(title).toBe('TriggerX');
  });

  it('uses json_object mode plus an instruction when JSON is requested without a schema', async () => {
    let body: Record<string, unknown> = {};
    server.use(
      http.post('https://api.openai.com/v1/chat/completions', async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(chatCompletion('{"a":1}'));
      }),
    );
    await createProvider({ type: 'openai', apiKey: API_KEY }).generate({
      model: 'gpt-test',
      messages: [{ role: 'user', content: 'hi' }],
      responseFormat: { type: 'json' },
    });
    expect(body.response_format).toEqual({ type: 'json_object' });
    expect(JSON.stringify(body.messages)).toContain('valid JSON');
  });

  it('maps finish reasons and content-policy rejections', async () => {
    server.use(
      http.post('https://api.openai.com/v1/chat/completions', () =>
        HttpResponse.json(chatCompletion('cut', 'length')),
      ),
    );
    const adapter = createProvider({ type: 'openai', apiKey: API_KEY });
    const result = await adapter.generate({ model: 'gpt-test', messages: [{ role: 'user', content: 'hi' }] });
    expect(result.finishReason).toBe('length');

    server.use(
      http.post('https://api.openai.com/v1/chat/completions', () =>
        HttpResponse.json(
          {
            error: {
              message: 'Your request was rejected by our content_policy',
              code: 'content_policy_violation',
            },
          },
          { status: 400 },
        ),
      ),
    );
    const error = await adapter
      .generate({ model: 'gpt-test', messages: [{ role: 'user', content: 'x' }] })
      .catch((e: unknown) => e);
    expect((error as ProviderError).category).toBe('content_filtered');
  });

  it('never echoes the API key in error messages', async () => {
    server.use(
      http.post('https://api.openai.com/v1/chat/completions', () =>
        HttpResponse.json({ error: { message: `Incorrect API key provided: ${API_KEY}` } }, { status: 401 }),
      ),
    );
    const error = (await createProvider({ type: 'openai', apiKey: API_KEY })
      .generate({ model: 'gpt-test', messages: [{ role: 'user', content: 'hi' }] })
      .catch((e: unknown) => e)) as ProviderError;
    expect(error.category).toBe('auth');
    expect(error.message).not.toContain(API_KEY);
  });
});
