import { randomBytes } from 'node:crypto';
import { type Database, createDatabase } from '../connection';
import type { DbConfigInput } from '../config';
import type { DbLogger } from '../logger';

export * from './child-env';
export * from './replset';

declare module 'vitest' {
  export interface ProvidedContext {
    /** Replica-set URI started by the package's vitest global setup. */
    mongoUri: string;
  }
}

/** Unique database name per test file so files can run in parallel on one replica set. */
export function testDbName(label: string): string {
  const safe = label.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 30);
  return `test_${safe}_${randomBytes(4).toString('hex')}`;
}

export interface TestDatabase extends Database {
  /** Drop the test database and close the connection. */
  dropAndClose(): Promise<void>;
}

export async function createTestDatabase(
  uri: string,
  label: string,
  overrides: Partial<DbConfigInput> = {},
  logger?: DbLogger,
): Promise<TestDatabase> {
  const db = createDatabase(
    { uri, dbName: testDbName(label), connectRetries: 1, serverSelectionTimeoutMS: 10_000, ...overrides },
    logger,
  );
  await db.connect();
  return Object.assign(db, {
    async dropAndClose() {
      if (db.isConnected()) await db.connection.dropDatabase();
      await db.disconnect();
    },
  });
}
