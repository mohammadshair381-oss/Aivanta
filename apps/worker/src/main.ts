import os from 'node:os';
import { EnvValidationError, Keyring } from '@triggerx/core';
import { createLogger } from '@triggerx/core/logger';
import { DatabaseConnectionError, createDatabase, createRepositories } from '@triggerx/db';
import { loadWorkerEnv } from './env';
import { WORKER_VERSION } from './version';
import { createMongoJobQueue, ensureQueueIndexes } from '@triggerx/queue';
import type { Db } from 'mongodb';
import { createEngine } from './engine/engine';
import { createMaintenance } from './engine/maintenance';
import { createPromptExecutor } from './engine/prompt-executor';
import { createScheduler } from './scheduler/scheduler';
import { type Worker, createWorker } from './worker';

function loadEnvOrExit() {
  try {
    return loadWorkerEnv(process.env);
  } catch (err) {
    if (err instanceof EnvValidationError) {
      console.error(err.message);
      process.exit(1);
    }
    throw err;
  }
}

const env = loadEnvOrExit();
const logger = createLogger({
  service: 'worker',
  level: env.LOG_LEVEL,
  pretty: env.LOG_PRETTY,
  base: { version: WORKER_VERSION },
});

const db = createDatabase(
  {
    uri: env.MONGODB_URI,
    dbName: env.MONGODB_DB_NAME,
    appName: `triggerx-worker-${env.WORKER_ID}`,
    maxPoolSize: env.MONGODB_MAX_POOL_SIZE,
    serverSelectionTimeoutMS: env.MONGODB_SERVER_SELECTION_TIMEOUT_MS,
    connectRetries: env.MONGODB_CONNECT_RETRIES,
  },
  logger,
);

const repos = createRepositories(db);
// The driver handle exists once connected; the queue resolves it on first use.
const queue = createMongoJobQueue(() => db.connection.db as unknown as Db);
const keyring = env.TRIGGERX_MASTER_KEY
  ? Keyring.fromStrings(env.TRIGGERX_MASTER_KEY, env.TRIGGERX_MASTER_KEY_PREVIOUS)
  : null;
const startedAt = new Date();

const engine = createEngine({
  config: {
    workerId: env.WORKER_ID,
    concurrency: env.WORKER_CONCURRENCY,
    leaseMs: env.JOB_LEASE_MS,
    pollMs: env.JOB_POLL_MS,
    retentionDays: env.RETENTION_DAYS,
    maxChainDepth: env.MAX_CHAIN_DEPTH,
  },
  queue,
  repos,
  executors: { prompt: createPromptExecutor({ repos, keyring }) },
  logger,
});
const maintenance = createMaintenance({
  config: {
    recoveryIntervalMs: env.RECOVERY_INTERVAL_MS,
    reconcileIntervalMs: env.RECONCILE_INTERVAL_MS,
    retentionIntervalMs: env.RETENTION_INTERVAL_MS,
    retentionDays: env.RETENTION_DAYS,
    leaseMs: env.JOB_LEASE_MS,
  },
  queue,
  repos,
  logger,
});

const scheduler = env.SCHEDULER_ENABLED
  ? createScheduler({
      config: {
        workerId: env.WORKER_ID,
        tickMs: env.SCHEDULER_TICK_MS,
        leaseTtlMs: env.SCHEDULER_LEASE_MS,
        batchSize: env.SCHEDULER_BATCH_SIZE,
        misfireGraceSeconds: env.SCHEDULER_MISFIRE_GRACE_SECONDS,
        transactions: env.SCHEDULER_TRANSACTIONS,
      },
      db,
      repos,
      logger,
      queue,
    })
  : undefined;

const worker: Worker = createWorker({
  config: {
    workerId: env.WORKER_ID,
    heartbeatIntervalMs: env.HEARTBEAT_INTERVAL_MS,
    healthHost: env.WORKER_HEALTH_HOST,
    healthPort: env.WORKER_HEALTH_PORT,
    shutdownGraceMs: env.SHUTDOWN_GRACE_MS,
  },
  db,
  logger,
  version: WORKER_VERSION,
  scheduler,
  engine,
  maintenance,
  register: (state) =>
    repos.execution.heartbeatWorker(
      {
        _id: env.WORKER_ID,
        hostname: os.hostname(),
        pid: process.pid,
        version: WORKER_VERSION,
        startedAt,
        lastHeartbeatAt: new Date(),
        ...state,
      },
      env.HEARTBEAT_INTERVAL_MS * 3,
    ),
});

let shuttingDown = false;

async function shutdown(reason: string, exitCode = 0): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ reason }, 'shutdown started');
  const forceExit = setTimeout(() => {
    logger.error({ graceMs: env.SHUTDOWN_GRACE_MS }, 'shutdown grace period exceeded; exiting');
    process.exit(exitCode || 1);
  }, env.SHUTDOWN_GRACE_MS);
  forceExit.unref();
  try {
    await worker.stop(reason);
    await repos.execution.removeWorker(env.WORKER_ID).catch(() => undefined);
    await db.disconnect();
    logger.info('shutdown complete');
  } catch (err) {
    logger.error({ err }, 'error during shutdown');
    exitCode = exitCode || 1;
  } finally {
    logger.flush();
    process.exit(exitCode);
  }
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
// Windows does not reliably deliver SIGTERM; the supervisor sends an IPC message instead.
process.on('message', (message: unknown) => {
  if ((message as { type?: string } | null)?.type === 'shutdown') void shutdown('ipc');
});
process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'unhandled promise rejection');
  void shutdown('unhandledRejection', 1);
});
process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'uncaught exception');
  void shutdown('uncaughtException', 1);
});

try {
  await db.connect();
  await ensureQueueIndexes(db.connection.db as unknown as Db);
  const { healthPort } = await worker.start();
  process.send?.({ type: 'ready', healthPort, workerId: env.WORKER_ID });
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  logger.fatal(
    { error: message },
    err instanceof DatabaseConnectionError ? 'database unavailable' : 'startup failed',
  );
  await shutdown('startup failure', 1);
}
