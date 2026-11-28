import { z } from 'zod';
import { idSchema, isoDateTimeSchema, paginatedSchema, tagsSchema } from './common';
import { outputFormatSchema, providerTypeSchema } from './enums';

export const promptVariableSchema = z.object({
  name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
  type: z.enum(['string', 'number', 'boolean', 'json', 'enum']),
  required: z.boolean(),
  defaultValue: z.string().nullable(),
  description: z.string(),
});
export type PromptVariable = z.infer<typeof promptVariableSchema>;

export const promptSummarySchema = z.object({
  id: idSchema,
  name: z.string(),
  description: z.string(),
  tags: tagsSchema,
  latestVersion: z.number().int().min(1),
  connection: z.object({ id: idSchema, name: z.string(), type: providerTypeSchema }).nullable(),
  model: z.string().nullable(),
  outputFormat: outputFormatSchema,
  archived: z.boolean(),
  updatedAt: isoDateTimeSchema,
});
export type PromptSummary = z.infer<typeof promptSummarySchema>;

export const promptVersionSummarySchema = z.object({
  version: z.number().int().min(1),
  author: z.string(),
  note: z.string(),
  createdAt: isoDateTimeSchema,
});
export type PromptVersionSummary = z.infer<typeof promptVersionSummarySchema>;

export const promptDetailSchema = promptSummarySchema.extend({
  systemPrompt: z.string(),
  template: z.string(),
  variables: z.array(promptVariableSchema),
  temperature: z.number().min(0).max(2),
  maxTokens: z.number().int().positive(),
  versions: z.array(promptVersionSummarySchema),
});
export type PromptDetail = z.infer<typeof promptDetailSchema>;

export const promptListSchema = paginatedSchema(promptSummarySchema);
