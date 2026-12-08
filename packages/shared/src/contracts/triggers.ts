import { z } from 'zod';
import { idSchema, isoDateTimeSchema, listQuerySchema, paginatedSchema, tagsSchema } from './common';
import { runStatusSchema, targetTypeSchema, triggerTypeSchema } from './enums';
import { runSummarySchema } from './runs';

// ── Policies ─────────────────────────────────────────────────────────────────────────────────

export const concurrencyPolicySchema = z.enum(['allow', 'skip_if_running', 'queue']);
export type ConcurrencyPolicy = z.infer<typeof concurrencyPolicySchema>;

export const retryPolicySchema = z
  .object({
    maxAttempts: z.number().int().min(1).max(10),
    backoff: z.enum(['fixed', 'exponential']),
    initialDelaySeconds: z.number().int().min(1).max(3_600),
    maxDelaySeconds: z.number().int().min(1).max(86_400),
  })
  .refine((r) => r.maxDelaySeconds >= r.initialDelaySeconds, {
    path: ['maxDelaySeconds'],
    message: 'The maximum delay must be at least the initial delay',
  });
export type RetryPolicy = z.infer<typeof retryPolicySchema>;

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxAttempts: 3,
  backoff: 'exponential',
  initialDelaySeconds: 30,
  maxDelaySeconds: 600,
};
export const DEFAULT_TIMEOUT_SECONDS = 300;

// ── Schedules ────────────────────────────────────────────────────────────────────────────────

export const scheduleKindSchema = z.enum(['cron', 'interval', 'once', 'weekly']);
export type ScheduleKind = z.infer<typeof scheduleKindSchema>;

const timezoneSchema = z.string().trim().min(1, 'Choose a timezone').max(64);
const boundsSchema = {
  startAt: isoDateTimeSchema.nullable(),
  endAt: isoDateTimeSchema.nullable(),
  maxRuns: z.number().int().min(1).max(1_000_000).nullable(),
};

/** What happens to slots missed while the scheduler was down (Phase 7). */
export const misfirePolicySchema = z.enum(['skip', 'fire_once', 'catch_up']);
export type MisfirePolicy = z.infer<typeof misfirePolicySchema>;
const schedulePolicySchema = {
  misfirePolicy: misfirePolicySchema.default('fire_once'),
  /** catch_up: at most this many missed slots are replayed. */
  catchUpLimit: z.number().int().min(1).max(100).default(10),
  /** Each slot becomes due 0–N seconds late, to spread load. */
  jitterSeconds: z.number().int().min(0).max(3_600).default(0),
};

/** One line of a weekly schedule: a time of day on some weekdays (1 = Monday … 7 = Sunday). */
export const weeklySlotSchema = z.object({
  weekdays: z
    .array(z.number().int().min(1).max(7))
    .min(1, 'Choose at least one day')
    .max(7)
    .refine((days) => new Set(days).size === days.length, 'Use each day at most once'),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Enter the time as HH:mm (24-hour)'),
  /** A paused slot stays in the schedule but does not fire. */
  enabled: z.boolean().default(true),
});
export type WeeklySlot = z.infer<typeof weeklySlotSchema>;

export const scheduleConfigSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('cron'),
    cron: z.string().trim().min(1).max(120),
    timezone: timezoneSchema,
    ...boundsSchema,
    ...schedulePolicySchema,
  }),
  z.object({
    kind: z.literal('interval'),
    intervalSeconds: z.number().int().min(1).max(31_536_000),
    timezone: timezoneSchema,
    ...boundsSchema,
    ...schedulePolicySchema,
  }),
  z.object({
    kind: z.literal('once'),
    runAt: isoDateTimeSchema,
    timezone: timezoneSchema,
    ...schedulePolicySchema,
  }),
  z.object({
    kind: z.literal('weekly'),
    slots: z.array(weeklySlotSchema).min(1, 'Add at least one day and time').max(50),
    timezone: timezoneSchema,
    ...boundsSchema,
    ...schedulePolicySchema,
  }),
]);
export type ScheduleConfig = z.infer<typeof scheduleConfigSchema>;

export const schedulePreviewRequestSchema = z.object({ schedule: scheduleConfigSchema });
export const schedulePreviewSchema = z.object({
  description: z.string(),
  nextFireTimes: z.array(isoDateTimeSchema),
  issues: z.array(z.object({ field: z.string(), message: z.string() })),
});
export type SchedulePreview = z.infer<typeof schedulePreviewSchema>;

// ── Type-specific configuration ──────────────────────────────────────────────────────────────

export const eventConditionSchema = z.enum(['success', 'failure', 'completion']);
export type EventCondition = z.infer<typeof eventConditionSchema>;
export const eventConfigSchema = z.object({ sourceTriggerId: idSchema, on: eventConditionSchema });
export type EventConfig = z.infer<typeof eventConfigSchema>;

