import http from 'node:http';
import { describe, expect, it } from 'vitest';
import { PortInUseError, startHttpServer } from './server';
import { buildTestApp, silentLogger } from './test-helpers';

const fakeDb = { isConnected: () => true, ping: async () => ({ latencyMs: 0 }) };

function get(port: number, path: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port, path, agent: false }, (res) => {
        let body = '';
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      })
      .on('error', reject);
  });
}

describe('startHttpServer', () => {
  it('lets in-flight requests finish during graceful shutdown and then refuses new ones', async () => {
    let markReceived: () => void = () => undefined;
    const received = new Promise<void>((resolve) => (markReceived = resolve));
    const app = buildTestApp({
      db: fakeDb,
      configure: (a) => {
        a.get('/slow', async (_req, res) => {
          markReceived();
          await new Promise((resolve) => setTimeout(resolve, 300));
          res.json({ done: true });
        });
      },
    });
    const running = await startHttpServer(app, {
      host: '127.0.0.1',
      port: 0,
      shutdownTimeoutMs: 5_000,
      logger: silentLogger,
    });

    const inFlight = get(running.port, '/slow');
    await received; // the request is definitely in flight before shutdown starts
    const closed = running.close();

    const response = await inFlight;
    expect(response).toEqual({ status: 200, body: '{"done":true}' });
    await closed;
    await expect(get(running.port, '/health')).rejects.toThrow(/ECONNREFUSED/);
  });

  it('reports a clear error when the port is already in use', async () => {
    const app = buildTestApp({ db: fakeDb });
    const first = await startHttpServer(app, {
      host: '127.0.0.1',
      port: 0,
      shutdownTimeoutMs: 1_000,
      logger: silentLogger,
    });
    try {
      await expect(
        startHttpServer(app, {
          host: '127.0.0.1',
          port: first.port,
          shutdownTimeoutMs: 1_000,
          logger: silentLogger,
        }),
      ).rejects.toBeInstanceOf(PortInUseError);
    } finally {
      await first.close();
    }
  });
});
