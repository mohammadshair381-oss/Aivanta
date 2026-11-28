import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { DatabaseConnectionError, createDatabase } from './connection';
import type { DbLogger } from './logger';
import { SYSTEM_INFO_ID } from './models';
import { MONGODB_TEST_VERSION, type TestDatabase, createTestDatabase } from './testing';

function recordingLogger() {
  const entries: { level: string; obj: object; msg?: string }[] = [];
  const logger: DbLogger = {
    debug: (obj, msg) => entries.push({ level: 'debug', obj, msg }),
    info: (obj, msg) => entries.push({ level: 'info', obj, msg }),
    warn: (obj, msg) => entries.push({ level: 'warn', obj, msg }),
    error: (obj, msg) => entries.push({ level: 'error', obj, msg }),
  };
  return { logger, entries };
}

describe('createDatabase (replica set)', () => {
  let db: TestDatabase;
  const { logger, entries } = recordingLogger();

  beforeAll(async () => {
    db = await createTestDatabase(inject('mongoUri'), 'connection', {}, logger);
  });

  afterAll(async () => {
    await db.dropAndClose();
  });

  it('connects, pings and reports the server version', async () => {
    expect(db.isConnected()).toBe(true);
    const { latencyMs } = await db.ping();
    expect(latencyMs).toBeGreaterThanOrEqual(0);
    expect((await db.serverInfo()).version).toBe(MONGODB_TEST_VERSION);
    expect(entries.some((e) => e.msg === 'database connected')).toBe(true);
  });

  it('uses an isolated Mongoose instance with safe defaults', () => {
    expect(db.mongoose).not.toBe(mongoose);
    expect(db.mongoose.get('strictQuery')).toBe(true);
    expect(db.mongoose.get('sanitizeFilter')).toBe(true);
    expect(db.mongoose.get('runValidators')).toBe(true);
    expect(db.mongoose.get('autoIndex')).toBe(false);
    expect(mongoose.get('sanitizeFilter')).not.toBe(true);
  });

  it('neutralises query-operator injection ($ne) via sanitizeFilter', async () => {
    await db.models.SystemInfo.create({ _id: SYSTEM_INFO_ID, product: 'TriggerX', installedAt: new Date() });
    // A request body like {"_id":{"$ne":"nothing"}} would match every document without sanitizing.
    const injected = JSON.parse('{"_id":{"$ne":"nothing"}}') as Record<string, unknown>;
    expect(db.mongoose.sanitizeFilter(structuredClone(injected))).toEqual({
      _id: { $eq: { $ne: 'nothing' } },
    });
    await expect(db.models.SystemInfo.findOne(injected)).rejects.toThrow(/Cast to string failed/);
    expect(await db.models.SystemInfo.findOne({ _id: SYSTEM_INFO_ID })).not.toBeNull();
  });

  it('runs schema validators on updates', async () => {
    await expect(
      db.models.SystemInfo.updateOne({ _id: SYSTEM_INFO_ID }, { $set: { product: 'x'.repeat(101) } }),
    ).rejects.toThrow(/maximum allowed length/);
  });

  it('supports multi-document transactions (replica set like Atlas)', async () => {
    const session = await db.connection.startSession();
    try {
      await session.withTransaction(async () => {
        await db.models.SystemInfo.updateOne(
          { _id: SYSTEM_INFO_ID },
          { $set: { product: 'TriggerX 2' } },
          { session },
        );
      });
    } finally {
      await session.endSession();
    }
    expect((await db.models.SystemInfo.findById(SYSTEM_INFO_ID))?.product).toBe('TriggerX 2');
  });
});

describe('createDatabase (failure handling)', () => {
  it('retries, then fails with a redacted error and redacted logs', async () => {
    const { logger, entries } = recordingLogger();
    const db = createDatabase(
      {
        uri: 'mongodb://admin:SuperSecretPw@127.0.0.1:1/?directConnection=true',
        dbName: 'unreachable',
        serverSelectionTimeoutMS: 300,
        connectRetries: 2,
        connectRetryDelayMs: 10,
      },
      logger,
    );

    const error = await db.connect().catch((err: unknown) => err);
    expect(error).toBeInstanceOf(DatabaseConnectionError);
    expect(String((error as Error).message)).toContain('after 2 attempt(s)');
    expect(String((error as Error).message)).not.toContain('SuperSecretPw');
    expect(db.host).toBe('127.0.0.1:1');

    const attempts = entries.filter((e) => e.level === 'warn');
    expect(attempts).toHaveLength(2);
    expect(JSON.stringify(entries)).not.toContain('SuperSecretPw');
    expect(db.isConnected()).toBe(false);
    await expect(db.ping()).rejects.toThrow(DatabaseConnectionError);
    await db.disconnect();
  });

  it('disconnect is idempotent', async () => {
    const db = await createTestDatabase(inject('mongoUri'), 'disconnect');
    await db.dropAndClose();
    await expect(db.disconnect()).resolves.toBeUndefined();
    expect(db.isConnected()).toBe(false);
  });
});