export const webhookSettingsSchema = z.object({ requireSignature: z.boolean() });

/** What a target is, and which version of it runs. Browser tasks and workflows arrive in Phases 9–10. */
export const triggerTargetSchema = z
  .object({
    type: targetTypeSchema,
    id: idSchema,
    versionPolicy: z.enum(['latest', 'pinned']),
    version: z.number().int().min(1).nullable(),
  })
  .refine((t) => (t.versionPolicy === 'pinned') === (t.version !== null), {
    path: ['version'],
    message: 'Choose a version to pin, or use the latest version',
  });
export type TriggerTarget = z.infer<typeof triggerTargetSchema>;

export const mappingEntrySchema = z.discriminatedUnion('source', [
  z.object({ source: z.literal('static'), value: z.unknown() }),
  z.object({ source: z.literal('template'), template: z.string().max(5_000) }),
]);
export type MappingEntry = z.infer<typeof mappingEntrySchema>;
export const inputMappingSchema = z
  .record(
    z
      .string()
      .regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
      .max(64),
    mappingEntrySchema,
  )
  .refine((m) => Object.keys(m).length <= 100, 'At most 100 mapped variables');
export type InputMapping = z.infer<typeof inputMappingSchema>;

const headerNameSchema = z.string().regex(/^[A-Za-z0-9-]{1,64}$/, 'Header names use letters, digits and -');
export const outputActionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('store') }),
  z.object({
    type: z.literal('webhook'),
    url: z.string().trim().url('Enter a valid URL').max(2_000),
    headers: z
      .record(headerNameSchema, z.string().max(2_000))
      .refine((h) => Object.keys(h).length <= 20, 'At most 20 headers'),
    /** Rendered with {{ output }}, {{ run.* }} and {{ trigger.* }}; null sends the default JSON body. */
    bodyTemplate: z.string().max(20_000).nullable(),
  }),
  z.object({ type: z.literal('chain'), triggerId: idSchema }),
  /** Email the result (the SMTP server in Settings → Email); used by tasks (ADR-044). */
  z.object({
    type: z.literal('email'),
    to: z.array(z.string().trim().email().max(320)).min(1).max(10),
  }),
]);
export type OutputAction = z.infer<typeof outputActionSchema>;

// ── Writes ───────────────────────────────────────────────────────────────────────────────────

export const triggerInputSchema = z
  .object({
    name: z.string().trim().min(1, 'Name is required').max(100),
    description: z.string().trim().max(500).default(''),
    tags: tagsSchema.default([]),
    enabled: z.boolean().default(true),
    type: triggerTypeSchema,
    schedule: scheduleConfigSchema.nullable().default(null),
    event: eventConfigSchema.nullable().default(null),
    webhook: webhookSettingsSchema.nullable().default(null),
    target: triggerTargetSchema,
    inputMapping: inputMappingSchema.default({}),
    retry: retryPolicySchema.default(DEFAULT_RETRY_POLICY),
    timeoutSeconds: z.number().int().min(10).max(3_600).default(DEFAULT_TIMEOUT_SECONDS),
    concurrencyPolicy: concurrencyPolicySchema.default('allow'),
    outputActions: z
      .array(outputActionSchema)
      .max(5)
      .default([{ type: 'store' }]),
  })
  .superRefine((t, ctx) => {
    const need = (field: 'schedule' | 'event' | 'webhook', when: boolean) => {
      if (when && !t[field])
        ctx.addIssue({
          code: 'custom',
          path: [field],
          message: `${field} settings are required for this trigger type`,
        });
      if (!when && t[field])
        ctx.addIssue({
          code: 'custom',
          path: [field],
          message: `${field} settings only apply to ${field} triggers`,
        });
    };
    need('schedule', t.type === 'schedule');
    need('event', t.type === 'event');
    need('webhook', t.type === 'webhook');
  });
export type TriggerInput = z.input<typeof triggerInputSchema>;

export const setTriggerEnabledSchema = z.object({ enabled: z.boolean() });

export const runNowRequestSchema = z.object({
  /** Values that override the mapped inputs for this run only. */
  input: z.record(z.string(), z.unknown()).default({}),
  /** Repeat a request with the same key to get the same run back instead of a second one. */
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
});
export type RunNowRequest = z.input<typeof runNowRequestSchema>;

export const firingResultSchema = z.object({ run: runSummarySchema, duplicate: z.boolean() });
export type FiringResult = z.infer<typeof firingResultSchema>;

