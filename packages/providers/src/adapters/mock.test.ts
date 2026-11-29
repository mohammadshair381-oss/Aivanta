import { describe, expect, it } from 'vitest';
import { ProviderError } from '../errors';
import { createProvider } from '../factory';
import { estimateTokens, sampleFromSchema } from './mock';

const ask = (content: string) => [{ role: 'user' as const, content }];

describe('Mock adapter', () => {
  it('mock-sleep-<seconds> waits that long and can be aborted (timeouts)', async () => {
    const adapter = createProvider({ type: 'mock' });
    const controller = new AbortController();
    const started = Date.now();
    setTimeout(() => controller.abort(new Error('stop')), 100);
    await expect(
      adapter.generate({ model: 'mock-sleep-30', messages: ask('x'), signal: controller.signal }),
    ).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(2_000);
    const quick = await adapter.generate({ model: 'mock-sleep-1', messages: ask('y') });
    expect(quick.text).toBe('Mock response: y');
    expect(quick.latencyMs).toBeGreaterThanOrEqual(900);
  });

  it('echoes the last user message deterministically with usage', async () => {
    const adapter = createProvider({ type: 'mock' });
    const a = await adapter.generate({ model: 'mock-echo', messages: ask('ping') });
    const b = await adapter.generate({ model: 'mock-echo', messages: ask('ping') });
    expect(a.text).toBe('Mock response: ping');
    expect(b.text).toBe(a.text);
    expect(a.usage.inputTokens).toBe(estimateTokens('\nping'));
    expect(a.usage.outputTokens).toBe(estimateTokens(a.text));
    expect(a.finishReason).toBe('stop');
    expect(a.providerRequestId).not.toBe(b.providerRequestId);
  });

  it('returns JSON shaped by the requested schema', async () => {
    const result = await createProvider({ type: 'mock' }).generate({
      model: 'mock-json',
      messages: ask('x'),
      responseFormat: {
        type: 'json',
        schema: {
          type: 'object',
          properties: {
            city: { type: 'string' },
            count: { type: 'integer', minimum: 3 },
            tags: { type: 'array', items: { type: 'string', enum: ['a', 'b'] } },
            ok: { type: 'boolean' },
          },
        },
      },
    });
    expect(JSON.parse(result.text)).toEqual({ city: 'sample', count: 3, tags: ['a'], ok: true });
  });

  it('simulates each error category by model name', async () => {
    const adapter = createProvider({ type: 'mock' });
    const error = (await adapter
      .generate({ model: 'mock-error-rate_limited', messages: ask('x') })
      .catch((e: unknown) => e)) as ProviderError;
    expect(error).toBeInstanceOf(ProviderError);
    expect(error.category).toBe('rate_limited');
    expect(error.retryAfterMs).toBe(1000);
    const auth = (await adapter
      .generate({ model: 'mock-error-auth', messages: ask('x') })
      .catch((e: unknown) => e)) as ProviderError;
    expect(auth.category).toBe('auth');
    expect(auth.retryable).toBe(false);
  });

  it('applies configurable latency and honours the timeout', async () => {
    const slow = createProvider({ type: 'mock', mock: { latencyMs: 40 } });
    const result = await slow.generate({ model: 'mock-echo', messages: ask('x') });
    expect(result.latencyMs).toBeGreaterThanOrEqual(35);
    const error = (await slow
      .generate({ model: 'mock-echo', messages: ask('x'), timeoutMs: 10 })
      .catch((e: unknown) => e)) as ProviderError;
    expect(error.category).toBe('timeout');
  });

  it('passes caller aborts through', async () => {
    const controller = new AbortController();
    const promise = createProvider({ type: 'mock', mock: { latencyMs: 1_000 } }).generate({
      model: 'mock-echo',
      messages: ask('x'),
      signal: controller.signal,
    });
    controller.abort();
    const error = await promise.catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(ProviderError);
  });

  it('fails a deterministic share of calls at the configured failure rate', async () => {
    const adapter = createProvider({
      type: 'mock',
      mock: { failureRate: 0.3, failureCategory: 'provider_unavailable' },
    });
    const outcomes = await Promise.all(
      Array.from({ length: 200 }, (_, i) =>
        adapter.generate({ model: 'mock-echo', messages: ask(`request ${i}`) }).then(
          () => 'ok',
          (e: ProviderError) => e.category,
        ),
      ),
    );
    const failures = outcomes.filter((o) => o === 'provider_unavailable').length;
    expect(failures).toBeGreaterThan(30);
    expect(failures).toBeLessThan(90);
    // Same request, same outcome.
    const again = await adapter.generate({ model: 'mock-echo', messages: ask('request 0') }).then(
      () => 'ok',
      (e: ProviderError) => e.category,
    );
    expect(again).toBe(outcomes[0]);
  });

  it('truncates at maxTokens with finishReason length', async () => {
    const result = await createProvider({ type: 'mock' }).generate({
      model: 'mock-echo',
      messages: ask('a long message that will not fit'),
      maxTokens: 2,
    });
    expect(result.finishReason).toBe('length');
    expect(result.text).toHaveLength(8);
  });

  it('lists its models and passes a connection test', async () => {
    const adapter = createProvider({ type: 'mock' });
    expect((await adapter.listModels()).map((m) => m.id)).toContain('mock-echo');
    expect((await adapter.testConnection()).modelCount).toBeGreaterThan(0);
  });

  it('samples schema keywords', () => {
    expect(sampleFromSchema({ const: 5 })).toBe(5);
    expect(sampleFromSchema({ anyOf: [{ type: 'number' }, { type: 'string' }] })).toBe(1);
    expect(sampleFromSchema({ type: ['null', 'string'], format: 'date-time' })).toBe(
      '2026-01-01T00:00:00.000Z',
    );
    expect(sampleFromSchema({ properties: { a: { type: 'null' } } })).toEqual({ a: null });
    expect(sampleFromSchema({ type: 'string', default: 'd' })).toBe('d');
  });
});
