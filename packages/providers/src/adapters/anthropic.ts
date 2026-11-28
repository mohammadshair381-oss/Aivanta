import Anthropic from '@anthropic-ai/sdk';
import { withDeadline } from '../deadline';
import { toProviderError } from '../errors';
import {
  DEFAULT_MAX_TOKENS,
  type FinishReason,
  type GenerateRequest,
  type GenerateResult,
  type ModelInfo,
  type ProviderAdapter,
  type ProviderConfig,
} from '../types';

const JSON_INSTRUCTION = 'Respond with a single valid JSON object and nothing else.';
/** Structured output is obtained by forcing a call to this tool, whose input schema is the expected JSON. */
const RESPONSE_TOOL = 'respond';

const FINISH: Record<string, FinishReason> = {
  end_turn: 'stop',
  stop_sequence: 'stop',
  tool_use: 'stop',
  max_tokens: 'length',
  refusal: 'content_filter',
};

export const ANTHROPIC_BASE_URL = 'https://api.anthropic.com';

export function createAnthropicAdapter(config: ProviderConfig): ProviderAdapter {
  // The key and base URL are always explicit so the SDK never falls back to environment variables
  // or credential files.
  const client = new Anthropic({
    apiKey: config.apiKey ?? '',
    baseURL: ANTHROPIC_BASE_URL,
    maxRetries: 0,
    timeout: 10 * 60_000,
  });

  const listModels = (options: { signal?: AbortSignal; timeoutMs?: number } = {}) =>
    withDeadline(
      options.timeoutMs ?? config.timeoutMs,
      options.signal,
      async (signal): Promise<ModelInfo[]> => {
        const models: ModelInfo[] = [];
        for await (const model of client.models.list({ limit: 100 }, { signal })) {
          models.push({ id: model.id, name: model.display_name || model.id });
        }
        return models.sort((a, b) => a.id.localeCompare(b.id));
      },
      toProviderError,
    );

  return {
    type: 'anthropic',

    generate(request: GenerateRequest): Promise<GenerateResult> {
      const format = request.responseFormat ?? { type: 'text' };
      const forcedTool = format.type === 'json' && format.schema;
      const system = [request.system, format.type === 'json' && !format.schema ? JSON_INSTRUCTION : undefined]
        .filter((part): part is string => Boolean(part))
        .join('\n\n');
      const started = performance.now();
      return withDeadline(
        request.timeoutMs ?? config.timeoutMs,
        request.signal,
        async (signal) => {
          const message = await client.messages.create(
            {
              model: request.model,
              max_tokens: request.maxTokens ?? DEFAULT_MAX_TOKENS,
              messages: request.messages.map((m) => ({ role: m.role, content: m.content })),
              ...(system ? { system } : {}),
              ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
              ...(request.topP !== undefined ? { top_p: request.topP } : {}),
              ...(request.stop?.length ? { stop_sequences: request.stop } : {}),
              ...(forcedTool
                ? {
                    tools: [
                      {
                        name: RESPONSE_TOOL,
                        description: 'Return the final answer as structured data.',
                        input_schema: format.schema as Anthropic.Tool.InputSchema,
                      },
                    ],
                    tool_choice: { type: 'tool' as const, name: RESPONSE_TOOL },
                  }
                : {}),
            },
            { signal },
          );
          let text = message.content
            .filter((block): block is Anthropic.TextBlock => block.type === 'text')
            .map((block) => block.text)
            .join('');
          if (forcedTool) {
            const toolUse = message.content.find(
              (block): block is Anthropic.ToolUseBlock => block.type === 'tool_use',
            );
            text = toolUse ? JSON.stringify(toolUse.input) : text;
          }
          return {
            text,
            finishReason: FINISH[message.stop_reason ?? ''] ?? 'other',
            usage: {
              inputTokens: message.usage.input_tokens ?? null,
              outputTokens: message.usage.output_tokens ?? null,
            },
            latencyMs: Math.round(performance.now() - started),
            model: message.model || request.model,
            providerRequestId: message.id ?? null,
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
