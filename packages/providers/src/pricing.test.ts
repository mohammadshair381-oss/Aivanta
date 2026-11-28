import { describe, expect, it } from 'vitest';
import { DEFAULT_PRICING, estimateCostMicroUsd, findPrice, type ModelPrice } from './pricing';

const TABLE: ModelPrice[] = [
  { provider: 'openai', model: 'gpt-x*', inputUsdPerMTok: 2, outputUsdPerMTok: 8 },
  { provider: 'openai', model: 'gpt-x-mini*', inputUsdPerMTok: 0.25, outputUsdPerMTok: 1 },
  { provider: 'openai', model: 'gpt-x-mini-2026', inputUsdPerMTok: 0.2, outputUsdPerMTok: 0.8 },
];

describe('pricing', () => {
  it('prefers exact matches, then the longest prefix', () => {
    expect(findPrice(TABLE, 'openai', 'gpt-x-mini-2026')?.inputUsdPerMTok).toBe(0.2);
    expect(findPrice(TABLE, 'openai', 'gpt-x-mini-2027')?.inputUsdPerMTok).toBe(0.25);
    expect(findPrice(TABLE, 'openai', 'gpt-x-large')?.inputUsdPerMTok).toBe(2);
    expect(findPrice(TABLE, 'anthropic', 'gpt-x')).toBeNull();
  });

  it('computes integer micro-USD (1 USD per million tokens = 1 micro-USD per token)', () => {
    expect(estimateCostMicroUsd(TABLE, 'openai', 'gpt-x', { inputTokens: 1000, outputTokens: 500 })).toBe(
      6000,
    );
    // 0.25 * 3 + 1 * 1 = 1.75 → rounded to an integer.
    expect(estimateCostMicroUsd(TABLE, 'openai', 'gpt-x-mini', { inputTokens: 3, outputTokens: 1 })).toBe(2);
  });

  it('returns null, not 0, when the price or usage is unknown', () => {
    expect(estimateCostMicroUsd(TABLE, 'gemini', 'g', { inputTokens: 10, outputTokens: 10 })).toBeNull();
    expect(
      estimateCostMicroUsd(TABLE, 'openai', 'gpt-x', { inputTokens: null, outputTokens: 10 }),
    ).toBeNull();
  });

  it('ships a price for the mock provider so demos show costs', () => {
    expect(
      estimateCostMicroUsd(DEFAULT_PRICING, 'mock', 'mock-echo', { inputTokens: 10, outputTokens: 10 }),
    ).toBe(30);
  });
});
