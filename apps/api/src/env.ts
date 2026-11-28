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
  WEB_ORIGINS: envHelpers.csvUrls('http://localhost:5173'),
  SHUTDOWN_TIMEOUT_MS: envHelpers.positiveInt(15_000),
});

export type ApiEnv = z.infer<typeof apiEnvSchema>;

export function loadApiEnv(source: Record<string, string | undefined>): ApiEnv {
  return parseEnv('apps/api', apiEnvSchema, source);
}
