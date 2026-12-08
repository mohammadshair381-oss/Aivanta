import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EnvValidationError, createArtifactStoreFromEnv, findWorkspaceRoot } from '@aivanta/core';
import { createLogger } from '@aivanta/core/logger';
import {
  DatabaseConnectionError,
  createDatabase,
  createRepositories,
  ensureIndexes,
  migrations,
  pendingMigrations,
  runMigrations,
  startupMigrationPolicy,
} from '@aivanta/db';
import { createMongoJobQueue } from '@aivanta/queue';
import type { Db } from 'mongodb';
import { createApp } from './app';
import { createRunEvents } from './modules/triggers/run-events';
import { configFromEnv } from './config';
import { loadApiEnv } from './env';
import { createPasswordHasher } from './modules/auth/passwords';
import { type RunningServer, startHttpServer } from './server';
import { API_VERSION } from './version';

function loadEnvOrExit() {
  try {
    return loadApiEnv(process.env);
  } catch (err) {
    if (err instanceof EnvValidationError) {
      console.error(err.message);
      process.exit(1);
    }
    throw err;
  }
}

const env = loadEnvOrExit();
const config = configFromEnv(env);
const logger = createLogger({
  service: 'api',
  level: env.LOG_LEVEL,
  pretty: env.LOG_PRETTY,
  base: { version: API_VERSION },
});

const db = createDatabase(
  {
    uri: env.MONGODB_URI,
    dbName: env.MONGODB_DB_NAME,
    dnsServers: env.MONGODB_DNS_SERVERS,
    appName: 'aivanta-api',
    maxPoolSize: env.MONGODB_MAX_POOL_SIZE,
    serverSelectionTimeoutMS: env.MONGODB_SERVER_SELECTION_TIMEOUT_MS,
    connectRetries: env.MONGODB_CONNECT_RETRIES,
  },
  logger,
);

let server: RunningServer | undefined;
let shuttingDown = false;

async function shutdown(reason: string, exitCode = 0): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ reason }, 'shutdown started');
  try {
    await server?.close();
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
// Windows does not reliably deliver SIGTERM; supervisors send an IPC message instead.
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
  // Migrations change real data: on a real database they run only through
  // `pnpm db:migrate -- --apply`, after review — never on startup or restart (owner decision
  // 2026-12-05). DB_AUTO_MIGRATE works only for local test databases (the E2E and soak harnesses).
  const policy = startupMigrationPolicy({ autoMigrate: env.DB_AUTO_MIGRATE, uri: env.MONGODB_URI });
  if (policy === 'auto') {
    const result = await runMigrations(db, migrations, logger);
    await ensureIndexes(db);
    logger.info(
      { applied: result.applied },
      'database migrations and indexes up to date (local test database)',
    );
  } else {
    if (policy === 'refused') {
      logger.warn(
        'DB_AUTO_MIGRATE is ignored for this database: migrations run only through `pnpm db:migrate -- --apply`',
      );
    }
    const pending = await pendingMigrations(db, migrations).catch(() => []);
    if (pending.length) {
      logger.warn(
        { pending },
        'pending database migrations: review them with `pnpm db:migrate` (a dry run), then apply with `pnpm db:migrate -- --apply`',
      );
    }
  }
  const runEvents = createRunEvents({ db, logger });
  const artifacts = createArtifactStoreFromEnv(
    env,
    path.join(findWorkspaceRoot(path.dirname(fileURLToPath(import.meta.url))), '.data', 'artifacts'),
  );
  logger.info({ store: artifacts.description }, 'artifact storage');
  const { app } = createApp({
    logger,
    db,
    queue: createMongoJobQueue(() => db.connection.db as unknown as Db, { changeStreams: false }),
    runEvents,
    artifacts: artifacts.store,
    repos: createRepositories(db),
    passwords: await createPasswordHasher(config.password),
    config,
    version: API_VERSION,
  });
  server = await startHttpServer(app, {
    host: env.API_HOST,
    port: env.API_PORT,
    shutdownTimeoutMs: env.SHUTDOWN_TIMEOUT_MS,
    logger,
  });
  process.send?.({ type: 'ready', port: server.port });
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  logger.fatal(
    { error: message },
    err instanceof DatabaseConnectionError ? 'database unavailable' : 'startup failed',
  );
  await shutdown('startup failure', 1);
}
