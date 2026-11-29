import os from 'node:os';
import { envHelpers, parseEnv } from '@triggerx/core';
import { z } from 'zod';

export const workerEnvSchema = z.object({
  NODE_ENV: envHelpers.nodeEnv(),
  LOG_LEVEL: envHelpers.logLevel(),
  LOG_PRETTY: envHelpers.boolean(false),
  MONGODB_URI: envHelpers.mongoUri(),
  MONGODB_DB_NAME: envHelpers.mongoDbName('triggerx_dev'),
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
});

export type WorkerEnv = z.infer<typeof workerEnvSchema> & { WORKER_ID: string };

export function loadWorkerEnv(source: Record<string, string | undefined>): WorkerEnv {
  const env = parseEnv('apps/worker', workerEnvSchema, source);
  const fallbackId = `${os.hostname()}-${process.pid}`.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 64);
  return { ...env, WORKER_ID: env.WORKER_ID ?? fallbackId };
}
