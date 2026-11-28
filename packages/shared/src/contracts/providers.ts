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

export const providerConnectionSchema = z.object({
  id: idSchema,
  name: z.string(),
  type: providerTypeSchema,
  baseUrl: z.string().nullable(),
  /** Masked key, e.g. "sk-…abcd". The full key is never returned. */
  keyPreview: z.string().nullable(),
  defaultModel: z.string().nullable(),
  enabled: z.boolean(),
  status: providerConnectionStatusSchema,
  lastTestedAt: isoDateTimeSchema.nullable(),
  lastError: z.string().nullable(),
  createdAt: isoDateTimeSchema,
});
export type ProviderConnection = z.infer<typeof providerConnectionSchema>;

export const providerConnectionListSchema = paginatedSchema(providerConnectionSchema);

/** Providers that do not need an API key (local endpoints and the mock provider). */
const KEYLESS: readonly ProviderType[] = ['openai_compatible', 'mock'];

export const createProviderConnectionSchema = z
  .object({
    name: z.string().trim().min(1, 'Name is required').max(80, 'Name must be at most 80 characters'),
    type: providerTypeSchema,
    baseUrl: z
      .string()
      .trim()
      .refine((v) => v === '' || /^https?:\/\/\S+$/i.test(v), 'Enter a valid http(s) URL')
      .optional(),
    apiKey: z.string().trim().max(500).optional(),
    defaultModel: z.string().trim().max(120).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.type === 'openai_compatible' && !value.baseUrl) {
      ctx.addIssue({
        code: 'custom',
        path: ['baseUrl'],
        message: 'Base URL is required for OpenAI-compatible endpoints',
      });
    }
    if (!KEYLESS.includes(value.type) && !value.apiKey) {
      ctx.addIssue({ code: 'custom', path: ['apiKey'], message: 'API key is required for this provider' });
    }
  });
export type CreateProviderConnection = z.infer<typeof createProviderConnectionSchema>;
