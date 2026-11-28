import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { createProvider } from '../factory';
import { runAdapterSuite } from '../testing/adapter-suite';
import { server } from '../testing/server';

const API_KEY = 'sk-ant-test-1234567890';
const MESSAGES_URL = 'https://api.anthropic.com/v1/messages';

function message(content: unknown[], stopReason = 'end_turn') {
  return {
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'resolved-model',
    content,
    stop_reason: stopReason,
    stop_sequence: null,
    usage: { input_tokens: 11, output_tokens: 7 },
  };
}

runAdapterSuite({
  label: 'anthropic',
  model: 'claude-test',
  create: (options = {}) =>
    createProvider({ type: 'anthropic', apiKey: API_KEY, timeoutMs: options.timeoutMs }),
  generateUrl: MESSAGES_URL,
  modelsUrl: 'https://api.anthropic.com/v1/models',
  textReply: () => message([{ type: 'text', text: 'Hello there' }]),
  jsonReply: () =>
    message([{ type: 'tool_use', id: 'toolu_1', name: 'respond', input: { city: 'Paris' } }], 'tool_use'),
  modelsReply: () => ({
    data: [
      { type: 'model', id: 'beta-model', display_name: 'Beta', created_at: '2026-01-01T00:00:00Z' },
      { type: 'model', id: 'alpha-model', display_name: 'Alpha', created_at: '2026-01-01T00:00:00Z' },
    ],
    has_more: false,
    first_id: 'beta-model',
    last_id: 'alpha-model',
  }),
  errorBody: (_status, msg) => ({ type: 'error', error: { type: 'api_error', message: msg } }),
  rateLimited: (seconds) =>
    HttpResponse.json(
      { type: 'error', error: { type: 'rate_limit_error', message: 'Rate limited' } },
      { status: 429, headers: { 'retry-after': String(seconds) } },
    ),
  assertRequest: ({ body, headers }) => {
    // SDK 1.x sends the key as a bearer token.
    expect(headers.get('x-api-key') ?? headers.get('authorization')).toMatch(new RegExp(`${API_KEY}$`));
    expect(body).toMatchObject({
      model: 'claude-test',
      system: 'Be brief.',
      messages: [{ role: 'user', content: 'Say hello' }],
      max_tokens: 64,
      temperature: 0.2,
      top_p: 0.9,
      stop_sequences: ['END'],
    });
  },
  assertJsonRequest: ({ body }) => {
    expect(body.tool_choice).toEqual({ type: 'tool', name: 'respond' });
    expect(body.tools).toMatchObject([{ name: 'respond', input_schema: { required: ['city'] } }]);
  },
});

describe('Anthropic specifics', () => {
  it('maps refusals and max_tokens to normalized finish reasons', async () => {
    const adapter = createProvider({ type: 'anthropic', apiKey: API_KEY });
    server.use(
      http.post(MESSAGES_URL, () => HttpResponse.json(message([{ type: 'text', text: 'No.' }], 'refusal'))),
    );
    const refused = await adapter.generate({
      model: 'claude-test',
      messages: [{ role: 'user', content: 'x' }],
    });
    expect(refused.finishReason).toBe('content_filter');

    server.use(
      http.post(MESSAGES_URL, () => HttpResponse.json(message([{ type: 'text', text: 'Lo' }], 'max_tokens'))),
    );
    const cut = await adapter.generate({ model: 'claude-test', messages: [{ role: 'user', content: 'x' }] });
    expect(cut.finishReason).toBe('length');
  });

  it('adds a JSON instruction when JSON is requested without a schema', async () => {
    let body: Record<string, unknown> = {};
    server.use(
      http.post(MESSAGES_URL, async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(message([{ type: 'text', text: '{"a":1}' }]));
      }),
    );
    const result = await createProvider({ type: 'anthropic', apiKey: API_KEY }).generate({
      model: 'claude-test',
      messages: [{ role: 'user', content: 'hi' }],
      responseFormat: { type: 'json' },
    });
    expect(String(body.system)).toContain('valid JSON');
    expect(body.tools).toBeUndefined();
    expect(result.text).toBe('{"a":1}');
  });

  it('defaults max_tokens, which the Messages API requires', async () => {
    let body: Record<string, unknown> = {};
    server.use(
      http.post(MESSAGES_URL, async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(message([{ type: 'text', text: 'ok' }]));
      }),
    );
    await createProvider({ type: 'anthropic', apiKey: API_KEY }).generate({
      model: 'claude-test',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(body.max_tokens).toBe(1024);
  });
});
