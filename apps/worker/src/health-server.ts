import { timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { PROMETHEUS_CONTENT_TYPE } from '@triggerx/core';
import type { Readiness, WorkerHealth } from '@triggerx/shared';

export interface HealthServer {
  port: number;
  close(): Promise<void>;
}

export class HealthPortInUseError extends Error {
  constructor(host: string, port: number) {
    super(`Worker health port ${port} on ${host} is already in use. Set WORKER_HEALTH_PORT to a free port.`);
    this.name = 'HealthPortInUseError';
  }
}

export interface HealthServerExtras {
  /** `GET /ready` (P11-13). */
  ready?: () => Promise<Readiness>;
  /** `GET /metrics` in Prometheus format (P11-02); with a token, callers must send it as a bearer. */
  metrics?: { render: () => Promise<string>; token: string | null };
}

const sameSecret = (a: string, b: string) =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * Minimal local-only HTTP endpoint: `GET /health`, `/ready` and `/metrics`. It binds to
 * localhost by default; the worker exposes no user-facing API.
 */
export function startHealthServer(
  getHealth: () => Promise<WorkerHealth>,
  options: { host: string; port: number },
  extras: HealthServerExtras = {},
): Promise<HealthServer> {
  const server = http.createServer(async (req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(JSON.stringify(body));
    };
    if (req.method === 'GET' && req.url === '/ready' && extras.ready) {
      try {
        const readiness = await extras.ready();
        send(readiness.ready ? 200 : 503, readiness);
      } catch {
        send(500, { error: { code: 'internal_error', message: 'Readiness check failed' } });
      }
      return;
    }
    if (req.method === 'GET' && req.url === '/metrics' && extras.metrics) {
      const { token } = extras.metrics;
      if (token && !sameSecret(req.headers.authorization ?? '', `Bearer ${token}`)) {
        send(401, { error: { code: 'unauthorized', message: 'Send the metrics token as a bearer token' } });
        return;
      }
      const text = await extras.metrics.render();
      res.writeHead(200, { 'Content-Type': PROMETHEUS_CONTENT_TYPE, 'Cache-Control': 'no-store' });
      res.end(text);
      return;
    }
    if (req.method === 'GET' && req.url === '/health') {
      try {
        const health = await getHealth();
        send(health.status === 'ok' ? 200 : 503, health);
      } catch {
        send(500, { error: { code: 'internal_error', message: 'Health check failed' } });
      }
      return;
    }
    send(404, { error: { code: 'not_found', message: 'Not found' } });
  });

  return new Promise((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException) =>
      reject(err.code === 'EADDRINUSE' ? new HealthPortInUseError(options.host, options.port) : err);
    server.once('error', onError);
    server.listen(options.port, options.host, () => {
      server.off('error', onError);
      resolve({
        port: (server.address() as AddressInfo).port,
        close: () =>
          new Promise<void>((done) => {
            server.close(() => done());
            server.closeAllConnections();
          }),
      });
    });
  });
}
