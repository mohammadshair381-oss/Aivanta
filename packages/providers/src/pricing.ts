// Cost estimation (P4-08). Prices are entered per million tokens in USD, which makes the unit
// convenient: 1 USD per million tokens equals exactly 1 micro-USD per token. Costs are integers in
// micro-USD and always an *estimate*; when no price is known the cost is null, never 0.
import type { ProviderType, TokenUsage } from './types';

export interface ModelPrice {
  provider: ProviderType;
  /** Exact model ID, or a prefix ending in `*` (e.g. `gpt-5*`). */
  model: string;
  inputUsdPerMTok: number;
  outputUsdPerMTok: number;
}

/**
 * Shipped defaults cover only the Mock provider: real provider prices change often, so admins
 * enter them in Settings → Pricing rather than trusting a stale built-in table.
 */
export const DEFAULT_PRICING: ModelPrice[] = [
  { provider: 'mock', model: 'mock-*', inputUsdPerMTok: 1, outputUsdPerMTok: 2 },
];

/** Find the most specific price: an exact match wins, then the longest matching prefix. */
export function findPrice(
  table: readonly ModelPrice[],
  provider: ProviderType,
  model: string,
): ModelPrice | null {
  let best: ModelPrice | null = null;
  let bestScore = -1;
  for (const entry of table) {
    if (entry.provider !== provider) continue;
    let score = -1;
    if (entry.model === model) score = Number.MAX_SAFE_INTEGER;
    else if (entry.model.endsWith('*') && model.startsWith(entry.model.slice(0, -1)))
      score = entry.model.length;
    if (score > bestScore) {
      best = entry;
      bestScore = score;
    }
  }
  return best;
}

/** Estimated cost in integer micro-USD, or null when the price or the token counts are unknown. */
export function estimateCostMicroUsd(
  table: readonly ModelPrice[],
  provider: ProviderType,
  model: string,
  usage: TokenUsage,
): number | null {
  const price = findPrice(table, provider, model);
  if (!price || usage.inputTokens === null || usage.outputTokens === null) return null;
  return Math.round(usage.inputTokens * price.inputUsdPerMTok + usage.outputTokens * price.outputUsdPerMTok);
}
