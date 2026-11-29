import { z } from 'zod';
import { idSchema, isoDateTimeSchema, listQuerySchema, paginatedSchema } from './common';
import { errorCategorySchema, runStatusSchema, targetTypeSchema, triggerTypeSchema } from './enums';

export const runErrorSchema = z.object({ category: errorCategorySchema, message: z.string() });
export type RunError = z.infer<typeof runErrorSchema>;

export const runSummarySchema = z.object({
  id: idSchema,
  status: runStatusSchema,
  trigger: z.object({ id: idSchema, name: z.string(), type: triggerTypeSchema }).nullable(),
  /** How the run was started: a trigger firing (by type) or "Run now". */
  source: triggerTypeSchema,
  /** `version` is the target version the run uses (null until it is resolved). */
  target: z.object({
    type: targetTypeSchema,
    id: idSchema,
    name: z.string(),
    version: z.number().int().nullable(),
  }),
  /** 0 for a direct firing; +1 for each event/chain hop (the engine enforces a maximum). */
  chainDepth: z.number().int().min(0),
  attempt: z.number().int().min(0),
  maxAttempts: z.number().int().min(1),
  createdAt: isoDateTimeSchema,
  startedAt: isoDateTimeSchema.nullable(),
  finishedAt: isoDateTimeSchema.nullable(),
  durationMs: z.number().int().nonnegative().nullable(),
  inputTokens: z.number().int().nonnegative().nullable(),
  outputTokens: z.number().int().nonnegative().nullable(),
  /** Estimated cost in micro-USD; null when pricing is unknown. */
  costMicroUsd: z.number().int().nonnegative().nullable(),
  error: runErrorSchema.nullable(),
});
export type RunSummary = z.infer<typeof runSummarySchema>;

export const runLogEntrySchema = z.object({
  at: isoDateTimeSchema,
  level: z.enum(['debug', 'info', 'warn', 'error']),
  message: z.string(),
  data: z.record(z.string(), z.unknown()).optional(),
});
export type RunLogEntry = z.infer<typeof runLogEntrySchema>;

export const runAttemptSchema = z.object({
  number: z.number().int().min(1),
  status: runStatusSchema,
  startedAt: isoDateTimeSchema,
  finishedAt: isoDateTimeSchema.nullable(),
  durationMs: z.number().int().nonnegative().nullable(),
  workerId: z.string().nullable(),
  error: runErrorSchema.nullable(),
});
export type RunAttempt = z.infer<typeof runAttemptSchema>;

export const runOutputSchema = z.object({
  format: z.enum(['text', 'markdown', 'json']),
  text: z.string().nullable(),
  json: z.unknown().optional(),
});
export type RunOutput = z.infer<typeof runOutputSchema>;

export const runDetailSchema = runSummarySchema.extend({
  input: z.record(z.string(), z.unknown()),
  renderedPrompt: z.string().nullable(),
  output: runOutputSchema.nullable(),
  provider: z.string().nullable(),
  model: z.string().nullable(),
  attempts: z.array(runAttemptSchema),
  logs: z.array(runLogEntrySchema),
});
export type RunDetail = z.infer<typeof runDetailSchema>;

export const runListSchema = paginatedSchema(runSummarySchema);

export const runListQuerySchema = listQuerySchema.extend({
  status: runStatusSchema.optional(),
  triggerId: idSchema.optional(),
});
export type RunListQuery = z.infer<typeof runListQuerySchema>;
