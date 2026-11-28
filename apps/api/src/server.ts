import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Express } from 'express';
import type { Logger } from 'pino';

export interface RunningServer {
  server: http.Server;
  port: number;
  /** Stop accepting connections, let in-flight requests finish (up to the timeout), then resolve. */
  close(): Promise<void>;
}

export class PortInUseError extends Error {
  constructor(host: string, port: number) {
    super(
      `Port ${port} on ${host} is already in use. Stop the other process or set API_PORT to a free port.`,
    );
    this.name = 'PortInUseError';
  }
}

export function startHttpServer(
  app: Express,
  options: { host: string; port: number; shutdownTimeoutMs: number; logger: Logger },
): Promise<RunningServer> {
  const server = http.createServer(app);
  server.keepAliveTimeout = 5_000;

  return new Promise((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      reject(err.code === 'EADDRINUSE' ? new PortInUseError(options.host, options.port) : err);
    };
    server.once('error', onError);
    server.listen(options.port, options.host, () => {
      server.off('error', onError);
      const { port } = server.address() as AddressInfo;
      options.logger.info({ host: options.host, port }, 'api listening');

      let closing: Promise<void> | undefined;
      resolve({
        server,
        port,
        close() {
          closing ??= new Promise<void>((done) => {
            const forceTimer = setTimeout(() => {
              options.logger.warn(
                { timeoutMs: options.shutdownTimeoutMs },
                'forcing open connections closed',
              );
              server.closeAllConnections();
            }, options.shutdownTimeoutMs);
            forceTimer.unref();
            server.close(() => {
              clearTimeout(forceTimer);
              done();
            });
            server.closeIdleConnections();
          });
          return closing;
        },
      });
    });
  });
}
