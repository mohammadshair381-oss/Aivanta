// Normalized provider interface (P4-01). Every adapter speaks this shape, so callers never see
// provider-specific request or response formats.

export type ProviderType = 'openai' | 'anthropic' | 'gemini' | 'openrouter' | 'openai_compatible' | 'mock';

export interface ProviderConfig {
  type: ProviderType;
  /** Decrypted API key; never logged. Optional for OpenAI-compatible endpoints and the mock. */
  apiKey?: string | null;
  /** Only for openai_compatible (required) and openrouter (optional override). */
  baseUrl?: string | null;
  /** Default per-request timeout. */
  timeoutMs?: number;
  /**
   * HTTP client for custom endpoints (openai_compatible / openrouter overrides): the apps pass a
   * fetch that re-checks the address at connect time (P11-08).
   */
  fetch?: typeof fetch;
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export type ResponseFormat =
  | { type: 'text' }
  | {
      type: 'json';
      /** JSON Schema for the expected object (strongly recommended). */
      schema?: Record<string, unknown>;
      name?: string;
    };

export interface GenerateRequest {
  model: string;
  system?: string;
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  topP?: number;
  stop?: string[];
  responseFormat?: ResponseFormat;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export type FinishReason = 'stop' | 'length' | 'content_filter' | 'other';

export interface TokenUsage {
  inputTokens: number | null;
  outputTokens: number | null;
}

export interface GenerateResult {
  text: string;
  finishReason: FinishReason;
  usage: TokenUsage;
  latencyMs: number;
  /** The model the provider says it used (may differ from the requested alias). */
  model: string;
  providerRequestId: string | null;
}

export interface ModelInfo {
  id: string;
  name: string;
}

export interface ConnectionTestResult {
  latencyMs: number;
  /** Number of models visible to the key, when the provider reports it. */
  modelCount: number | null;
}

export interface ProviderAdapter {
  readonly type: ProviderType;
  generate(request: GenerateRequest): Promise<GenerateResult>;
  listModels(options?: { signal?: AbortSignal; timeoutMs?: number }): Promise<ModelInfo[]>;
  testConnection(options?: { signal?: AbortSignal; timeoutMs?: number }): Promise<ConnectionTestResult>;
}

export const DEFAULT_TIMEOUT_MS = 60_000;
export const DEFAULT_MAX_TOKENS = 1024;
