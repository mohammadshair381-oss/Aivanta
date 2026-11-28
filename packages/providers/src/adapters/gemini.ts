import { GoogleGenAI } from '@google/genai';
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

export const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/';
const BLOCKED_FINISH = new Set([
  'SAFETY',
  'RECITATION',
  'BLOCKLIST',
  'PROHIBITED_CONTENT',
  'SPII',
  'IMAGE_SAFETY',
]);
const FINISH: Record<string, FinishReason> = { STOP: 'stop', MAX_TOKENS: 'length' };

export function createGeminiAdapter(config: ProviderConfig): ProviderAdapter {
  // Explicit key, endpoint and API flavour, so environment variables can never change where calls go.
  const ai = new GoogleGenAI({
    apiKey: config.apiKey ?? '',
    vertexai: false,
    httpOptions: { baseUrl: GEMINI_BASE_URL },
  });

  const listModels = (options: { signal?: AbortSignal; timeoutMs?: number } = {}) =>
    withDeadline(
      options.timeoutMs ?? config.timeoutMs,
      options.signal,
      async (signal): Promise<ModelInfo[]> => {
        const models: ModelInfo[] = [];
        const pager = await ai.models.list({ config: { pageSize: 100, abortSignal: signal } });
        for await (const model of pager) {
          const actions = (model as { supportedActions?: string[] }).supportedActions;
          if (actions && !actions.includes('generateContent')) continue;
          const id = (model.name ?? '').replace(/^models\//, '');
          if (id) models.push({ id, name: model.displayName || id });
        }
        return models.sort((a, b) => a.id.localeCompare(b.id));
      },
      toProviderError,
    );

  return {
    type: 'gemini',

    generate(request: GenerateRequest): Promise<GenerateResult> {
      const format = request.responseFormat ?? { type: 'text' };
      const started = performance.now();
      return withDeadline(
        request.timeoutMs ?? config.timeoutMs,
        request.signal,
        async (signal) => {
          const response = await ai.models.generateContent({
            model: request.model,
            contents: request.messages.map((m) => ({
              role: m.role === 'assistant' ? 'model' : 'user',
              parts: [{ text: m.content }],
            })),
            config: {
              abortSignal: signal,
              maxOutputTokens: request.maxTokens ?? DEFAULT_MAX_TOKENS,
              ...(request.system ? { systemInstruction: request.system } : {}),
              ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
              ...(request.topP !== undefined ? { topP: request.topP } : {}),
              ...(request.stop?.length ? { stopSequences: request.stop } : {}),
              ...(format.type === 'json'
                ? {
                    responseMimeType: 'application/json',
                    ...(format.schema ? { responseJsonSchema: format.schema } : {}),
                  }
                : {}),
            },
          });
          const blockReason = response.promptFeedback?.blockReason;
          if (blockReason)
            throw new ProviderError('content_filtered', `The provider blocked the prompt (${blockReason}).`);
          const candidate = response.candidates?.[0];
          const finish = String(candidate?.finishReason ?? '');
          const text = response.text ?? '';
          if (BLOCKED_FINISH.has(finish) && !text) {
            throw new ProviderError('content_filtered', `The provider blocked the response (${finish}).`);
          }
          return {
            text,
            finishReason: BLOCKED_FINISH.has(finish) ? 'content_filter' : (FINISH[finish] ?? 'other'),
            usage: {
              inputTokens: response.usageMetadata?.promptTokenCount ?? null,
              outputTokens: response.usageMetadata?.candidatesTokenCount ?? null,
            },
            latencyMs: Math.round(performance.now() - started),
            model: response.modelVersion || request.model,
            providerRequestId: response.responseId ?? null,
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
