import { describe, expect, it } from 'vitest';
import { apiErrorSchema, apiHealthSchema, workerHealthSchema } from '../index';

describe('apiHealthSchema', () => {
  const valid = {
    service: 'api',
    status: 'ok',
    version: '0.1.0',
    db: 'up',
    uptimeSeconds: 12.5,
    timestamp: '2026-11-28T10:00:00.000Z',
  };

  it('accepts a valid health payload', () => {
    expect(apiHealthSchema.parse(valid)).toEqual(valid);
  });

  it('rejects unknown statuses and bad timestamps', () => {
    expect(apiHealthSchema.safeParse({ ...valid, status: 'great' }).success).toBe(false);
    expect(apiHealthSchema.safeParse({ ...valid, db: 'maybe' }).success).toBe(false);
    expect(apiHealthSchema.safeParse({ ...valid, timestamp: 'yesterday' }).success).toBe(false);
    expect(apiHealthSchema.safeParse({ ...valid, uptimeSeconds: -1 }).success).toBe(false);
  });
});

describe('workerHealthSchema', () => {
  it('allows a null lastHeartbeatAt before the first heartbeat', () => {
    const payload = {
      service: 'worker',
      status: 'degraded',
      version: '0.1.0',
      workerId: 'host-123',
      db: 'down',
      uptimeSeconds: 0,
      lastHeartbeatAt: null,
      scheduler: { enabled: true, role: 'standby', leaderToken: null, lastTickAt: null, lagMs: null },
      timestamp: '2026-11-28T10:00:00.000Z',
    };
    expect(workerHealthSchema.parse(payload)).toEqual(payload);
  });
});

describe('apiErrorSchema', () => {
  it('accepts the uniform envelope and rejects unknown codes', () => {
    const envelope = { error: { code: 'not_found', message: 'Route not found', requestId: 'abc' } };
    expect(apiErrorSchema.parse(envelope)).toEqual(envelope);
    expect(
      apiErrorSchema.safeParse({ error: { code: 'teapot', message: 'x', requestId: 'abc' } }).success,
    ).toBe(false);
  });
});
