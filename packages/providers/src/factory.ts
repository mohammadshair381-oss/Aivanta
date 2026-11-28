import { createAnthropicAdapter } from './adapters/anthropic';
import { createGeminiAdapter } from './adapters/gemini';
import { createMockAdapter, type MockOptions } from './adapters/mock';
import { createOpenAiAdapter } from './adapters/openai';
import { ProviderError } from './errors';
import type { ProviderAdapter, ProviderConfig, ProviderType } from './types';

const KEY_REQUIRED: ReadonlySet<ProviderType> = new Set(['openai', 'anthropic', 'gemini', 'openrouter']);

/** Create the adapter for a provider connection. The config carries the decrypted key. */
export function createProvider(config: ProviderConfig & { mock?: MockOptions }): ProviderAdapter {
  // Without an explicit key the SDKs would silently fall back to environment variables.
  if (KEY_REQUIRED.has(config.type) && !config.apiKey) {
    throw new ProviderError('auth', 'An API key is required for this provider.');
  }
  switch (config.type) {
    case 'openai':
    case 'openrouter':
    case 'openai_compatible':
      return createOpenAiAdapter(config);
    case 'anthropic':
      return createAnthropicAdapter(config);
    case 'gemini':
      return createGeminiAdapter(config);
    case 'mock':
      return createMockAdapter(config);
  }
}
