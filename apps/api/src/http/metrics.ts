// Prometheus metrics for the API (P11-02). `/metrics` answers only with the configured bearer token
// or, when no token is set and the API is not behind a proxy, to callers on this machine.
import { MetricsRegistry, PROMETHEUS_CONTENT_TYPE } from '@triggerx/core';
import type { JobQueue } from '@triggerx/queue';
import { type RequestHandler, Router } from 'express';
import { safeEqual } from './tokens';

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

export function createApiMetrics(queue: JobQueue, startedAt = Date.now()) {
  const registry = new MetricsRegistry().withProcessMetrics(startedAt);
  const requests = registry.counter('http_requests_total', 'HTTP requests by method, route and status');
  const duration = registry.histogram(
    'http_request_duration_seconds',
    'HTTP request duration by method and route',
  );
  const jobs = registry.gauge('queue_jobs', 'Jobs in the queue by status');
  const ready = registry.gauge('queue_ready_jobs', 'Queued jobs that are ready to run');
  const oldest = registry.gauge('queue_oldest_ready_age_seconds', 'Age of the longest-waiting ready job');

  const middleware: RequestHandler = (req, res, next) => {
    const start = process.hrtime.bigint();
    res.on('finish', () => {
      // The matched route pattern (never the raw URL, which would carry IDs and tokens).
      const route = req.route?.path ? `${req.baseUrl}${String(req.route.path)}` : 'unmatched';
      const seconds = Number(process.hrtime.bigint() - start) / 1e9;
      requests.inc({ method: req.method, route, status: String(res.statusCode) });
      duration.observe(seconds, { method: req.method, route });
    });
    next();
  };

  async function render(): Promise<string> {
    try {
      const stats = await queue.stats();
      jobs.reset();
      for (const [status, n] of Object.entries(stats.byStatus)) jobs.set(n, { status });
      ready.set(stats.ready);
      oldest.set(stats.oldestReadyAt ? Math.max(0, (Date.now() - stats.oldestReadyAt.getTime()) / 1000) : 0);
    } catch {
      // The database is down; process and HTTP metrics are still useful.
    }
    return registry.render();
  }

  return { middleware, render };
}

export type ApiMetrics = ReturnType<typeof createApiMetrics>;

export function metricsRouter(
  metrics: ApiMetrics,
  options: { token: string | null; behindProxy: boolean },
): Router {
  const router = Router();
  router.get('/metrics', async (req, res) => {
    const header = req.get('authorization') ?? '';
    const allowed = options.token
      ? safeEqual(header, `Bearer ${options.token}`)
      : !options.behindProxy && LOOPBACK.has(req.socket.remoteAddress ?? '');
    if (!allowed) {
      res
        .status(options.token ? 401 : 404)
        .set('Cache-Control', 'no-store')
        .end();
      return;
    }
    res
      .status(200)
      .set('Content-Type', PROMETHEUS_CONTENT_TYPE)
      .set('Cache-Control', 'no-store')
      .send(await metrics.render());
  });
  return router;
}
