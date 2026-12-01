import {
  artifactStorageEnvShape,
  checkArtifactStorageEnv,
  envHelpers,
  parseEnv,
  parseMasterKey,
} from '@aivanta/core';
import { z } from 'zod';

/** Validates a master key without ever echoing it in the error message. */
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

export const apiEnvSchema = z
  .object({
    NODE_ENV: envHelpers.nodeEnv(),
    API_HOST: z.string().min(1).default('127.0.0.1'),
    API_PORT: envHelpers.port(4000),
    /** Port chosen by the hosting platform (e.g. Render). Used when API_PORT is not set. */
    PORT: z.coerce.number().int().min(1).max(65_535).optional(),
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
    /** Apply migrations and indexes at startup. Defaults to on in development only. */
    DB_AUTO_MIGRATE: z.stringbool().optional(),
    WEB_ORIGINS: envHelpers.csvUrls('http://localhost:5173'),
    SHUTDOWN_TIMEOUT_MS: envHelpers.positiveInt(15_000),
    /** Sign out after this much inactivity. */
    SESSION_IDLE_TIMEOUT_MINUTES: envHelpers.positiveInt(60 * 24 * 3),
    /** Absolute session lifetime, regardless of activity. */
    SESSION_MAX_AGE_DAYS: envHelpers.positiveInt(14),
    /** Send cookies only over HTTPS. Defaults to on in production. */
    COOKIE_SECURE: z.stringbool().optional(),
    /** Number of reverse proxies in front of the API (0 = connect directly). */
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
    AUTH_RATE_LIMIT_PER_15_MIN: envHelpers.positiveInt(30),
    API_RATE_LIMIT_PER_MINUTE: envHelpers.positiveInt(600),
    LOGIN_MAX_FAILURES: envHelpers.positiveInt(5),
    LOGIN_LOCKOUT_MINUTES: envHelpers.positiveInt(15),
    /** Browser run screenshots and HTML snapshots: the same store as the worker (ARTIFACTS_STORE, ARTIFACTS_DIR, ARTIFACTS_S3_*). */
    ...artifactStorageEnvShape,
    /**
     * Current key for encrypting secrets at rest (AES-256-GCM). Required in production.
     * The TRIGGERX_ prefix keeps the TriggerX name for compatibility (docs/REBRAND.md): existing env files and deployments set it.
     */
    TRIGGERX_MASTER_KEY: masterKey.optional(),
    /** Older keys still needed to decrypt records not yet rotated (comma-separated). */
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
    /** Interactive provider calls (test connection, model listing) per IP per minute. */
    PROVIDER_CALL_RATE_LIMIT_PER_MINUTE: envHelpers.positiveInt(30),
    /** Public base URL of this API, used to build the webhook URLs shown to users. */
    PUBLIC_API_URL: z.url().default('http://localhost:4000'),
    /** Smallest allowed interval for interval schedules. */
    SCHEDULE_MIN_INTERVAL_SECONDS: envHelpers.positiveInt(30),
    /** Largest accepted inbound webhook body. */
    WEBHOOK_MAX_BODY_KB: envHelpers.positiveInt(256),
    /** Inbound webhook requests per trigger per minute. */
    WEBHOOK_RATE_LIMIT_PER_MINUTE: envHelpers.positiveInt(60),
    /**
     * Bearer token for GET /metrics (Prometheus). Without it, /metrics answers only on loopback,
     * and not at all behind a reverse proxy (TRUST_PROXY_HOPS > 0).
     */
    METRICS_TOKEN: z.string().min(24, 'must be at least 24 characters').optional(),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === 'production' && !env.TRIGGERX_MASTER_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['TRIGGERX_MASTER_KEY'],
        message: 'is required in production (generate one with `pnpm secrets:generate-key`)',
      });
    }
    checkArtifactStorageEnv(env, ctx);
  });

export type ApiEnv = z.infer<typeof apiEnvSchema>;

export function loadApiEnv(source: Record<string, string | undefined>): ApiEnv {
  const env = parseEnv('apps/api', apiEnvSchema, source);
  // Platforms such as Render assign the port in PORT; an explicit API_PORT always wins.
  const apiPortSet = (source.API_PORT ?? '').trim() !== '';
  return !apiPortSet && env.PORT !== undefined ? { ...env, API_PORT: env.PORT } : env;
}
