// Must come first: Playwright reads its browser location when it is first imported.
import { PROJECT_ROOT } from './playwright-path';
import os from 'node:os';
import path from 'node:path';
import {
  EnvValidationError,
  Keyring,
  createArtifactStoreFromEnv,
  createFacebookPageClient,
  createGuardedFetch,
} from '@aivanta/core';
import { createLogger } from '@aivanta/core/logger';
import { DatabaseConnectionError, createDatabase, createRepositories } from '@aivanta/db';
import { loadWorkerEnv } from './env';
import { WORKER_VERSION } from './version';
import { createMongoJobQueue, ensureQueueIndexes } from '@aivanta/queue';
import type { Db } from 'mongodb';
import { createAgentTaskExecutor } from './agents/agent-executor';
import { createWebsiteDeps } from './agents/website-deps';
import { createOpenCodeClient, parseModelRef } from './agents/opencode-client';
import { createEngine } from './engine/engine';
import { createMaintenance } from './engine/maintenance';
import { createPromptExecutor } from './engine/prompt-executor';
import { createProviderCaller } from './engine/provider-call';
import { createSocialPublishHandler } from './social/jobs';
import { createPublisher } from './social/publisher';
import { createSocialPostExecutor } from './social/social-executor';
import { createBrowserExecutor } from './browser/browser-executor';
import { createBrowserPool } from './browser/pool';
import { createWorkflowRunExecutor } from './workflows/factory';
import { createAlertEvaluator } from './monitoring/alert-evaluator';
import { createNotifier } from './monitoring/notifier';
import { createSecretLoader } from './engine/secrets';
import { createSmtpMailer } from './workflows/mailer';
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
    dnsServers: env.MONGODB_DNS_SERVERS,
    appName: `aivanta-worker-${env.WORKER_ID}`,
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
const WORKER_RECORD_TTL_MS = 24 * 60 * 60_000;
const artifacts = createArtifactStoreFromEnv(env, path.join(PROJECT_ROOT, '.data', 'artifacts'));
const store = artifacts.store;
logger.info({ store: artifacts.description }, 'artifact storage');
const pool = createBrowserPool({
  recycleAfterRuns: env.BROWSER_RECYCLE_AFTER_RUNS,
  maxHeapMb: env.BROWSER_MAX_HEAP_MB,
  headless: env.BROWSER_HEADLESS,
  logger,
});
const promptExecutor = createPromptExecutor({ repos, keyring });
const browserExecutor = createBrowserExecutor({
  repos,
  pool,
  store,
  keyring,
  retentionDays: env.RETENTION_DAYS,
  promptExecutor,
});

// Social posts go to Meta's Graph API only, through the address guard like every outbound call.
const publisher = createPublisher({
  repos,
  keyring,
  facebook: createFacebookPageClient({ fetch: createGuardedFetch({ allowPrivate: () => false }) }),
});

// One SMTP mailer (Settings → Email) for alert notifications and tasks that email their result.
const mailer = createSmtpMailer({ repos, secrets: createSecretLoader({ repos, keyring }) });
const notifier = createNotifier({
  repos,
  queue,
  mailer,
  log: logger.child({ component: 'notifier' }),
  now: () => new Date(),
});

// Folder tasks' pre-run copies (ADR-044): kept 7 days for manual recovery, then removed by retention.
const agentRunsDir = path.join(PROJECT_ROOT, '.data', 'agent-runs');

