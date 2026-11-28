import { envHelpers, parseEnv } from '@triggerx/core';
import { z } from 'zod';

export const apiEnvSchema = z.object({
  NODE_ENV: envHelpers.nodeEnv(),
  API_HOST: z.string().min(1).default('127.0.0.1'),
  API_PORT: envHelpers.port(4000),
  LOG_LEVEL: envHelpers.logLevel(),
  LOG_PRETTY: envHelpers.boolean(false),
  MONGODB_URI: envHelpers.mongoUri(),
  MONGODB_DB_NAME: envHelpers.mongoDbName('triggerx_dev'),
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
});

export type ApiEnv = z.infer<typeof apiEnvSchema>;

export function loadApiEnv(source: Record<string, string | undefined>): ApiEnv {
  return parseEnv('apps/api', apiEnvSchema, source);
}
