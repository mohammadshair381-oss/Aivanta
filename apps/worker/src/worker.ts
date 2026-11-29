import { type WorkerHealth, workerHealthSchema } from '@triggerx/shared';
import type { Logger } from 'pino';
import { type HealthServer, startHealthServer } from './health-server';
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
  now?: () => Date;
}

export interface Worker {
  start(): Promise<{ healthPort: number }>;
  /**
   * Stop the scheduler (finishing its current tick and releasing its lease), heartbeats and the
   * health endpoint. In-flight job draining arrives with the job engine (Phase 8).
   */
  stop(reason: string): Promise<void>;
  heartbeat(): Promise<void>;
  health(): Promise<WorkerHealth>;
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

  const worker: Worker = {
    async heartbeat() {
      const dbUp = await dbIsUp();
      lastHeartbeatAt = now();
      const fields = {
        db: dbUp ? 'up' : 'down',
        uptimeSeconds: uptimeSeconds(),
        rssMb: Math.round(process.memoryUsage().rss / 1_048_576),
      };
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

    async start() {
      healthServer = await startHealthServer(() => worker.health(), {
        host: deps.config.healthHost,
        port: deps.config.healthPort,
      });
      log.info({ host: deps.config.healthHost, port: healthServer.port }, 'worker health endpoint listening');
      await worker.heartbeat();
      timer = setInterval(() => {
        worker.heartbeat().catch((err: unknown) => log.error({ err }, 'heartbeat failed'));
      }, deps.config.heartbeatIntervalMs);
      deps.scheduler?.start();
      log.info({ heartbeatIntervalMs: deps.config.heartbeatIntervalMs }, 'worker started');
      return { healthPort: healthServer.port };
    },

    async stop(reason) {
      if (stopped) return;
      stopped = true;
      log.info({ reason }, 'worker stopping');
      clearInterval(timer);
      await deps.scheduler?.stop();
      await healthServer?.close();
      log.info('worker stopped');
    },
  };
  return worker;
}