// Agent tasks (ADR-039, ADR-040): only when an OpenCode server is configured; otherwise they fail
// with "No executor for agent_task targets" on this worker. Natively OpenCode sees the workspace at
// its real path; in the Docker runtime it sees the mounted folder at OPENCODE_CONTAINER_WORKSPACE.
const agentTaskExecutor =
  env.OPENCODE_URL && env.OPENCODE_SERVER_PASSWORD && env.OPENCODE_WORKSPACE_DIR
    ? createAgentTaskExecutor({
        client: createOpenCodeClient({ baseUrl: env.OPENCODE_URL, password: env.OPENCODE_SERVER_PASSWORD }),
        workspaceDir: path.resolve(env.OPENCODE_WORKSPACE_DIR),
        agentWorkspace:
          env.OPENCODE_RUNTIME === 'docker'
            ? env.OPENCODE_CONTAINER_WORKSPACE
            : path.resolve(env.OPENCODE_WORKSPACE_DIR),
        runtime: env.OPENCODE_RUNTIME,
        model: env.OPENCODE_MODEL ? parseModelRef(env.OPENCODE_MODEL) : null,
        snapshotDir: agentRunsDir,
        // Website tasks (ADR-046): Playwright MCP behind a per-run proxy, one at a time per PC.
        website: createWebsiteDeps({
          repos,
          keyring,
          store,
          projectRoot: PROJECT_ROOT,
          runsDir: agentRunsDir,
          retentionDays: env.RETENTION_DAYS,
        }),
        flag: (run, message, target) =>
          repos.audit.record(
            { workspaceId: run.workspaceId.toString() },
            {
              actorUserId: null,
              action: 'agent.outside_write',
              outcome: 'failure',
              targetType: 'run',
              targetId: run._id.toString(),
              metadata: { message, path: target },
            },
          ),
        writeLog: (run, attempt, lines) =>
          repos.execution.log(
            { workspaceId: run.workspaceId.toString() },
            run._id,
            attempt,
            lines,
            new Date(),
            env.RETENTION_DAYS,
          ),
      })
    : null;
if (agentTaskExecutor) {
  logger.info(
    {
      url: env.OPENCODE_URL,
      runtime: env.OPENCODE_RUNTIME,
      workspace: env.OPENCODE_WORKSPACE_DIR,
      model: env.OPENCODE_MODEL ?? 'OpenCode default',
    },
    'agent tasks use OpenCode',
  );
}

const engine = createEngine({
  config: {
    workerId: env.WORKER_ID,
    concurrency: env.WORKER_CONCURRENCY,
    browserConcurrency: env.BROWSER_CONCURRENCY,
    leaseMs: env.JOB_LEASE_MS,
    pollMs: env.JOB_POLL_MS,
    retentionDays: env.RETENTION_DAYS,
    maxChainDepth: env.MAX_CHAIN_DEPTH,
  },
  queue,
  repos,
  mailer,
  executors: {
    prompt: promptExecutor,
    browser_task: browserExecutor,
    workflow: createWorkflowRunExecutor({
      repos,
      keyring,
      retentionDays: env.RETENTION_DAYS,
      executors: { prompt: promptExecutor, browser_task: browserExecutor },
    }),
    social_post: createSocialPostExecutor({
      repos,
      callProvider: createProviderCaller({ repos, keyring }),
      publisher,
    }),
    ...(agentTaskExecutor ? { agent_task: agentTaskExecutor } : {}),
  },
  logger,
  notifier,
  socialPublish: createSocialPublishHandler({ repos, queue, publisher, logger }),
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
  store,
  agentRunsDir,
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
  queue,
  metricsToken: env.WORKER_METRICS_TOKEN ?? null,
  alerts: env.ALERTS_ENABLED
    ? createAlertEvaluator({
        repos,
        queue,
        log: logger,
        workerId: env.WORKER_ID,
        intervalMs: env.ALERT_EVALUATION_INTERVAL_MS,
      })
    : undefined,
  register: (state) =>
    repos.execution.heartbeatWorker(
      {
        _id: env.WORKER_ID,
        hostname: os.hostname(),
        pid: process.pid,
        version: WORKER_VERSION,
        startedAt,
        lastHeartbeatAt: new Date(),
        // Agent runs go only to a worker that can run them (the `agent_run` lane, ADR-042).
        capabilities: agentTaskExecutor ? ['agent'] : [],
        ...state,
      },
      // Kept for a day after the last heartbeat, so a crashed worker shows as offline (P11-03).
      WORKER_RECORD_TTL_MS,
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
    await pool.close().catch((err: unknown) => logger.warn({ err }, 'closing the browser pool failed'));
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
  await repos.execution.pruneReplacedWorkers(
    os.hostname(),
    env.WORKER_ID,
    new Date(Date.now() - env.HEARTBEAT_INTERVAL_MS * 3),
  );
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