/** Body of the `202 Accepted` answer to an inbound webhook. */
export const webhookAcceptedSchema = z.object({
  runId: idSchema,
  status: runStatusSchema,
  duplicate: z.boolean(),
});
export type WebhookAccepted = z.infer<typeof webhookAcceptedSchema>;

export const webhookCredentialsSchema = z.object({
  url: z.string(),
  secret: z.string(),
  requireSignature: z.boolean(),
});
export type WebhookCredentials = z.infer<typeof webhookCredentialsSchema>;
export const rotateWebhookSchema = z.object({ part: z.enum(['url', 'secret']) });

// ── Read models ──────────────────────────────────────────────────────────────────────────────

export const triggerTargetRefSchema = z.object({
  type: targetTypeSchema,
  id: idSchema,
  name: z.string(),
  versionPolicy: z.enum(['latest', 'pinned']),
  version: z.number().int().nullable(),
});

export const triggerSummarySchema = z.object({
  id: idSchema,
  name: z.string(),
  description: z.string(),
  enabled: z.boolean(),
  type: triggerTypeSchema,
  target: triggerTargetRefSchema,
  /** Human-readable schedule, e.g. "At 09:00, Monday through Friday (Europe/Berlin)". */
  scheduleDescription: z.string().nullable(),
  /** For schedule triggers: once, weekly, interval or cron; null for the other types. */
  scheduleKind: scheduleKindSchema.nullable(),
  nextFireAt: isoDateTimeSchema.nullable(),
  lastFiredAt: isoDateTimeSchema.nullable(),
  lastRunStatus: runStatusSchema.nullable(),
  tags: tagsSchema,
  updatedAt: isoDateTimeSchema,
});
export type TriggerSummary = z.infer<typeof triggerSummarySchema>;

/** The scheduler's bookkeeping for a schedule trigger (P7-12). */
export const scheduleStateSchema = z.object({
  misfireCount: z.number().int().nonnegative(),
  lastMisfireAt: isoDateTimeSchema.nullable(),
  /** Set once a schedule has nothing left to fire (one-time done, end date, max runs). */
  completedAt: isoDateTimeSchema.nullable(),
  firedCount: z.number().int().nonnegative(),
  /** Why the last slot could not get a run, e.g. the prompt was archived. */
  lastError: z.object({ message: z.string(), at: isoDateTimeSchema, slot: isoDateTimeSchema }).nullable(),
});
export type ScheduleState = z.infer<typeof scheduleStateSchema>;

export const triggerDetailSchema = triggerSummarySchema.extend({
  schedule: scheduleConfigSchema.nullable(),
  scheduleState: scheduleStateSchema.nullable(),
  event: eventConfigSchema.extend({ sourceTriggerName: z.string().nullable() }).nullable(),
  webhook: z.object({ url: z.string(), requireSignature: z.boolean() }).nullable(),
  inputMapping: inputMappingSchema,
  retry: retryPolicySchema,
  timeoutSeconds: z.number().int().positive(),
  concurrencyPolicy: concurrencyPolicySchema,
  outputActions: z.array(outputActionSchema),
  recentRuns: z.array(runSummarySchema),
  createdAt: isoDateTimeSchema,
});
export type TriggerDetail = z.infer<typeof triggerDetailSchema>;

export const triggerListSchema = paginatedSchema(triggerSummarySchema);
export const triggerListQuerySchema = listQuerySchema.extend({
  type: triggerTypeSchema.optional(),
  enabled: z.enum(['true', 'false']).optional(),
});
export type TriggerListQuery = z.infer<typeof triggerListQuerySchema>;

// ── Scheduler (Phase 7) ──────────────────────────────────────────────────────────────────────

export const upcomingQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(31).default(7),
});

export const upcomingFireSchema = z.object({
  at: isoDateTimeSchema,
  triggerId: idSchema,
  triggerName: z.string(),
  targetName: z.string(),
  scheduleDescription: z.string(),
});
export type UpcomingFire = z.infer<typeof upcomingFireSchema>;

export const upcomingFiresSchema = z.object({
  from: isoDateTimeSchema,
  to: isoDateTimeSchema,
  items: z.array(upcomingFireSchema),
  /** True when the list was cut at the maximum number of entries. */
  truncated: z.boolean(),
});
export type UpcomingFires = z.infer<typeof upcomingFiresSchema>;

/** The scheduler's last published state (P7-11). `healthy` means it ticked recently. */
export const schedulerStatusSchema = z.object({
  healthy: z.boolean(),
  leaderId: z.string().nullable(),
  lastTickAt: isoDateTimeSchema.nullable(),
  lagMs: z.number().int().nonnegative().nullable(),
  runsCreated: z.number().int().nonnegative(),
  misfires: z.number().int().nonnegative(),
});
export type SchedulerStatus = z.infer<typeof schedulerStatusSchema>;
