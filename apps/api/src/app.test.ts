import type { TestDatabase } from '@triggerx/db/testing';
import { apiErrorSchema, apiHealthSchema } from '@triggerx/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { WEB_ORIGIN, buildTestApp, openTestDatabase } from './test-helpers';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe('API app', () => {
  let db: TestDatabase;

  beforeAll(async () => {
    db = await openTestDatabase(inject('mongoUri'), 'api_app');
  });

  afterAll(async () => {
    await db.dropAndClose();
  });

  const appWith = async (options: Parameters<typeof buildTestApp>[1] = {}) =>
    (await buildTestApp(db, options)).app;

  describe('GET /health', () => {
    it('returns 200 with a live database check that matches the shared contract', async () => {
      const res = await request(await appWith()).get('/health');
      expect(res.status).toBe(200);
      const body = apiHealthSchema.parse(res.body);
      expect(body).toMatchObject({ service: 'api', status: 'ok', db: 'up', version: '0.0.0-test' });
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['x-powered-by']).toBeUndefined();
    });

    it('returns 503 degraded when the database is disconnected', async () => {
      const downDb = { isConnected: () => false, ping: async () => ({ latencyMs: 1 }) };
      const res = await request(await appWith({ db: downDb })).get('/health');
      expect(res.status).toBe(503);
      expect(apiHealthSchema.parse(res.body)).toMatchObject({ status: 'degraded', db: 'down' });
    });

    it('returns 503 when the database ping fails', async () => {
      const failingDb = { isConnected: () => true, ping: () => Promise.reject(new Error('socket closed')) };
      const res = await request(await appWith({ db: failingDb })).get('/health');
      expect(res.status).toBe(503);
      expect(res.body.db).toBe('down');
    });
  });

  describe('request ids', () => {
    it('generates a request id for every response', async () => {
      const res = await request(await appWith()).get('/health');
      expect(res.headers['x-request-id']).toMatch(UUID);
    });

    it('reuses a well-formed incoming id and replaces a malformed one', async () => {
      const app = await appWith();
      const reused = await request(app).get('/health').set('X-Request-Id', 'proxy-abc.123');
      expect(reused.headers['x-request-id']).toBe('proxy-abc.123');
      const replaced = await request(app).get('/health').set('X-Request-Id', 'bad id <script>');
      expect(replaced.headers['x-request-id']).toMatch(UUID);
    });
  });

  describe('error envelope', () => {
    it('returns 404 for unknown routes with the request id in the body', async () => {
      const res = await request(await appWith()).get('/nope');
      expect(res.status).toBe(404);
      const body = apiErrorSchema.parse(res.body);
      expect(body.error.code).toBe('not_found');
      expect(body.error.requestId).toBe(res.headers['x-request-id']);
    });

    it('rejects malformed JSON with 400 bad_request', async () => {
      const res = await request(await appWith())
        .post('/anything')
        .set('Content-Type', 'application/json')
        .send('{"broken":');
      expect(res.status).toBe(400);
      expect(apiErrorSchema.parse(res.body).error.code).toBe('bad_request');
    });

    // A small limit avoids streaming megabytes into an in-process server (ADR-012); the real 1 MB
    // default is verified against a separate API process in main.process.test.ts.
    it('rejects bodies over the configured limit with 413', async () => {
      const res = await request(await appWith({ jsonBodyLimit: '1kb' }))
        .post('/anything')
        .set('Content-Type', 'application/json')
        .send(JSON.stringify({ data: 'x'.repeat(2_000) }));
      expect(res.status).toBe(413);
      expect(res.body.error.code).toBe('payload_too_large');
    });

    it('hides internal error details outside development (sync and async handlers)', async () => {
      const app = await appWith({
        config: { nodeEnv: 'production' },
        configure: (a) => {
          a.get('/boom', () => {
            throw new Error('secret internal detail');
          });
          a.get('/boom-async', async () => {
            await Promise.resolve();
            throw new Error('secret async detail');
          });
        },
      });
      for (const path of ['/boom', '/boom-async']) {
        const res = await request(app).get(path);
        expect(res.status).toBe(500);
        expect(apiErrorSchema.parse(res.body).error).toMatchObject({
          code: 'internal_error',
          message: 'Internal server error',
        });
        expect(JSON.stringify(res.body)).not.toContain('secret');
      }
    });

    it('includes the error message in development to aid debugging', async () => {
      const app = await appWith({
        config: { nodeEnv: 'development' },
        configure: (a) => {
          a.get('/boom', () => {
            throw new Error('dev detail');
          });
        },
      });
      const res = await request(app).get('/boom');
      expect(res.body.error.details).toEqual({ message: 'dev detail' });
    });
  });

  describe('HTTP hardening (P3-12)', () => {
    it('allows configured web origins only', async () => {
      const app = await appWith();
      const allowed = await request(app).get('/health').set('Origin', WEB_ORIGIN);
      expect(allowed.headers['access-control-allow-origin']).toBe(WEB_ORIGIN);
      expect(allowed.headers['access-control-allow-credentials']).toBe('true');
      const denied = await request(app).get('/health').set('Origin', 'https://evil.example');
      expect(denied.headers['access-control-allow-origin']).toBeUndefined();
    });

    it('sends strict security headers', async () => {
      const res = await request(await appWith()).get('/health');
      expect(res.headers['content-security-policy']).toContain("default-src 'none'");
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
      expect(res.headers['strict-transport-security']).toContain('max-age=');
      expect(res.headers['referrer-policy']).toBe('no-referrer');
    });

    it('serves OpenAPI docs only in development', async () => {
      const prod = await appWith();
      expect((await request(prod).get('/openapi.json')).status).toBe(404);
      const dev = await appWith({ config: { exposeDocs: true } });
      const doc = await request(dev).get('/openapi.json');
      expect(doc.status).toBe(200);
      expect(doc.body.openapi).toBe('3.1.0');
      expect(Object.keys(doc.body.paths)).toContain('/api/users/{id}');
      expect((await request(dev).get('/docs/')).status).toBe(200);
    });
  });
});
