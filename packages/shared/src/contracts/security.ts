// Phase 11 contracts: sessions, two-factor sign-in, API tokens, alerts and notifications, the audit
// log, and the monitoring dashboard.
import { z } from 'zod';
import { idSchema, isoDateTimeSchema, paginatedSchema } from './common';
import { providerTypeSchema, runStatusSchema } from './enums';

// ── Sessions and two-factor authentication (P11-07) ─────────────────────────────────────────

export const sessionInfoSchema = z.object({
  id: idSchema,
  current: z.boolean(),
  createdAt: isoDateTimeSchema,
  lastSeenAt: isoDateTimeSchema,
  ip: z.string().nullable(),
  userAgent: z.string().nullable(),
});
export type SessionInfo = z.infer<typeof sessionInfoSchema>;
export const sessionListSchema = z.object({ items: z.array(sessionInfoSchema) });

export const twoFactorStatusSchema = z.object({
  enabled: z.boolean(),
  enabledAt: isoDateTimeSchema.nullable(),
  recoveryCodesLeft: z.number().int().nonnegative(),
  /** An admin requires 2FA for every member of the workspace. */
  requiredByWorkspace: z.boolean(),
});
export type TwoFactorStatus = z.infer<typeof twoFactorStatusSchema>;

export const twoFactorSetupSchema = z.object({
  /** Base32 secret, for typing into an authenticator app. */
  secret: z.string(),
  otpauthUrl: z.string(),
});
export type TwoFactorSetup = z.infer<typeof twoFactorSetupSchema>;

const otpCode = z
  .string()
  .trim()
  .regex(/^\d{6}$/, 'Enter the 6-digit code from your app');
/** Confirm setup: the secret from the setup step and a code the app shows for it. */
export const enableTwoFactorSchema = z.object({
  secret: z
    .string()
    .trim()
    .regex(/^[A-Z2-7]{32}$/, 'Start the setup again'),
  code: otpCode,
});
export const regenerateRecoveryCodesSchema = z.object({ code: otpCode });
export const recoveryCodesSchema = z.object({ recoveryCodes: z.array(z.string()) });
export const disableTwoFactorSchema = z.object({
  password: z.string().min(1, 'Enter your password').max(256),
});

/** Second sign-in step: a code from the app, or one of the recovery codes. */
export const loginSecondFactorSchema = z.object({
  code: z.string().trim().min(6).max(20),
});

// ── API tokens (P11-06) ─────────────────────────────────────────────────────────────────────

export const apiTokenScopeSchema = z.enum(['read', 'write']);
export const apiTokenSchema = z.object({
  id: idSchema,
  name: z.string(),
  /** "tx_pat_ab12…": enough to recognise a token, never enough to use it. */
  prefix: z.string(),
  scopes: z.array(apiTokenScopeSchema),
  expiresAt: isoDateTimeSchema.nullable(),
  revokedAt: isoDateTimeSchema.nullable(),
  lastUsedAt: isoDateTimeSchema.nullable(),
  createdAt: isoDateTimeSchema,
});
export type ApiTokenInfo = z.infer<typeof apiTokenSchema>;
export const apiTokenListSchema = z.object({ items: z.array(apiTokenSchema) });
export const createApiTokenSchema = z.object({
  name: z.string().trim().min(1, 'Name the token').max(80),
  scopes: z.array(apiTokenScopeSchema).min(1, 'Choose at least one scope'),
  /** Null: never expires (not recommended). */
  expiresInDays: z.number().int().min(1).max(366).nullable(),
});
export type CreateApiToken = z.input<typeof createApiTokenSchema>;
export const createdApiTokenSchema = z.object({
  /** The full token, shown once. */
  token: z.string(),
  item: apiTokenSchema,
});

// ── Workspace security setting (P11-07) ─────────────────────────────────────────────────────

export const securitySettingsSchema = z.object({ require2fa: z.boolean() });
export type SecuritySettings = z.infer<typeof securitySettingsSchema>;
export const SECURITY_SETTINGS_KEY = 'security';

// ── Alerts and notifications (P11-03, P11-04) ───────────────────────────────────────────────

const minutes = z.number().int().min(1).max(10_080);
export const alertParamsSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('consecutive_failures'),
    count: z.number().int().min(1).max(100),
    triggerId: idSchema.nullable(),
  }),
  z.object({
    type: z.literal('failure_rate'),
    percent: z.number().min(1).max(100),
    windowMinutes: minutes,
    minRuns: z.number().int().min(1).max(10_000),
  }),
  z.object({ type: z.literal('worker_offline'), minutes: z.number().int().min(1).max(1_440) }),
  z.object({ type: z.literal('scheduler_lag'), seconds: z.number().int().min(1).max(3_600) }),
  z.object({
    type: z.literal('queue_backlog'),
    depth: z.number().int().min(1).max(1_000_000),
    oldestMinutes: z.number().int().min(1).max(1_440),
  }),
  z.object({
    type: z.literal('dead_letters'),
    count: z.number().int().min(1).max(10_000),
    windowMinutes: minutes,
  }),
  z.object({ type: z.literal('provider_auth_errors'), windowMinutes: minutes }),
  z.object({ type: z.literal('daily_cost'), budgetMicroUsd: z.number().int().min(1) }),
]);
export type AlertParams = z.infer<typeof alertParamsSchema>;
export type AlertType = AlertParams['type'];
export const ALERT_TYPES = alertParamsSchema.options.map((o) => o.shape.type.value);

