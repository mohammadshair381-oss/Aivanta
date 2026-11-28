import { Writable } from 'node:stream';
import { createLogger } from '@triggerx/core/logger';
import { type TestDatabase, createTestDatabase } from '@triggerx/db/testing';
import { workerHealthSchema } from '@triggerx/shared';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { HealthPortInUseError, startHealthServer } from './health-server';
import { createWorker } from './worker';

function capturingLogger() {
  const lines: Record<string, unknown>[] = [];
  const destination = new Writable({
    write(chunk, _enc, cb) {
      for (const line of String(chunk).split('\n').filter(Boolean)) lines.push(JSON.parse(line));
      cb();
    },
  });
  return { logger: createLogger({ service: 'worker-test', level: 'debug', destination }), lines };
}

const baseConfig = {
  workerId: 'test-worker',
  heartbeatIntervalMs: 1_000,
  healthHost: '127.0.0.1',
  healthPort: 0,
  shutdownGraceMs: 1_000,
};

describe('createWorker', () => {
  let db: TestDatabase;

  beforeAll(async () => {
    db = await createTestDatabase(inject('mongoUri'), 'worker');
  });

  afterAll(async () => {
    await db.dropAndClose();
  });

  it('serves /health on localhost and heartbeats on its interval', async () => {
    const { logger, lines } = capturingLogger();
    const worker = createWorker({
      config: { ...baseConfig, heartbeatIntervalMs: 1_000 },
      db,
      logger,
      version: '9.9.9',
    });
    const { healthPort } = await worker.start();
    try {
      const res = await fetch(`http://127.0.0.1:${healthPort}/health`);
      expect(res.status).toBe(200);
      const health = workerHealthSchema.parse(await res.json());
      expect(health).toMatchObject({
        service: 'worker',
        status: 'ok',
        db: 'up',
        workerId: 'test-worker',
        version: '9.9.9',
      });
      expect(health.lastHeartbeatAt).not.toBeNull();

      // One heartbeat at start + at least two interval heartbeats (condition-based, not sleep-based).
      const beats = () => lines.filter((l) => l.msg === 'worker heartbeat');
      await vi.waitFor(() => expect(beats().length).toBeGreaterThanOrEqual(3), {
        timeout: 15_000,
        interval: 100,
      });
      expect(beats()[0]).toMatchObject({ workerId: 'test-worker', db: 'up' });

      const notFound = await fetch(`http://127.0.0.1:${healthPort}/anything`);
      expect(notFound.status).toBe(404);
    } finally {
      await worker.stop('test');
    }
    await expect(fetch(`http://127.0.0.1:${healthPort}/health`)).rejects.toThrow();
    expect(lines.some((l) => l.msg === 'worker stopped')).toBe(true);
  });

  it('reports degraded health and warns when the database is down', async () => {
    const { logger, lines } = capturingLogger();
    const downDb = { isConnected: () => false, ping: async () => ({}) };
    const worker = createWorker({ config: baseConfig, db: downDb, logger, version: '1.0.0' });
    const { healthPort } = await worker.start();
    try {
      const res = await fetch(`http://127.0.0.1:${healthPort}/health`);
      expect(res.status).toBe(503);
      expect(workerHealthSchema.parse(await res.json())).toMatchObject({ status: 'degraded', db: 'down' });
      expect(
        lines.some((l) => l.msg === 'worker heartbeat: database unavailable' && l.level === 'warn'),
      ).toBe(true);
    } finally {
      await worker.stop('test');
    }
  });

  it('stop is idempotent', async () => {
    const { logger } = capturingLogger();
    const worker = createWorker({ config: baseConfig, db, logger, version: '1.0.0' });
    await worker.start();
    await worker.stop('first');
    await expect(worker.stop('second')).resolves.toBeUndefined();
  });
});

describe('startHealthServer', () => {
  it('reports a clear error when the port is taken', async () => {
    const health = async () => {
      throw new Error('unused');
    };
    const first = await startHealthServer(health, { host: '127.0.0.1', port: 0 });
    try {
      await expect(startHealthServer(health, { host: '127.0.0.1', port: first.port })).rejects.toBeInstanceOf(
        HealthPortInUseError,
      );
    } finally {
      await first.close();
    }
  });
});
