// Builds the API's route registry without a database connection (for the OpenAPI export).
import { createLocalArtifactStore } from '@triggerx/core';
import { createLogger } from '@triggerx/core/logger';
import { createDatabase, createRepositories } from '@triggerx/db';
import { createMongoJobQueue } from '@triggerx/queue';
import type { Db } from 'mongodb';
import { type AnyRoute } from './http/route';
import { createApp } from './app';
import { configFromEnv } from './config';
import { loadApiEnv } from './env';
import { createPasswordHasher } from './modules/auth/passwords';
import { createRunEvents } from './modules/triggers/run-events';

export async function collectRoutes(): Promise<readonly AnyRoute[]> {
  const logger = createLogger({ service: 'openapi', level: 'silent' });
  // Never connected: routes are only declared, no handler runs.
  const db = createDatabase({ uri: 'mongodb://127.0.0.1:1/openapi', dbName: 'openapi' });
  const config = configFromEnv(
    loadApiEnv({ MONGODB_URI: 'mongodb://127.0.0.1:1/openapi', NODE_ENV: 'test' }),
  );
  const { routes } = createApp({
    logger,
    db,
    repos: createRepositories(db),
    queue: createMongoJobQueue(() => db.connection.db as unknown as Db, { changeStreams: false }),
    runEvents: createRunEvents({ db, logger, changeStreams: false }),
    artifacts: createLocalArtifactStore('.'),
    passwords: await createPasswordHasher(config.password),
    config,
    version: 'export',
  });
  return routes;
}
