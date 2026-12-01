// Database maintenance commands. The thin entry points in this folder (ping.ts, indexes.ts,
// migrate.ts) are executables: they are the only files in this package that read process.env.
import { envHelpers, Keyring, parseEnv } from '@aivanta/core';
import { z } from 'zod';
import type { DbConfigInput } from '../config';
import { createDatabase } from '../connection';
import { type IndexReport, ensureIndexes } from '../indexes';
import type { DbLogger } from '../logger';
import { type MigrationResult, migrations, runMigrations } from '../migrations';
import { type RotationReport, rotateSecrets } from '../secrets';

const cliEnvSchema = z.object({
  MONGODB_URI: envHelpers.mongoUri(),
  // Same default as the apps; keeps the TriggerX name for compatibility (docs/REBRAND.md).
  MONGODB_DB_NAME: envHelpers.mongoDbName('triggerx_dev'),
  MONGODB_SERVER_SELECTION_TIMEOUT_MS: envHelpers.positiveInt(10_000),
});

export const MISSING_URI_HELP = [
  'MONGODB_URI is not configured.',
  'Database commands read apps/api/.env (or the process environment).',
  'Copy apps/api/.env.example to apps/api/.env and set MONGODB_URI to your MongoDB Atlas connection string.',
].join('\n');

export function cliConfigFromEnv(env: Record<string, string | undefined>): DbConfigInput {
  if (!env.MONGODB_URI?.trim()) throw new Error(MISSING_URI_HELP);
  const parsed = parseEnv('database CLI', cliEnvSchema, env);
  return {
    uri: parsed.MONGODB_URI,
    dbName: parsed.MONGODB_DB_NAME,
    appName: 'aivanta-cli',
    serverSelectionTimeoutMS: parsed.MONGODB_SERVER_SELECTION_TIMEOUT_MS,
    connectRetries: 1,
  };
}

export const consoleLogger: DbLogger = {
  debug: () => undefined,
  info: () => undefined,
  warn: (obj, msg) => console.warn(`⚠ ${msg ?? ''}`, JSON.stringify(obj)),
  error: (obj, msg) => console.error(`✖ ${msg ?? ''}`, JSON.stringify(obj)),
};

export interface PingOutcome {
  host: string;
  dbName: string;
  latencyMs: number;
  serverVersion: string | null;
}

export async function runPing(config: DbConfigInput, logger: DbLogger = consoleLogger): Promise<PingOutcome> {
  const db = createDatabase(config, logger);
  try {
    await db.connect();
    const { latencyMs } = await db.ping();
    const { version } = await db.serverInfo();
    return { host: db.host, dbName: db.config.dbName, latencyMs, serverVersion: version };
  } finally {
    await db.disconnect();
  }
}

export async function runEnsureIndexes(
  config: DbConfigInput,
  options: { prune?: boolean } = {},
  logger: DbLogger = consoleLogger,
): Promise<IndexReport[]> {
  const db = createDatabase(config, logger);
  try {
    await db.connect();
    return await ensureIndexes(db, options);
  } finally {
    await db.disconnect();
  }
}

export async function runMigrate(
  config: DbConfigInput,
  logger: DbLogger = consoleLogger,
): Promise<MigrationResult> {
  const db = createDatabase(config, logger);
  try {
    await db.connect();
    return await runMigrations(db, migrations, logger);
  } finally {
    await db.disconnect();
  }
}

export const MISSING_MASTER_KEY_HELP = [
  'TRIGGERX_MASTER_KEY is not configured.',
  'Generate one with `pnpm secrets:generate-key` and add it to apps/api/.env and apps/worker/.env.',
].join('\n');

/**
 * Build the keyring from TRIGGERX_MASTER_KEY (current) and TRIGGERX_MASTER_KEY_PREVIOUS
 * (comma-separated keys that may still be needed to decrypt older records).
 */
export function keyringFromEnv(env: Record<string, string | undefined>): Keyring {
  const current = env.TRIGGERX_MASTER_KEY?.trim();
  if (!current) throw new Error(MISSING_MASTER_KEY_HELP);
  const previous = (env.TRIGGERX_MASTER_KEY_PREVIOUS ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  return Keyring.fromStrings(current, previous);
}

export async function runRotateSecrets(
  config: DbConfigInput,
  keyring: Keyring,
  logger: DbLogger = consoleLogger,
): Promise<RotationReport> {
  const db = createDatabase(config, logger);
  try {
    await db.connect();
    return await rotateSecrets(db, keyring);
  } finally {
    await db.disconnect();
  }
}

/** Shared wrapper: print a friendly error (never a stack with credentials) and set the exit code. */
export async function runCli(task: () => Promise<void>): Promise<void> {
  try {
    await task();
  } catch (err) {
    console.error(`✖ ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}
