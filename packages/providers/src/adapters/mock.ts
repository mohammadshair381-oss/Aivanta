// Deterministic provider for tests, demos and soak runs. Behaviour is chosen by model ID so it can
// be driven from the UI without extra settings:
//   mock-echo                 echoes the last user message (default)
//   mock-json                 returns a JSON object shaped by the requested JSON Schema
//   mock-slow                 like mock-echo, after `latencyMs` (default 2 s)
//   mock-sleep-<seconds>      like mock-echo, after that many seconds (1–120), to exercise timeouts
//   mock-error-<category>     fails with that normalized error category (e.g. mock-error-rate_limited)
// `mock` options on the config add latency and a deterministic failure rate to every call.
import { createHash } from 'node:crypto';
import { withDeadline } from '../deadline';
import {
  PROVIDER_ERROR_CATEGORIES,
  ProviderError,
  toProviderError,
  type ProviderErrorCategory,
} from '../errors';
import type { GenerateRequest, GenerateResult, ModelInfo, ProviderAdapter, ProviderConfig } from '../types';

export interface MockOptions {
  /** Delay applied to every call. */
  latencyMs?: number;
  /** Share of calls (0–1) that fail with `failureCategory`, chosen deterministically from the request. */
  failureRate?: number;
  failureCategory?: ProviderErrorCategory;
}

export const MOCK_MODELS: ModelInfo[] = [
  { id: 'mock-echo', name: 'Mock · echo' },
  { id: 'mock-json', name: 'Mock · JSON output' },
  { id: 'mock-slow', name: 'Mock · slow (2 s)' },
  { id: 'mock-error-rate_limited', name: 'Mock · always rate-limited' },
  { id: 'mock-error-auth', name: 'Mock · always unauthorized' },
];

const SLOW_DEFAULT_MS = 2_000;

/** Extra latency selected by the model ID. */
function modelLatencyMs(model: string): number {
  if (model === 'mock-slow') return SLOW_DEFAULT_MS;
  const seconds = /^mock-sleep-(\d+)$/.exec(model)?.[1];
  return seconds ? Math.min(120, Math.max(1, Number(seconds))) * 1_000 : 0;
}

/** Rough token estimate (≈4 characters per token) so usage and cost paths are exercised. */
export const estimateTokens = (text: string) => (text.length === 0 ? 0 : Math.ceil(text.length / 4));

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** Build a sample value that satisfies a (simple) JSON Schema. */
export function sampleFromSchema(schema: unknown, depth = 0): unknown {
  if (!schema || typeof schema !== 'object' || depth > 8) return null;
  const s = schema as Record<string, unknown>;
  if ('const' in s) return s.const;
  if (Array.isArray(s.enum) && s.enum.length) return s.enum[0];
  if (s.default !== undefined) return s.default;
  for (const key of ['anyOf', 'oneOf', 'allOf'] as const) {
    const options = s[key];
    if (Array.isArray(options) && options.length) return sampleFromSchema(options[0], depth + 1);
  }
  const type = Array.isArray(s.type) ? s.type.find((t) => t !== 'null') : s.type;
  switch (type) {
    case 'object': {
      const props = (s.properties ?? {}) as Record<string, unknown>;
      return Object.fromEntries(
        Object.entries(props).map(([key, value]) => [key, sampleFromSchema(value, depth + 1)]),
      );
    }
    case 'array': {
      const min = typeof s.minItems === 'number' ? s.minItems : 1;
      return Array.from({ length: Math.max(1, min) }, () => sampleFromSchema(s.items, depth + 1));
    }
    case 'string':
      return s.format === 'date-time' ? '2026-01-01T00:00:00.000Z' : 'sample';
    case 'integer':
    case 'number':
      return typeof s.minimum === 'number' ? s.minimum : 1;
    case 'boolean':
      return true;
    case 'null':
      return null;
    default:
      return 'properties' in s ? sampleFromSchema({ ...s, type: 'object' }, depth) : null;
  }
}

function deterministicFraction(request: GenerateRequest): number {
  const digest = createHash('sha256')
    .update(JSON.stringify([request.model, request.system ?? '', request.messages]))
    .digest();
  return digest.readUInt32BE(0) / 0x1_0000_0000;
}

export function createMockAdapter(config: ProviderConfig & { mock?: MockOptions }): ProviderAdapter {
  const options = config.mock ?? {};
  let sequence = 0;

  const failIfConfigured = (model: string, request?: GenerateRequest) => {
    const forced = /^mock-error-(.+)$/.exec(model)?.[1];
    if (forced) {
      const category = (PROVIDER_ERROR_CATEGORIES as readonly string[]).includes(forced)
        ? (forced as ProviderErrorCategory)
        : 'unknown';
      throw new ProviderError(category, `Mock provider simulated a ${category} error.`, {
        retryAfterMs: category === 'rate_limited' ? 1_000 : null,
      });
    }
    if (request && options.failureRate && deterministicFraction(request) < options.failureRate) {
      const category = options.failureCategory ?? 'provider_unavailable';
      throw new ProviderError(category, `Mock provider simulated a ${category} error.`);
    }
  };

  return {
    type: 'mock',

    generate(request: GenerateRequest): Promise<GenerateResult> {
      const started = performance.now();
      return withDeadline(
        request.timeoutMs ?? config.timeoutMs,
        request.signal,
        async (signal) => {
          const latency = (options.latencyMs ?? 0) + modelLatencyMs(request.model);
          if (latency > 0) await sleep(latency, signal);
          failIfConfigured(request.model, request);

          const lastUser = [...request.messages].reverse().find((m) => m.role === 'user')?.content ?? '';
          const format = request.responseFormat ?? { type: 'text' };
          let text: string;
          if (request.model === 'mock-json' || format.type === 'json') {
            const value =
              format.type === 'json' && format.schema ? sampleFromSchema(format.schema) : { echo: lastUser };
            text = JSON.stringify(value);
          } else {
            text = `Mock response: ${lastUser}`;
          }
          let finishReason: GenerateResult['finishReason'] = 'stop';
          const maxTokens = request.maxTokens;
          if (maxTokens !== undefined && estimateTokens(text) > maxTokens && format.type === 'text') {
            text = text.slice(0, maxTokens * 4);
            finishReason = 'length';
          }
          const promptText = [request.system ?? '', ...request.messages.map((m) => m.content)].join('\n');
          sequence += 1;
          return {
            text,
            finishReason,
            usage: { inputTokens: estimateTokens(promptText), outputTokens: estimateTokens(text) },
            latencyMs: Math.round(performance.now() - started),
            model: request.model,
            providerRequestId: `mock-${sequence}`,
          };
        },
        toProviderError,
      );
    },

    listModels(listOptions = {}) {
      return withDeadline(
        listOptions.timeoutMs ?? config.timeoutMs,
        listOptions.signal,
        async (signal) => {
          if (options.latencyMs) await sleep(options.latencyMs, signal);
          return MOCK_MODELS.map((model) => ({ ...model }));
        },
        toProviderError,
      );
    },

    async testConnection(testOptions = {}) {
      const started = performance.now();
      const models = await this.listModels(testOptions);
      return { latencyMs: Math.round(performance.now() - started), modelCount: models.length };
    },
  };
}
