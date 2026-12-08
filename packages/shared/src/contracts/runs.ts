import { z } from 'zod';
import { idSchema, isoDateTimeSchema, listQuerySchema, paginatedSchema } from './common';
import { errorCategorySchema, runStatusSchema, runTargetTypeSchema, triggerTypeSchema } from './enums';
import { artifactSchema, runStepSchema } from './browser';
import { workflowRunStepSchema } from './workflows';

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
    type: runTargetTypeSchema,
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
  /** Every attempt failed with a retryable error: the job is in the dead-letter state. */
  deadLettered: z.boolean(),
  /** A cancel was requested and the worker has not stopped yet. */
  cancelRequested: z.boolean(),
  /** When the next attempt starts (status retry_scheduled). */
  nextAttemptAt: isoDateTimeSchema.nullable(),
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
  /** This attempt re-executed the run after the previous worker was lost. */
  recovered: z.boolean(),
});
export type RunAttempt = z.infer<typeof runAttemptSchema>;

export const runOutputSchema = z.object({
  format: z.enum(['text', 'markdown', 'json']),
  text: z.string().nullable(),
  json: z.unknown().optional(),
});
export type RunOutput = z.infer<typeof runOutputSchema>;

export const runTimelineEntrySchema = z.object({
  status: runStatusSchema,
  at: isoDateTimeSchema,
  attempt: z.number().int().min(0),
  note: z.string().nullable(),
});
export type RunTimelineEntry = z.infer<typeof runTimelineEntrySchema>;

export const runDeliverySchema = z.object({
  id: idSchema,
  url: z.string(),
  status: z.enum(['pending', 'succeeded', 'failed']),
  attempts: z.array(
    z.object({
      at: isoDateTimeSchema,
      httpStatus: z.number().int().nullable(),
      error: z.string().nullable(),
      durationMs: z.number().int().nonnegative(),
    }),
  ),
});
export type RunDelivery = z.infer<typeof runDeliverySchema>;

export const runDetailSchema = runSummarySchema.extend({
  input: z.record(z.string(), z.unknown()),
  /** The system and user prompt as sent to the provider (removed by retention). */
  renderedPrompt: z.object({ system: z.string(), user: z.string() }).nullable(),
  output: runOutputSchema.nullable(),
  provider: z.string().nullable(),
  model: z.string().nullable(),
  attempts: z.array(runAttemptSchema),
  logs: z.array(runLogEntrySchema),
  timeline: z.array(runTimelineEntrySchema),
  deliveries: z.array(runDeliverySchema),
  parentRunId: idSchema.nullable(),
  /** Input and output were removed by retention; the summary remains. */
  payloadsPurged: z.boolean(),
  /** Browser task runs (Phase 9): one entry per executed step, and the files they saved. */
  steps: z.array(runStepSchema),
  artifacts: z.array(artifactSchema),
  /** Workflow runs (Phase 10): one entry per node execution, for the live graph overlay. */
  workflowSteps: z.array(workflowRunStepSchema),
});
export type RunDetail = z.infer<typeof runDetailSchema>;

export const runListSchema = paginatedSchema(runSummarySchema);

/** Server-sent event: a run changed (the client re-reads what it shows). */
export const runEventSchema = z.object({
  id: idSchema,
  status: runStatusSchema,
  updatedAt: isoDateTimeSchema,
});
export type RunEvent = z.infer<typeof runEventSchema>;

export const runListQuerySchema = listQuerySchema.extend({
  status: runStatusSchema.optional(),
  deadLettered: z.enum(['true', 'false']).optional(),
  triggerId: idSchema.optional(),
  targetType: runTargetTypeSchema.optional(),
});
export type RunListQuery = z.infer<typeof runListQuerySchema>;
