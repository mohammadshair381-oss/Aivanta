// Readiness (P11-13): the database answers, every migration has been applied and the declared
// indexes exist. Migration and index checks list collections, so results are cached briefly.
import type { Database } from './connection';
import { indexesInSync } from './indexes';
import { type Migration, migrations as allMigrations, pendingMigrations } from './migrations';

export interface DatabaseReadiness {
  database: 'up' | 'down';
  migrations: 'current' | 'pending' | 'unknown';
  indexes: 'in_sync' | 'out_of_sync' | 'unknown';
}

export function createReadinessCheck(
  db: { isConnected(): boolean; ping(): Promise<unknown>; connection?: unknown },
  options: { cacheMs?: number; migrations?: readonly Migration[]; now?: () => number } = {},
) {
  const cacheMs = options.cacheMs ?? 30_000;
  const now = options.now ?? Date.now;
  let cached: { at: number; value: Pick<DatabaseReadiness, 'migrations' | 'indexes'> } | null = null;

  async function schemaState(): Promise<Pick<DatabaseReadiness, 'migrations' | 'indexes'>> {
    if (cached && now() - cached.at < cacheMs) return cached.value;
    if (!db.connection) return { migrations: 'unknown', indexes: 'unknown' };
    const full = db as unknown as Database;
    const [pending, inSync] = await Promise.all([
      pendingMigrations(full, options.migrations ?? allMigrations).catch(() => null),
      indexesInSync(full).catch(() => null),
    ]);
    const value: Pick<DatabaseReadiness, 'migrations' | 'indexes'> = {
      migrations: pending === null ? 'unknown' : pending.length ? 'pending' : 'current',
      indexes: inSync === null ? 'unknown' : inSync ? 'in_sync' : 'out_of_sync',
    };
    if (pending !== null && inSync !== null) cached = { at: now(), value };
    return value;
  }

  return async function check(timeoutMs = 2_000): Promise<DatabaseReadiness> {
    let timer: NodeJS.Timeout | undefined;
    const up =
      db.isConnected() &&
      (await Promise.race([
        db.ping().then(() => true),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), timeoutMs);
        }),
      ])
        .catch(() => false)
        .finally(() => clearTimeout(timer)));
    if (!up) return { database: 'down', migrations: 'unknown', indexes: 'unknown' };
    return { database: 'up', ...(await schemaState()) };
  };
}

export const isReady = (r: DatabaseReadiness) =>
  r.database === 'up' && r.migrations === 'current' && r.indexes === 'in_sync';
