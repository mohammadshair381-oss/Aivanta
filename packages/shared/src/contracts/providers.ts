import { z } from 'zod';
import { idSchema, isoDateTimeSchema, paginatedSchema } from './common';
import { type ProviderType, providerTypeSchema } from './enums';

export const PROVIDER_LABELS: Record<ProviderType, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  gemini: 'Google Gemini',
  openrouter: 'OpenRouter',
  openai_compatible: 'OpenAI-compatible',
  mock: 'Mock (testing)',
};

export const providerConnectionStatusSchema = z.enum(['ok', 'error', 'untested']);

/** Providers whose endpoint the user chooses (all others have a fixed, official endpoint). */
export const CUSTOM_ENDPOINT_PROVIDERS: readonly ProviderType[] = ['openai_compatible'];

/** Default generation parameters for a connection; `null` means "use the provider default". */
export const providerDefaultParamsSchema = z.object({
  temperature: z.number().min(0).max(2).nullable(),
  maxTokens: z.number().int().min(1).max(1_000_000).nullable(),
  topP: z.number().min(0).max(1).nullable(),
});
export type ProviderDefaultParams = z.infer<typeof providerDefaultParamsSchema>;
export const EMPTY_DEFAULT_PARAMS: ProviderDefaultParams = { temperature: null, maxTokens: null, topP: null };

/** Shared by every worker (Phase 8); `null` means no limit. */
export const providerLimitsSchema = z.object({
  maxConcurrent: z.number().int().min(1).max(1_000).nullable(),
  requestsPerMinute: z.number().int().min(1).max(100_000).nullable(),
});
export type ProviderLimits = z.infer<typeof providerLimitsSchema>;
export const NO_PROVIDER_LIMITS: ProviderLimits = { maxConcurrent: null, requestsPerMinute: null };

/** Workspace setting that allows provider endpoints on private or loopback addresses. */
export const ALLOW_PRIVATE_PROVIDERS_SETTING = 'allowPrivateNetworkProviders';