export const saveAlertRuleSchema = z.object({
  name: z.string().trim().min(1, 'Name the alert').max(100),
  params: alertParamsSchema,
  channelIds: z.array(idSchema).max(10),
  enabled: z.boolean(),
});
export type SaveAlertRule = z.input<typeof saveAlertRuleSchema>;
export const alertRuleSchema = z.object({
  id: idSchema,
  name: z.string(),
  params: alertParamsSchema,
  channelIds: z.array(idSchema),
  enabled: z.boolean(),
  state: z.enum(['ok', 'firing']),
  lastValue: z.string().nullable(),
  lastEvaluatedAt: isoDateTimeSchema.nullable(),
  firedAt: isoDateTimeSchema.nullable(),
  resolvedAt: isoDateTimeSchema.nullable(),
});
export type AlertRule = z.infer<typeof alertRuleSchema>;
export const alertRuleListSchema = z.object({ items: z.array(alertRuleSchema) });

export const channelConfigSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('in_app') }),
  z.object({
    type: z.literal('webhook'),
    url: z
      .string()
      .trim()
      .max(2_000)
      .refine((v) => /^https?:\/\//i.test(v), 'Enter an http(s) URL'),
    /** Slack and Discord expect different JSON. */
    format: z.enum(['slack', 'discord', 'generic']),
  }),
  z.object({
    type: z.literal('email'),
    to: z.array(z.email()).min(1, 'Add a recipient').max(20),
  }),
]);
export const saveChannelSchema = z.object({
  name: z.string().trim().min(1, 'Name the channel').max(100),
  config: channelConfigSchema,
  enabled: z.boolean(),
});
export type SaveChannel = z.input<typeof saveChannelSchema>;
export const channelSchema = z.object({
  id: idSchema,
  name: z.string(),
  config: channelConfigSchema,
  enabled: z.boolean(),
  lastTest: z.object({ at: isoDateTimeSchema, ok: z.boolean(), error: z.string().nullable() }).nullable(),
});
export type Channel = z.infer<typeof channelSchema>;
export const channelListSchema = z.object({ items: z.array(channelSchema) });

export const notificationSchema = z.object({
  id: idSchema,
  kind: z.enum(['firing', 'resolved', 'test']),
  title: z.string(),
  message: z.string(),
  read: z.boolean(),
  createdAt: isoDateTimeSchema,
});
export type Notification = z.infer<typeof notificationSchema>;
export const notificationListSchema = z.object({
  items: z.array(notificationSchema),
  unread: z.number().int().nonnegative(),
});
export const markNotificationsReadSchema = z.object({
  ids: z.union([z.array(idSchema).max(200), z.literal('all')]),
});

// ── Audit log (P11-05) ──────────────────────────────────────────────────────────────────────

export const auditQuerySchema = z.object({
  actor: idSchema.optional(),
  action: z.string().trim().max(80).optional(),
  resource: z.string().trim().max(40).optional(),
  resourceId: z.string().trim().max(64).optional(),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});
export type AuditQueryInput = z.input<typeof auditQuerySchema>;
export const auditEventSchema = z.object({
  id: idSchema,
  at: isoDateTimeSchema,
  actor: z.object({ id: idSchema, name: z.string(), email: z.string() }).nullable(),
  action: z.string(),
  outcome: z.enum(['success', 'failure']),
  resource: z.string().nullable(),
  resourceId: z.string().nullable(),
  ip: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()),
});
export type AuditEvent = z.infer<typeof auditEventSchema>;
export const auditPageSchema = paginatedSchema(auditEventSchema);

// ── Monitoring dashboard (P11-01) ───────────────────────────────────────────────────────────

export const monitoringRangeSchema = z.enum(['1h', '24h', '7d', '30d']);
export type MonitoringRange = z.infer<typeof monitoringRangeSchema>;

const costRow = z.object({
  key: z.string(),
  label: z.string(),
  runs: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  costMicroUsd: z.number().int().nonnegative(),
});

export const monitoringOverviewSchema = z.object({
  range: monitoringRangeSchema,
  from: isoDateTimeSchema,
  to: isoDateTimeSchema,
  totals: z.object({
    runs: z.number().int().nonnegative(),
    succeeded: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    /** 0..1 over finished runs; null when nothing finished. */
    successRate: z.number().min(0).max(1).nullable(),
    p50DurationMs: z.number().nonnegative().nullable(),
    p95DurationMs: z.number().nonnegative().nullable(),
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    costMicroUsd: z.number().int().nonnegative(),
    /** Runs that ran again after a worker was lost (recovered attempts). */
    reExecutions: z.number().int().nonnegative(),
  }),
  series: z.array(
    z.object({
      at: isoDateTimeSchema,
      counts: z.record(runStatusSchema, z.number().int().nonnegative()),
    }),
  ),
  costByProvider: z.array(costRow.extend({ type: providerTypeSchema.nullable() })),
  costByModel: z.array(costRow),
  costByTrigger: z.array(costRow),
  topFailingTriggers: z.array(
    z.object({ triggerId: idSchema, name: z.string(), failed: z.number().int(), total: z.number().int() }),
  ),
  queue: z.object({
    depth: z.number().int().nonnegative(),
    running: z.number().int().nonnegative(),
    oldestAgeSeconds: z.number().nonnegative().nullable(),
    deadLettered: z.number().int().nonnegative(),
  }),
  workers: z.array(
    z.object({
      id: z.string(),
      status: z.enum(['online', 'stale', 'offline']),
      version: z.string(),
      hostname: z.string(),
      lastHeartbeatAt: isoDateTimeSchema,
      activeJobs: z.number().int().nonnegative(),
      rssMb: z.number().nonnegative(),
    }),
  ),
  scheduler: z.object({
    leaderId: z.string().nullable(),
    lastTickAt: isoDateTimeSchema.nullable(),
    lagMs: z.number().nonnegative().nullable(),
    healthy: z.boolean(),
  }),
});
export type MonitoringOverview = z.infer<typeof monitoringOverviewSchema>;
