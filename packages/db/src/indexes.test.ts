import { Schema } from 'mongoose';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { ensureIndexes, indexesInSync } from './indexes';
import { type TestDatabase, createTestDatabase } from './testing';

describe('ensureIndexes', () => {
  let db: TestDatabase;

  beforeAll(async () => {
    db = await createTestDatabase(inject('mongoUri'), 'indexes');
    const widgetSchema = new Schema({ workspaceId: String, name: String });
    widgetSchema.index({ workspaceId: 1, name: 1 }, { unique: true });
    db.connection.model('Widget', widgetSchema);
  });

  afterAll(async () => {
    await db.dropAndClose();
  });

  it('creates declared indexes idempotently and reports sync state', async () => {
    expect(await indexesInSync(db)).toBe(false);

    const first = await ensureIndexes(db);
    const widget = first.find((r) => r.model === 'Widget');
    expect(widget?.created).toHaveLength(1);
    expect(await indexesInSync(db)).toBe(true);

    const second = await ensureIndexes(db);
    expect(second.every((r) => r.created.length === 0)).toBe(true);

    const indexes = await db.connection.collection('widgets').indexes();
    expect(indexes.find((i) => i.name === 'workspaceId_1_name_1')?.unique).toBe(true);
  });

  it('reports extraneous indexes and only drops them with prune', async () => {
    await db.connection.collection('widgets').createIndex({ legacy: 1 });
    expect(await indexesInSync(db)).toBe(false);

    const report = await ensureIndexes(db);
    expect(report.find((r) => r.model === 'Widget')?.extraneous).toEqual(['legacy_1']);
    expect((await db.connection.collection('widgets').indexes()).some((i) => i.name === 'legacy_1')).toBe(
      true,
    );

    const pruned = await ensureIndexes(db, { prune: true });
    expect(pruned.find((r) => r.model === 'Widget')?.dropped).toEqual(['legacy_1']);
    expect(await indexesInSync(db)).toBe(true);
  });
});
