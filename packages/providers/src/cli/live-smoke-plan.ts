// Decides what the opt-in live smoke test (P4-12) would call. Kept separate from the executable so
// the safety rules — explicit flag, user-provided keys, nothing by default — are unit-tested.
import type { ProviderType } from '../types';

export const LIVE_SMOKE_FLAG = '--i-understand-this-calls-real-providers';

export interface LiveSmokeTarget {
  type: ProviderType;
  label: string;
  apiKey: string | null;
  baseUrl: string | null;
  model: string;
}

export type LiveSmokePlan = { ok: true; targets: LiveSmokeTarget[] } | { ok: false; reason: string };

/** Env variables the script reads (all optional; a provider is skipped when its key is missing). */
export const LIVE_SMOKE_ENV = {
  openai: { key: 'SMOKE_OPENAI_API_KEY', model: 'SMOKE_OPENAI_MODEL' },
  anthropic: { key: 'SMOKE_ANTHROPIC_API_KEY', model: 'SMOKE_ANTHROPIC_MODEL' },
  gemini: { key: 'SMOKE_GEMINI_API_KEY', model: 'SMOKE_GEMINI_MODEL' },
  openrouter: { key: 'SMOKE_OPENROUTER_API_KEY', model: 'SMOKE_OPENROUTER_MODEL' },
  openai_compatible: {
    key: 'SMOKE_COMPATIBLE_API_KEY',
    model: 'SMOKE_COMPATIBLE_MODEL',
    baseUrl: 'SMOKE_COMPATIBLE_BASE_URL',
  },
} as const;

const LABELS: Record<keyof typeof LIVE_SMOKE_ENV, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  gemini: 'Google Gemini',
  openrouter: 'OpenRouter',
  openai_compatible: 'OpenAI-compatible',
};

export function planLiveSmoke(
  argv: readonly string[],
  env: Record<string, string | undefined>,
): LiveSmokePlan {
  if (!argv.includes(LIVE_SMOKE_FLAG)) {
    return {
      ok: false,
      reason:
        `The live smoke test calls real AI providers with your keys and may cost money.\n` +
        `It only runs with the flag ${LIVE_SMOKE_FLAG} and keys you provide in SMOKE_* variables.`,
    };
  }
  const targets: LiveSmokeTarget[] = [];
  for (const [type, names] of Object.entries(LIVE_SMOKE_ENV) as Array<
    [keyof typeof LIVE_SMOKE_ENV, (typeof LIVE_SMOKE_ENV)[keyof typeof LIVE_SMOKE_ENV]]
  >) {
    const apiKey = env[names.key]?.trim() || null;
    const model = env[names.model]?.trim() || '';
    const baseUrl = 'baseUrl' in names ? env[names.baseUrl]?.trim() || null : null;
    const configured = type === 'openai_compatible' ? Boolean(baseUrl) : Boolean(apiKey);
    if (!configured) continue;
    if (!model) return { ok: false, reason: `Set ${names.model} to the model to call for ${LABELS[type]}.` };
    targets.push({ type, label: LABELS[type], apiKey, baseUrl, model });
  }
  if (targets.length === 0) {
    return {
      ok: false,
      reason: `No provider configured. Set at least one of: ${Object.values(LIVE_SMOKE_ENV)
        .map((names) => ('baseUrl' in names ? names.baseUrl : names.key))
        .join(', ')}.`,
    };
  }
  return { ok: true, targets };
}
