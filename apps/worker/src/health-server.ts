import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { WorkerHealth } from '@triggerx/shared';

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

/** Minimal local-only HTTP endpoint: `GET /health`. The worker exposes no user-facing API. */
export function startHealthServer(
  getHealth: () => Promise<WorkerHealth>,
  options: { host: string; port: number },
): Promise<HealthServer> {
  const server = http.createServer(async (req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(body));
    };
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
