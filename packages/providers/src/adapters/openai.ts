// OpenAI, OpenRouter and any OpenAI-compatible endpoint (Ollama, LM Studio, Groq, …) share the
// Chat Completions API, so one adapter serves all three.
import OpenAI from 'openai';
import { withDeadline } from '../deadline';
import { ProviderError, toProviderError } from '../errors';
import {
  DEFAULT_MAX_TOKENS,
  type FinishReason,
  type GenerateRequest,
  type GenerateResult,
  type ModelInfo,
  type ProviderAdapter,
  type ProviderConfig,
} from '../types';

export const OPENAI_BASE_URL = 'https://api.openai.com/v1';
export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';
const JSON_INSTRUCTION = 'Respond with a single valid JSON object and nothing else.';

const FINISH: Record<string, FinishReason> = {
  stop: 'stop',
  length: 'length',
  content_filter: 'content_filter',
};

export function createOpenAiAdapter(config: ProviderConfig): ProviderAdapter {
  if (config.type === 'openai_compatible' && !config.baseUrl) {
    throw new ProviderError('invalid_request', 'A base URL is required for OpenAI-compatible endpoints');
  }
  const baseURL =
    config.type === 'openrouter'
      ? (config.baseUrl ?? OPENROUTER_BASE_URL)
      : config.type === 'openai_compatible'
        ? (config.baseUrl ?? undefined)
        : OPENAI_BASE_URL; // explicit, so OPENAI_BASE_URL in the environment can never redirect calls
  const client = new OpenAI({
    // Local OpenAI-compatible servers often ignore the key, but the SDK requires a value.
    apiKey: config.apiKey || 'not-required',
    baseURL,
    // Retries and timeouts are owned by TriggerX (deadline here, retry policy in the run engine).
    maxRetries: 0,
    timeout: 10 * 60_000,
    defaultHeaders: config.type === 'openrouter' ? { 'X-Title': 'TriggerX' } : undefined,
    ...(config.fetch && config.type !== 'openai' ? { fetch: config.fetch } : {}),
  });
  // The official API uses max_completion_tokens; compatible servers still expect max_tokens.
  const tokenField = config.type === 'openai' ? 'max_completion_tokens' : 'max_tokens';

  const listModels = (options: { signal?: AbortSignal; timeoutMs?: number } = {}) =>
    withDeadline(
      options.timeoutMs ?? config.timeoutMs,
      options.signal,
      async (signal): Promise<ModelInfo[]> => {
        const page = await client.models.list({ signal });
        return page.data
          .map((model) => ({ id: model.id, name: model.id }))
          .sort((a, b) => a.id.localeCompare(b.id));
      },
      toProviderError,
    );

  return {
    type: config.type,

    generate(request: GenerateRequest): Promise<GenerateResult> {
      const format = request.responseFormat ?? { type: 'text' };
      const systemParts = [
        request.system,
        format.type === 'json' && !format.schema ? JSON_INSTRUCTION : undefined,
      ].filter((part): part is string => Boolean(part));
      const started = performance.now();
      return withDeadline(
        request.timeoutMs ?? config.timeoutMs,
        request.signal,
        async (signal) => {
          const completion = await client.chat.completions.create(
            {
              model: request.model,
              messages: [
                ...(systemParts.length
                  ? [{ role: 'system' as const, content: systemParts.join('\n\n') }]
                  : []),
                ...request.messages.map((m) => ({ role: m.role, content: m.content })),
              ],
              [tokenField]: request.maxTokens ?? DEFAULT_MAX_TOKENS,
              ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
              ...(request.topP !== undefined ? { top_p: request.topP } : {}),
              ...(request.stop?.length ? { stop: request.stop } : {}),
              ...(format.type === 'json'
                ? {
                    response_format: format.schema
                      ? {
                          type: 'json_schema',
                          json_schema: { name: format.name ?? 'response', schema: format.schema },
                        }
                      : { type: 'json_object' },
                  }
                : {}),
            } as OpenAI.Chat.ChatCompletionCreateParamsNonStreaming,
            { signal },
          );
          const choice = completion.choices[0];
          return {
            text: choice?.message.content ?? '',
            finishReason: FINISH[choice?.finish_reason ?? ''] ?? 'other',
            usage: {
              inputTokens: completion.usage?.prompt_tokens ?? null,
              outputTokens: completion.usage?.completion_tokens ?? null,
            },
            latencyMs: Math.round(performance.now() - started),
            model: completion.model || request.model,
            providerRequestId: completion.id ?? null,
          };
        },
        toProviderError,
      );
    },

    listModels,

    async testConnection(options = {}) {
      const started = performance.now();
      const models = await listModels(options);
      return { latencyMs: Math.round(performance.now() - started), modelCount: models.length };
    },
  };
}
