// Run statistics for monitoring and alerts (P11-01, P11-03).
import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { ensureIndexes } from '../indexes';
import { type TestDatabase, createTestDatabase } from '../testing';
import { createRepositories } from './index';

let db: TestDatabase;
let repos: ReturnType<typeof createRepositories>;
let ctx: { workspaceId: string };
const T = new Date('2026-11-30T12:00:00Z');
const ago = (m: number) => new Date(T.getTime() - m * 60_000);

async function run(fields: Record<string, unknown>) {
  const at = (fields.createdAt as Date | undefined) ?? ago(5);
  await db.connection.db!.collection('runs').insertOne({
    workspaceId: new Types.ObjectId(ctx.workspaceId),
    idempotencyKey: new Types.ObjectId().toString(),
    status: 'succeeded',
    deadLettered: false,
    error: null,
    ...fields,
    createdAt: at,
    updatedAt: at,
  });
}

beforeAll(async () => {
  db = await createTestDatabase(inject('mongoUri'), 'insights');
  await ensureIndexes(db);
  repos = createRepositories(db);
});
afterAll(async () => {
  await db.dropAndClose();
});
beforeEach(async () => {
  await db.connection.db!.collection('runs').deleteMany({});
  await db.connection.db!.collection('runAttempts').deleteMany({});
  ctx = { workspaceId: new Types.ObjectId().toString() };
});

describe('insights repository', () => {
  it('summarises a range: totals, percentiles, series, cost breakdowns and failing triggers', async () => {
    const trigger = new Types.ObjectId();
    const connectionId = new Types.ObjectId();
    for (let i = 1; i <= 10; i++) {
      await run({
        durationMs: i * 100,
        inputTokens: 10,
        outputTokens: 5,
        costMicroUsd: 1_000,
        model: i % 2 ? 'a' : 'b',
        provider: { connectionId, name: 'Main', type: 'openai' },
        createdAt: ago(i),
      });
    }
    await run({ status: 'failed', triggerId: trigger, triggerName: 'T', createdAt: ago(3) });
    await run({ status: 'queued', createdAt: ago(2) });
    await run({ status: 'succeeded', createdAt: ago(600) });

    const o = await repos.insights.runOverview(ctx, ago(60), T, { unit: 'minute', binSize: 5 });
    expect(o.totals).toMatchObject({
      runs: 12,
      succeeded: 10,
      failed: 1,
      finished: 11,
      costMicroUsd: 10_000,
    });
    expect(o.totals.p50DurationMs).toBeGreaterThanOrEqual(400);
    expect(o.totals.p95DurationMs).toBeGreaterThanOrEqual(900);
    expect(o.series.reduce((n, s) => n + Object.values(s.counts).reduce((a, b) => a + b, 0), 0)).toBe(12);
    expect(o.series.map((s) => s.at.getTime())).toEqual([...o.series.map((s) => s.at.getTime())].sort());
    expect(o.costByProvider[0]).toMatchObject({
      key: connectionId.toString(),
      label: 'Main',
      type: 'openai',
      runs: 10,
    });
    expect(o.costByModel.map((m) => m.label).sort()).toEqual(['No model', 'a', 'b']);
    expect(o.costByTrigger.find((t) => t.key === 'none')?.label).toBe('Run without a trigger');
    expect(o.topFailingTriggers).toEqual([{ triggerId: trigger, name: 'T', failed: 1, total: 1 }]);

    const empty = await repos.insights.runOverview(
      { workspaceId: new Types.ObjectId().toString() },
      ago(60),
      T,
      {
        unit: 'hour',
        binSize: 1,
      },
    );
    expect(empty.totals).toMatchObject({ runs: 0, p50DurationMs: null, p95DurationMs: null });
  });

  it('answers the alert questions', async () => {
    const t1 = new Types.ObjectId();
    const t2 = new Types.ObjectId();
    for (let i = 0; i < 3; i++)
      await run({ status: 'failed', triggerId: t1, triggerName: 'One', createdAt: ago(10 - i) });
    await run({ status: 'failed', triggerId: t2, triggerName: 'Two', createdAt: ago(10) });
    await run({ status: 'succeeded', triggerId: t2, triggerName: 'Two', createdAt: ago(5) });
    await run({ status: 'failed', deadLettered: true, createdAt: ago(4) });
    await run({ status: 'failed', error: { category: 'permission', message: 'no' }, createdAt: ago(4) });
    await run({ status: 'succeeded', costMicroUsd: 1_234, createdAt: ago(1) });

    expect((await repos.insights.failingStreaks(ctx, 3, ago(60), null)).map((s) => s.name)).toEqual(['One']);
    expect(await repos.insights.failingStreaks(ctx, 2, ago(60), t2.toString())).toEqual([]);
    expect(await repos.insights.failingStreaks(ctx, 4, ago(60), null)).toEqual([]);
    expect(await repos.insights.finishedSince(ctx, ago(60))).toEqual({ finished: 8, failed: 6 });
    expect(await repos.insights.deadLetteredSince(ctx, ago(60))).toBe(1);
    expect(await repos.insights.providerAuthErrorsSince(ctx, ago(60))).toBe(1);
    expect(await repos.insights.costBetween(ctx, ago(60), T)).toBe(1_234);

    await db.connection.db!.collection('runAttempts').insertMany([
      {
        workspaceId: new Types.ObjectId(ctx.workspaceId),
        runId: new Types.ObjectId(),
        number: 2,
        recovered: true,
        startedAt: ago(3),
      },
      {
        workspaceId: new Types.ObjectId(ctx.workspaceId),
        runId: new Types.ObjectId(),
        number: 1,
        recovered: false,
        startedAt: ago(3),
      },
    ]);
    expect(await repos.insights.reExecutions(ctx, ago(60), T)).toBe(1);
  });
});
