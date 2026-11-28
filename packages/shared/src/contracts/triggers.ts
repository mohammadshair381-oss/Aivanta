import { z } from 'zod';
import { idSchema, isoDateTimeSchema, paginatedSchema, tagsSchema } from './common';
import { runStatusSchema, targetTypeSchema, triggerTypeSchema } from './enums';
import { runSummarySchema } from './runs';

export const concurrencyPolicySchema = z.enum(['allow', 'skip_if_running', 'queue']);
export type ConcurrencyPolicy = z.infer<typeof concurrencyPolicySchema>;

export const scheduleKindSchema = z.enum(['cron', 'interval', 'once']);

export const scheduleConfigSchema = z.object({
  kind: scheduleKindSchema,
  cron: z.string().nullable(),
  intervalSeconds: z.number().int().positive().nullable(),
  runAt: isoDateTimeSchema.nullable(),
  timezone: z.string().min(1),
});
export type ScheduleConfig = z.infer<typeof scheduleConfigSchema>;

export const triggerSummarySchema = z.object({
  id: idSchema,
  name: z.string(),
  description: z.string(),
  enabled: z.boolean(),
  type: triggerTypeSchema,
  target: z.object({ type: targetTypeSchema, id: idSchema, name: z.string() }),
  /** Human-readable schedule, e.g. "Every weekday at 09:00 (Europe/Berlin)". */
  scheduleDescription: z.string().nullable(),
  nextFireAt: isoDateTimeSchema.nullable(),
  lastFiredAt: isoDateTimeSchema.nullable(),
  lastRunStatus: runStatusSchema.nullable(),
  tags: tagsSchema,
  updatedAt: isoDateTimeSchema,
});
export type TriggerSummary = z.infer<typeof triggerSummarySchema>;

export const triggerDetailSchema = triggerSummarySchema.extend({
  schedule: scheduleConfigSchema.nullable(),
  webhookUrl: z.string().nullable(),
  inputMapping: z.record(z.string(), z.string()),
  retry: z.object({ maxAttempts: z.number().int().min(1).max(10), backoffSeconds: z.number().int().min(1) }),
  timeoutSeconds: z.number().int().positive(),
  concurrencyPolicy: concurrencyPolicySchema,
  recentRuns: z.array(runSummarySchema),
});
export type TriggerDetail = z.infer<typeof triggerDetailSchema>;

export const triggerListSchema = paginatedSchema(triggerSummarySchema);
