import { type DatabaseReadiness, createReadinessCheck, isReady } from '@triggerx/db';
import type { JobQueue } from '@triggerx/queue';
import { type Readiness, type WorkerHealth, readinessSchema, workerHealthSchema } from '@triggerx/shared';
import type { Logger } from 'pino';
import { type HealthServer, startHealthServer } from './health-server';
import type { Engine } from './engine/engine';
import type { Maintenance } from './engine/maintenance';
import { createWorkerMetrics } from './monitoring/metrics';
import type { Scheduler } from './scheduler/scheduler';

export interface WorkerConfig {
  workerId: string;
  heartbeatIntervalMs: number;
  healthHost: string;
  healthPort: number;
  shutdownGraceMs: number;
}

export interface WorkerDependencies {
  config: WorkerConfig;
  db: { isConnected(): boolean; ping(): Promise<unknown> };
  logger: Logger;
  version: string;
  /** The schedule firing loop (Phase 7); absent when SCHEDULER_ENABLED=false. */
  scheduler?: Scheduler;
  /** The job consumer and its upkeep (Phase 8). */
  engine?: Engine;
  maintenance?: Maintenance;
  /** Alert rule evaluation (P11-03). */
  alerts?: { start(): void; stop(): Promise<void> };
  /** Queue statistics for /metrics. */
  queue?: JobQueue;
  /** Database readiness for /ready (default: built from `db`). */
  readiness?: () => Promise<DatabaseReadiness>;
  /** Bearer token for /metrics; null = anyone who can reach the (local) health port. */
  metricsToken?: string | null;
  /** Registers this worker in the `workers` collection on every heartbeat. */
  register?: (state: {
    activeJobs: number;
    rssMb: number;
    status: 'running' | 'stopping';
  }) => Promise<unknown>;
  now?: () => Date;
}

export interface Worker {
  start(): Promise<{ healthPort: number }>;
  /**
   * Stop claiming jobs and let in-flight ones finish within the grace period (P8-08), stop the
   * scheduler (releasing its lease), heartbeats and the health endpoint.
   */
  stop(reason: string): Promise<void>;
  heartbeat(): Promise<void>;
  health(): Promise<WorkerHealth>;
  ready(): Promise<Readiness>;
}

export function createWorker(deps: WorkerDependencies): Worker {
  const now = deps.now ?? (() => new Date());
  const startedAt = now().getTime();
  const log = deps.logger.child({ workerId: deps.config.workerId });
  let lastHeartbeatAt: Date | null = null;
  let timer: NodeJS.Timeout | undefined;
  let healthServer: HealthServer | undefined;
  let stopped = false;

  const dbIsUp = async () => {
    if (!deps.db.isConnected()) return false;
    try {
      await deps.db.ping();
      return true;
    } catch {
      return false;
    }
  };

  const uptimeSeconds = () => Math.round((now().getTime() - startedAt) / 10) / 100;
  const readiness = deps.readiness ?? createReadinessCheck(deps.db);
  let lastRegisteredAt: Date | null = null;
  const metrics = createWorkerMetrics({
    workerId: deps.config.workerId,
    engine: deps.engine,
    scheduler: deps.scheduler,
    queue: deps.queue,
    lastHeartbeatAt: () => lastRegisteredAt ?? (deps.register ? null : lastHeartbeatAt),
    now,
    startedAt,
  });

  const worker: Worker = {
    async heartbeat() {
      const dbUp = await dbIsUp();
      lastHeartbeatAt = now();
      const fields = {
        db: dbUp ? 'up' : 'down',
        uptimeSeconds: uptimeSeconds(),
        rssMb: Math.round(process.memoryUsage().rss / 1_048_576),
      };
      const rssMb = Math.round(process.memoryUsage().rss / 1_048_576);
      if (dbUp && deps.register) {
        await deps
          .register({
            activeJobs: deps.engine?.status().active ?? 0,
            rssMb,
            status: stopped ? 'stopping' : 'running',
          })
          .then(() => {
            lastRegisteredAt = now();
          })
          .catch((err: unknown) => log.warn({ err }, 'worker registration failed'));
      }
      // The supervisor recycles the worker when memory grows past its limit (P8-09).
      process.send?.({ type: 'stats', rssMb });
      if (dbUp) log.info(fields, 'worker heartbeat');
      else log.warn(fields, 'worker heartbeat: database unavailable');
    },

    async health() {
      const dbUp = await dbIsUp();
      const scheduler = deps.scheduler?.status();
      return workerHealthSchema.parse({
        service: 'worker',
        status: dbUp && !stopped ? 'ok' : 'degraded',
        version: deps.version,
        workerId: deps.config.workerId,
        db: dbUp ? 'up' : 'down',
        uptimeSeconds: uptimeSeconds(),
        lastHeartbeatAt: lastHeartbeatAt?.toISOString() ?? null,
        scheduler: {
          enabled: Boolean(deps.scheduler),
          role: scheduler?.role ?? 'stopped',
          leaderToken: scheduler?.leaderToken ?? null,
          lastTickAt: scheduler?.lastTickAt?.toISOString() ?? null,
          lagMs: scheduler?.lagMs ?? null,
        },
        timestamp: now().toISOString(),
      });
    },

    /** P11-13: database, migrations, indexes, and a heartbeat that reached the database recently. */
    async ready() {
      const checks = await readiness();
      const last = deps.register ? lastRegisteredAt : lastHeartbeatAt;
      const fresh = Boolean(last && now().getTime() - last.getTime() <= deps.config.heartbeatIntervalMs * 3);
      const heartbeat = fresh ? ('fresh' as const) : ('stale' as const);
      return readinessSchema.parse({
        service: 'worker',
        ready: isReady(checks) && fresh && !stopped,
        checks: { ...checks, heartbeat },
        timestamp: now().toISOString(),
      });
    },

    async start() {
      healthServer = await startHealthServer(
        () => worker.health(),
        { host: deps.config.healthHost, port: deps.config.healthPort },
        {
          ready: () => worker.ready(),
          metrics: { render: metrics.render, token: deps.metricsToken ?? null },
        },
      );
      log.info({ host: deps.config.healthHost, port: healthServer.port }, 'worker health endpoint listening');
      await worker.heartbeat();
      timer = setInterval(() => {
        worker.heartbeat().catch((err: unknown) => log.error({ err }, 'heartbeat failed'));
      }, deps.config.heartbeatIntervalMs);
      deps.scheduler?.start();
      deps.engine?.start();
      deps.maintenance?.start();
      deps.alerts?.start();
      log.info({ heartbeatIntervalMs: deps.config.heartbeatIntervalMs }, 'worker started');
      return { healthPort: healthServer.port };
    },

    async stop(reason) {
      if (stopped) return;
      stopped = true;
      log.info({ reason }, 'worker stopping');
      deps.maintenance?.stop();
      await deps.alerts?.stop();
      await deps.engine?.stop(deps.config.shutdownGraceMs);
      clearInterval(timer);
      await deps.scheduler?.stop();
      await healthServer?.close();
      log.info('worker stopped');
    },
  };
  return worker;
}