export const providerConnectionSchema = z.object({
  id: idSchema,
  name: z.string(),
  type: providerTypeSchema,
  baseUrl: z.string().nullable(),
  /** Masked key, e.g. "sk-…abcd". The full key is never returned. */
  keyPreview: z.string().nullable(),
  defaultModel: z.string().nullable(),
  defaultParams: providerDefaultParamsSchema,
  limits: providerLimitsSchema,
  enabled: z.boolean(),
  status: providerConnectionStatusSchema,
  lastTestedAt: isoDateTimeSchema.nullable(),
  lastError: z.string().nullable(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type ProviderConnection = z.infer<typeof providerConnectionSchema>;

export const providerConnectionListSchema = paginatedSchema(providerConnectionSchema);

/** Providers that do not need an API key (local endpoints and the mock provider). */
export const KEYLESS_PROVIDERS: readonly ProviderType[] = ['openai_compatible', 'mock'];

const nameSchema = z.string().trim().min(1, 'Name is required').max(80, 'Name must be at most 80 characters');
const baseUrlSchema = z
  .string()
  .trim()
  .max(500)
  .refine((v) => v === '' || /^https?:\/\/\S+$/i.test(v), 'Enter a valid http(s) URL');
const apiKeySchema = z.string().trim().max(500);
const modelIdSchema = z.string().trim().max(200);

export const createProviderConnectionSchema = z
  .object({
    name: nameSchema,
    type: providerTypeSchema,
    baseUrl: baseUrlSchema.optional(),
    apiKey: apiKeySchema.optional(),
    defaultModel: modelIdSchema.optional(),
    defaultParams: providerDefaultParamsSchema.partial().optional(),
    limits: providerLimitsSchema.partial().optional(),
    enabled: z.boolean().optional(),
  })
  .superRefine((value, ctx) => {
    const customEndpoint = CUSTOM_ENDPOINT_PROVIDERS.includes(value.type);
    if (customEndpoint && !value.baseUrl) {
      ctx.addIssue({
        code: 'custom',
        path: ['baseUrl'],
        message: 'Base URL is required for OpenAI-compatible endpoints',
      });
    }
    if (!customEndpoint && value.baseUrl) {
      ctx.addIssue({
        code: 'custom',
        path: ['baseUrl'],
        message: 'This provider uses its official endpoint; a base URL cannot be set',
      });
    }
    if (!KEYLESS_PROVIDERS.includes(value.type) && !value.apiKey) {
      ctx.addIssue({ code: 'custom', path: ['apiKey'], message: 'API key is required for this provider' });
    }
  });
export type CreateProviderConnection = z.infer<typeof createProviderConnectionSchema>;

/**
 * Partial update. The provider type cannot change. `apiKey` replaces the stored key when present;
 * omit it to keep the current key, or set `removeApiKey` (keyless providers only) to delete it.
 */
export const updateProviderConnectionSchema = z
  .object({
    name: nameSchema.optional(),
    baseUrl: baseUrlSchema.optional(),
    apiKey: apiKeySchema.min(1, 'Enter the new API key').optional(),
    removeApiKey: z.boolean().optional(),
    defaultModel: modelIdSchema.nullable().optional(),
    defaultParams: providerDefaultParamsSchema.partial().optional(),
    limits: providerLimitsSchema.partial().optional(),
    enabled: z.boolean().optional(),
  })
  .refine((value) => !(value.apiKey && value.removeApiKey), {
    path: ['removeApiKey'],
    message: 'Either replace the API key or remove it, not both',
  });
export type UpdateProviderConnection = z.infer<typeof updateProviderConnectionSchema>;

export const providerErrorCategorySchema = z.enum([
  'auth',
  'permission',
  'rate_limited',
  'quota_exceeded',
  'invalid_request',
  'content_filtered',
  'timeout',
  'provider_unavailable',
  'network',
  'unknown',
]);
export type ProviderErrorCategory = z.infer<typeof providerErrorCategorySchema>;

export const providerCallErrorSchema = z.object({
  category: providerErrorCategorySchema,
  message: z.string(),
  retryable: z.boolean(),
});
export type ProviderCallError = z.infer<typeof providerCallErrorSchema>;

/** Result of "test connection": always HTTP 200, with `ok` telling success from a provider error. */
export const providerTestResultSchema = z.object({
  ok: z.boolean(),
  latencyMs: z.number().int().nonnegative().nullable(),
  modelCount: z.number().int().nonnegative().nullable(),
  error: providerCallErrorSchema.nullable(),
  testedAt: isoDateTimeSchema,
  connection: providerConnectionSchema,
});
export type ProviderTestResult = z.infer<typeof providerTestResultSchema>;

export const providerModelSchema = z.object({ id: z.string(), name: z.string() });
export type ProviderModel = z.infer<typeof providerModelSchema>;

/** Models available to a connection, cached for an hour; manual model-ID entry is the fallback. */
export const providerModelsResponseSchema = z.object({
  models: z.array(providerModelSchema),
  fetchedAt: isoDateTimeSchema.nullable(),
  cached: z.boolean(),
  error: providerCallErrorSchema.nullable(),
});
export type ProviderModelsResponse = z.infer<typeof providerModelsResponseSchema>;

export const providerModelsQuerySchema = z.object({ refresh: z.stringbool().optional() });

// ── Pricing (Settings → Pricing) ─────────────────────────────────────────────────────────────

export const modelPriceSchema = z.object({
  provider: providerTypeSchema,
  /** Exact model ID, or a prefix ending in `*`. */
  model: z
    .string()
    .trim()
    .min(1, 'Model is required')
    .max(200)
    .regex(/^[^*]+\*?$/, 'Use an exact model ID or a prefix ending in *'),
  inputUsdPerMTok: z.number().min(0).max(100_000),
  outputUsdPerMTok: z.number().min(0).max(100_000),
});
export type ModelPrice = z.infer<typeof modelPriceSchema>;

export const pricingTableSchema = z.object({
  entries: z.array(modelPriceSchema),
  updatedAt: isoDateTimeSchema.nullable(),
});
export type PricingTable = z.infer<typeof pricingTableSchema>;

export const updatePricingTableSchema = z
  .object({ entries: z.array(modelPriceSchema).max(500) })
  .refine(
    (value) => new Set(value.entries.map((e) => `${e.provider}|${e.model}`)).size === value.entries.length,
    { path: ['entries'], message: 'Each provider and model pair may appear only once' },
  );
export type UpdatePricingTable = z.infer<typeof updatePricingTableSchema>;

/** Format integer micro-USD as an estimate label, e.g. 1234 → "≈ $0.001234". */
export function formatMicroUsd(value: number | null): string {
  if (value === null) return 'unknown';
  const usd = value / 1_000_000;
  const digits = usd >= 1 ? 2 : usd >= 0.01 ? 4 : 6;
  return `≈ $${usd.toFixed(digits)}`;
}
