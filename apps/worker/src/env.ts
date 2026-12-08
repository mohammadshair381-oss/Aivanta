import os from 'node:os';
import {
  artifactStorageEnvShape,
  checkArtifactStorageEnv,
  envHelpers,
  parseEnv,
  parseMasterKey,
} from '@aivanta/core';
import { z } from 'zod';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** The OpenCode server: on this machine (plain HTTP stays on loopback) or anywhere over HTTPS. */
const openCodeUrl = z
  .url()
  .refine(
    (value) => {
      const url = new URL(value);
      return url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname));
    },
    { message: 'must be http://127.0.0.1:<port> (the local container) or an https:// address' },
  )
  .transform((value) => value.replace(/\/+$/, ''));

const masterKey = z.string().refine(
  (value) => {
    try {
      parseMasterKey(value);
      return true;
    } catch {
      return false;
    }
  },
  {
    message: 'must look like "<keyId>:<base64 of 32 bytes>" (generate one with `pnpm secrets:generate-key`)',
  },
);

export const workerEnvSchema = z
  .object({
    NODE_ENV: envHelpers.nodeEnv(),
    LOG_LEVEL: envHelpers.logLevel(),
    LOG_PRETTY: envHelpers.boolean(false),
    MONGODB_URI: envHelpers.mongoUri(),
    // The default database name keeps the TriggerX name for compatibility (docs/REBRAND.md): existing development data lives there.
    MONGODB_DB_NAME: envHelpers.mongoDbName('triggerx_dev'),
    /** DNS servers for mongodb+srv:// lookups when the system's cannot be reached from Node (opt-in). */
    MONGODB_DNS_SERVERS: envHelpers.dnsServers(),
    MONGODB_MAX_POOL_SIZE: envHelpers.positiveInt(20),
    MONGODB_SERVER_SELECTION_TIMEOUT_MS: envHelpers.positiveInt(10_000),
    MONGODB_CONNECT_RETRIES: envHelpers.positiveInt(5),
    WORKER_ID: z
      .string()
      .regex(/^[A-Za-z0-9._-]{1,64}$/, 'must be 1-64 characters: letters, digits, ".", "_" or "-"')
      .optional(),
    WORKER_HEALTH_HOST: z.string().min(1).default('127.0.0.1'),
    WORKER_HEALTH_PORT: envHelpers.port(4100),
    HEARTBEAT_INTERVAL_MS: z.coerce.number().int().min(1_000).max(300_000).default(15_000),
    SHUTDOWN_GRACE_MS: envHelpers.positiveInt(30_000),
    SCHEDULER_ENABLED: envHelpers.boolean(true),
    SCHEDULER_TICK_MS: z.coerce.number().int().min(100).max(60_000).default(1_000),
    SCHEDULER_LEASE_MS: z.coerce.number().int().min(2_000).max(60_000).default(10_000),
    SCHEDULER_BATCH_SIZE: z.coerce.number().int().min(1).max(1_000).default(100),
    SCHEDULER_MISFIRE_GRACE_SECONDS: z.coerce.number().int().min(1).max(86_400).default(60),
    SCHEDULER_TRANSACTIONS: z.enum(['auto', 'on', 'off']).default('auto'),
    WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(256).default(4),
    JOB_LEASE_MS: z.coerce.number().int().min(2_000).max(600_000).default(30_000),
    JOB_POLL_MS: z.coerce.number().int().min(50).max(60_000).default(1_000),
    RECOVERY_INTERVAL_MS: z.coerce.number().int().min(100).max(600_000).default(5_000),
    RECONCILE_INTERVAL_MS: z.coerce.number().int().min(500).max(3_600_000).default(15_000),
    RETENTION_DAYS: z.coerce.number().int().min(1).max(3_650).default(30),
    RETENTION_INTERVAL_MS: z.coerce.number().int().min(10_000).max(86_400_000).default(3_600_000),
    MAX_CHAIN_DEPTH: z.coerce.number().int().min(1).max(50).default(5),
    /** Browser task runs at the same time on this worker (P9-05); 0 turns browser runs off here. */
    BROWSER_CONCURRENCY: z.coerce.number().int().min(0).max(16).default(2),
    /** "false" opens a visible Chromium window, for local development only (servers have no display). */
    BROWSER_HEADLESS: envHelpers.boolean(true),
    BROWSER_RECYCLE_AFTER_RUNS: z.coerce.number().int().min(1).max(10_000).default(50),
    BROWSER_MAX_HEAP_MB: z.coerce.number().int().min(64).max(8_192).default(512),
    /** Screenshots and HTML snapshots: the same store as the API (ARTIFACTS_STORE, ARTIFACTS_DIR, ARTIFACTS_S3_*). */
    ...artifactStorageEnvShape,
    /** Alert rule evaluation (P11-03): one worker at a time evaluates, under a lease. */
    ALERTS_ENABLED: envHelpers.boolean(true),
    ALERT_EVALUATION_INTERVAL_MS: z.coerce.number().int().min(5_000).max(3_600_000).default(60_000),
    /**
     * Agent tasks (ADR-039): the OpenCode server started by `pnpm opencode:start`. Unset: agent
     * tasks fail with a clear message on this worker. The password is OpenCode's server password
     * (HTTP Basic, user "opencode"); the workspace is the host folder mounted into its container,
     * which the worker reads to verify a task's result independently of the agent.
     */
    OPENCODE_URL: openCodeUrl.optional(),
    OPENCODE_SERVER_PASSWORD: z.string().min(16, 'must be at least 16 characters').optional(),
    OPENCODE_WORKSPACE_DIR: z.string().min(1).optional(),
    /**
     * The model agent tasks use (`<provider>/<model>`, the same value `pnpm opencode:start` checks):
     * every session is pinned to it (ADR-041). Unset: OpenCode's own default model.
     */
    OPENCODE_MODEL: z
      .string()
      .regex(/^[a-z0-9-]+\/\S+$/, 'must be <provider>/<model>, e.g. google/gemini-3.5-flash-lite')
      .optional(),
    /** Where OpenCode runs (ADR-040): natively on this machine (default), or in its Docker container. */
    OPENCODE_RUNTIME: z.enum(['native', 'docker']).default('native'),
    /** Docker runtime only: the workspace folder as the agent sees it inside the container. */
    OPENCODE_CONTAINER_WORKSPACE: z
      .string()
      .regex(/^\/[A-Za-z0-9._/-]*$/, 'must be an absolute Linux path, e.g. /workspace')
      .default('/workspace'),
    /** Bearer token for GET /metrics on the health port; without it /metrics relies on the localhost binding. */
    WORKER_METRICS_TOKEN: z.string().min(24, 'must be at least 24 characters').optional(),
    /** Same keys as apps/api: needed to decrypt stored provider API keys. The TRIGGERX_ prefix keeps the TriggerX name for compatibility (docs/REBRAND.md). */
    TRIGGERX_MASTER_KEY: masterKey.optional(),
    TRIGGERX_MASTER_KEY_PREVIOUS: z
      .string()
      .transform((value) =>
        value
          .split(',')
          .map((part) => part.trim())
          .filter(Boolean),
      )
      .pipe(z.array(masterKey))
      .default([]),
  })
  .superRefine((env, ctx) => {
    // Without the key the worker cannot use stored provider keys, secrets or browser sessions.
    if (env.NODE_ENV === 'production' && !env.TRIGGERX_MASTER_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['TRIGGERX_MASTER_KEY'],
        message: 'is required in production (the same value as apps/api)',
      });
    }
    checkArtifactStorageEnv(env, ctx);
    if (env.OPENCODE_URL) {
      for (const key of ['OPENCODE_SERVER_PASSWORD', 'OPENCODE_WORKSPACE_DIR'] as const) {
        if (!env[key])
          ctx.addIssue({ code: 'custom', path: [key], message: 'is required when OPENCODE_URL is set' });
      }
    }
  });

export type WorkerEnv = z.infer<typeof workerEnvSchema> & { WORKER_ID: string };

export function loadWorkerEnv(source: Record<string, string | undefined>): WorkerEnv {
  const env = parseEnv('apps/worker', workerEnvSchema, source);
  const fallbackId = `${os.hostname()}-${process.pid}`.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 64);
  return { ...env, WORKER_ID: env.WORKER_ID ?? fallbackId };
}
