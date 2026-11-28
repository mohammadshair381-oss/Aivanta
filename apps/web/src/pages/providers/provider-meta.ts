import type { ProviderErrorCategory, ProviderType } from '@triggerx/shared';

/** Provider-specific copy for the connection form. */
export const PROVIDER_HELP: Record<ProviderType, { key: string; model: string }> = {
  openai: {
    key: 'Create a key under API keys in the OpenAI platform dashboard.',
    model: 'e.g. gpt-4.1-mini',
  },
  anthropic: {
    key: 'Create a key in the Anthropic Console under API keys.',
    model: 'e.g. claude-sonnet-5-5',
  },
  gemini: { key: 'Create a key in Google AI Studio.', model: 'e.g. gemini-2.5-flash' },
  openrouter: { key: 'Create a key in your OpenRouter account settings.', model: 'e.g. openai/gpt-4.1-mini' },
  openai_compatible: {
    key: 'Only if your server requires one (Ollama and LM Studio usually do not).',
    model: 'e.g. llama3.1',
  },
  mock: { key: '', model: 'mock-echo, mock-json, mock-slow or mock-error-<category>' },
};

export const ERROR_CATEGORY_LABELS: Record<ProviderErrorCategory, string> = {
  auth: 'Authentication failed',
  permission: 'Permission denied',
  rate_limited: 'Rate limited',
  quota_exceeded: 'Quota exceeded',
  invalid_request: 'Request rejected',
  content_filtered: 'Content blocked',
  timeout: 'Timed out',
  provider_unavailable: 'Provider unavailable',
  network: 'Network error',
  unknown: 'Unexpected error',
};
