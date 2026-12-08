import { redactText } from '@aivanta/core';
import type { Database } from '../connection';
import { type DbLogger, silentLogger } from '../logger';

export interface MigrationContext {
  db: Database;
  logger: DbLogger;
}

export interface Migration {
  /** Sortable, unique id, e.g. `0001-initial-system-info`. Never rename an applied migration. */
  id: string;
  description: string;
  up(ctx: MigrationContext): Promise<void>;
  /** Reports what `up` would add or change, without writing anything (ADR-042). */
  dryRun?(ctx: MigrationContext): Promise<unknown>;
}

export interface DryRunEntry {
  id: string;
  description: string;
  status: 'pending' | 'running' | 'failed';
  /** The migration's own report, or null when it has no dry run. */
  report: unknown;
}

/**
 * The dry run of every pending migration, in order. Reads only: no migration record is written
 * and no migration is claimed, so it is safe at any time.
 */
export async function dryRunMigrations(
  db: Database,
  migrations: readonly Migration[],
  logger: DbLogger = silentLogger,
): Promise<DryRunEntry[]> {
  assertWellFormed(migrations);
  const collection = db.connection.collection<MigrationRecord>(MIGRATIONS_COLLECTION);
  const entries: DryRunEntry[] = [];
  for (const migration of migrations) {
    const existing = await collection.findOne({ _id: migration.id });
    if (existing?.status === 'applied') continue;
    entries.push({
      id: migration.id,
      description: migration.description,
      status: existing?.status ?? 'pending',
      report: migration.dryRun ? await migration.dryRun({ db, logger }) : null,
    });
  }
  return entries;
}

type MigrationStatus = 'running' | 'applied' | 'failed';

interface MigrationRecord {
  _id: string;
  description: string;
  status: MigrationStatus;
  startedAt: Date;
  appliedAt?: Date;
  durationMs?: number;
  error?: string;
}

export const MIGRATIONS_COLLECTION = 'migrations';

export class MigrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MigrationError';
  }
}

export interface MigrationResult {
  applied: string[];
  alreadyApplied: string[];
}

function assertWellFormed(migrations: readonly Migration[]) {
  const ids = migrations.map((m) => m.id);
  if (new Set(ids).size !== ids.length) throw new MigrationError('Duplicate migration ids');
  const sorted = [...ids].sort();
  if (sorted.join('|') !== ids.join('|')) throw new MigrationError('Migrations must be listed in id order');
}

/**
 * Apply pending migrations in order. Each migration is claimed by inserting a `running`
 * record keyed by its id, so two concurrent runners can never apply the same migration.
 * A crashed run leaves a `running` record that must be resolved manually (it is never
 * silently re-run, because migrations may not be idempotent).
 */
export async function runMigrations(
  db: Database,
  migrations: readonly Migration[],
  logger: DbLogger = silentLogger,
): Promise<MigrationResult> {
  assertWellFormed(migrations);
  const collection = db.connection.collection<MigrationRecord>(MIGRATIONS_COLLECTION);
  const result: MigrationResult = { applied: [], alreadyApplied: [] };

  for (const migration of migrations) {
    const existing = await collection.findOne({ _id: migration.id });
    if (existing?.status === 'applied') {
      result.alreadyApplied.push(migration.id);
      continue;
    }
    if (existing?.status === 'running') {
      throw new MigrationError(
        `Migration ${migration.id} is marked as running (another runner is active, or a previous run crashed). ` +
          'Inspect the database, then delete or fix its record in the "migrations" collection.',
      );
    }

    const startedAt = new Date();
    if (existing?.status === 'failed') {
      const claimed = await collection.updateOne(
        { _id: migration.id, status: 'failed' },
        { $set: { status: 'running', startedAt }, $unset: { error: '' } },
      );
      if (claimed.modifiedCount !== 1)
        throw new MigrationError(`Migration ${migration.id} was claimed concurrently`);
    } else {
      try {
        await collection.insertOne({
          _id: migration.id,
          description: migration.description,
          status: 'running',
          startedAt,
        });
      } catch (err) {
        if ((err as { code?: number }).code === 11000) {
          throw new MigrationError(`Migration ${migration.id} was claimed concurrently by another runner`);
        }
        throw err;
      }
    }

    logger.info({ migration: migration.id }, 'applying migration');
    try {
      await migration.up({ db, logger });
    } catch (err) {
      const message = redactText(err instanceof Error ? err.message : String(err), [db.config.uri]);
      await collection.updateOne({ _id: migration.id }, { $set: { status: 'failed', error: message } });
      throw new MigrationError(`Migration ${migration.id} failed: ${message}`);
    }
    await collection.updateOne(
      { _id: migration.id },
      { $set: { status: 'applied', appliedAt: new Date(), durationMs: Date.now() - startedAt.getTime() } },
    );
    result.applied.push(migration.id);
    logger.info({ migration: migration.id }, 'migration applied');
  }
  return result;
}

/** Ids of migrations that have not been applied yet (used by readiness checks). */
export async function pendingMigrations(db: Database, migrations: readonly Migration[]): Promise<string[]> {
  const collection = db.connection.collection<MigrationRecord>(MIGRATIONS_COLLECTION);
  const applied = await collection.find({ status: 'applied' }, { projection: { _id: 1 } }).toArray();
  const appliedIds = new Set(applied.map((record) => record._id));
  return migrations.filter((m) => !appliedIds.has(m.id)).map((m) => m.id);
}
