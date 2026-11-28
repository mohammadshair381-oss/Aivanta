import { type TestDatabase, createTestDatabase } from '@triggerx/db/testing';
import { apiErrorSchema, apiHealthSchema } from '@triggerx/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inject } from 'vitest';
import { buildTestApp } from './test-helpers';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe('API app', () => {
  let db: TestDatabase;

  beforeAll(async () => {
    db = await createTestDatabase(inject('mongoUri'), 'api_app');
  });

  afterAll(async () => {
    await db.dropAndClose();
  });

  describe('GET /health', () => {
    it('returns 200 with a live database check that matches the shared contract', async () => {
      const res = await request(buildTestApp({ db })).get('/health');
      expect(res.status).toBe(200);
      const body = apiHealthSchema.parse(res.body);
      expect(body).toMatchObject({ service: 'api', status: 'ok', db: 'up', version: '0.0.0-test' });
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['x-powered-by']).toBeUndefined();
    });

    it('returns 503 degraded when the database is disconnected', async () => {
      const db = { isConnected: () => false, ping: async () => ({ latencyMs: 1 }) };
      const res = await request(buildTestApp({ db })).get('/health');
      expect(res.status).toBe(503);
      expect(apiHealthSchema.parse(res.body)).toMatchObject({ status: 'degraded', db: 'down' });
    });

    it('returns 503 when the database ping fails', async () => {
      const db = { isConnected: () => true, ping: () => Promise.reject(new Error('socket closed')) };
      const res = await request(buildTestApp({ db })).get('/health');
      expect(res.status).toBe(503);
      expect(res.body.db).toBe('down');
    });
  });

  describe('request ids', () => {
    it('generates a request id for every response', async () => {
      const res = await request(buildTestApp({ db })).get('/health');
      expect(res.headers['x-request-id']).toMatch(UUID);
    });

    it('reuses a well-formed incoming id and replaces a malformed one', async () => {
      const app = buildTestApp({ db });
      const reused = await request(app).get('/health').set('X-Request-Id', 'proxy-abc.123');
      expect(reused.headers['x-request-id']).toBe('proxy-abc.123');
      const replaced = await request(app).get('/health').set('X-Request-Id', 'bad id <script>');
      expect(replaced.headers['x-request-id']).toMatch(UUID);
    });
  });

  describe('error envelope', () => {
    it('returns 404 for unknown routes with the request id in the body', async () => {
      const res = await request(buildTestApp({ db })).get('/nope');
      expect(res.status).toBe(404);
      const body = apiErrorSchema.parse(res.body);
      expect(body.error.code).toBe('not_found');
      expect(body.error.requestId).toBe(res.headers['x-request-id']);
    });

    it('rejects malformed JSON with 400 bad_request', async () => {
      const res = await request(buildTestApp({ db }))
        .post('/anything')
        .set('Content-Type', 'application/json')
        .send('{"broken":');
      expect(res.status).toBe(400);
      expect(apiErrorSchema.parse(res.body).error.code).toBe('bad_request');
    });

    // Uses a small limit: streaming a multi-megabyte body into a server that rejects it mid-upload,
    // with client and server in the same test process, intermittently crashes the Node worker on
    // Windows. The default 1 MB limit is verified against a real API process in main.process.test.ts.
    it('rejects bodies over the configured limit with 413', async () => {
      const res = await request(buildTestApp({ db, jsonBodyLimit: '1kb' }))
        .post('/anything')
        .set('Content-Type', 'application/json')
        .send(JSON.stringify({ data: 'x'.repeat(2_000) }));
      expect(res.status).toBe(413);
      expect(res.body.error.code).toBe('payload_too_large');
    });

    it('hides internal error details outside development (sync and async handlers)', async () => {
      const app = buildTestApp({
        db,
        nodeEnv: 'production',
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
        const body = apiErrorSchema.parse(res.body);
        expect(body.error).toMatchObject({ code: 'internal_error', message: 'Internal server error' });
        expect(JSON.stringify(res.body)).not.toContain('secret');
      }
    });

    it('includes the error message in development to aid debugging', async () => {
      const app = buildTestApp({
        db,
        nodeEnv: 'development',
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

  describe('CORS', () => {
    it('allows configured web origins only', async () => {
      const app = buildTestApp({ db });
      const allowed = await request(app).get('/health').set('Origin', 'http://localhost:5173');
      expect(allowed.headers['access-control-allow-origin']).toBe('http://localhost:5173');
      expect(allowed.headers['access-control-allow-credentials']).toBe('true');
      const denied = await request(app).get('/health').set('Origin', 'https://evil.example');
      expect(denied.headers['access-control-allow-origin']).toBeUndefined();
    });
  });
});
