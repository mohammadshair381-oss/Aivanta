import { type DatabaseReadiness, isReady } from '@triggerx/db';
import { type ApiHealth, apiHealthSchema, readinessSchema } from '@triggerx/shared';
import { Router } from 'express';

export interface HealthDependencies {
  db: { isConnected(): boolean; ping(): Promise<unknown> };
  version: string;
  startedAt: number;
  /** Max time to wait for the database ping. */
  pingTimeoutMs?: number;
  /** Readiness checks (P11-13): database, migrations, indexes. */
  readiness: () => Promise<DatabaseReadiness>;
}

async function databaseIsUp(db: HealthDependencies['db'], timeoutMs: number): Promise<boolean> {
  if (!db.isConnected()) return false;
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      db.ping(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('ping timeout')), timeoutMs);
      }),
    ]);
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export function healthRouter(deps: HealthDependencies): Router {
  const router = Router();
  router.get('/health', async (_req, res) => {
    const dbUp = await databaseIsUp(deps.db, deps.pingTimeoutMs ?? 2_000);
    const body: ApiHealth = apiHealthSchema.parse({
      service: 'api',
      status: dbUp ? 'ok' : 'degraded',
      version: deps.version,
      db: dbUp ? 'up' : 'down',
      uptimeSeconds: Math.round((Date.now() - deps.startedAt) / 10) / 100,
      timestamp: new Date().toISOString(),
    });
    res
      .status(dbUp ? 200 : 503)
      .set('Cache-Control', 'no-store')
      .json(body);
  });
  // Readiness: is this instance able to serve traffic (database up, schema current)?
  router.get('/ready', async (_req, res) => {
    const checks = await deps.readiness();
    const ready = isReady(checks);
    res
      .status(ready ? 200 : 503)
      .set('Cache-Control', 'no-store')
      .json(readinessSchema.parse({ service: 'api', ready, checks, timestamp: new Date().toISOString() }));
  });
  return router;
}
