import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { FiringError, fireTrigger } from '../firing';
import { ensureIndexes } from '../indexes';
import type { PromptSnapshotDoc, TriggerDoc } from '../models';
import { type TestDatabase, createTestDatabase } from '../testing';
import { type TriggerWrite, createRepositories } from './index';

let db: TestDatabase;
let repos: ReturnType<typeof createRepositories>;
let ctx: { workspaceId: string };
let other: { workspaceId: string };
const author = { id: null, name: 'Ada' };
const NOW = new Date('2099-01-01T09:00:00Z');

const promptSnapshot = (template: string): PromptSnapshotDoc => ({
  name: 'Digest',
  description: '',
  tags: [],
  systemPrompt: '',
  template,
  variables: [
    { name: 'topic', type: 'string', required: true, defaultValue: null, description: '', options: [] },
    { name: 'count', type: 'number', required: false, defaultValue: '3', description: '', options: [] },
  ],
  settings: {
    connectionId: null,
    model: null,
    temperature: null,
    maxTokens: null,
    topP: null,
    outputFormat: 'text',
    jsonSchema: null,
  },
});

let promptCount = 0;
async function createPrompt(c: { workspaceId: string }) {
  const id = new Types.ObjectId();
  promptCount += 1;
  // Prompt names are unique per workspace; the first one keeps the plain name.
  const name = promptCount === 1 ? 'Digest' : `Digest ${promptCount}`;
  await repos.prompts.create(c, {
    id,
    snapshot: { ...promptSnapshot('{{ topic }} x{{ count }}'), name },
    note: '',
    author,
  });
  return id;
}

function triggerWrite(promptId: Types.ObjectId, overrides: Partial<TriggerWrite> = {}): TriggerWrite {
  return {
    name: 'Inbox hook',
    description: '',
    tags: [],
    enabled: true,
    type: 'webhook',
    schedule: null,
    event: null,
    webhook: {
      tokenHash: 'a'.repeat(64),
      encryptedToken: 'v1.x',
      encryptedSecret: 'v1.y',
      requireSignature: false,
    },
    target: { type: 'prompt', id: promptId, versionPolicy: 'latest', version: null },
    inputMapping: { topic: { source: 'template', template: '{{ payload.subject }}' } },
    retry: { maxAttempts: 3, backoff: 'exponential', initialDelaySeconds: 30, maxDelaySeconds: 600 },
    timeoutSeconds: 300,
    concurrencyPolicy: 'allow',
    outputActions: [{ type: 'store' }],
    nextFireAt: null,
    nextDueAt: null,
    updatedBy: null,
    ...overrides,
  };
}

async function createTrigger(
  c: { workspaceId: string },
  overrides: Partial<TriggerWrite> = {},
): Promise<TriggerDoc> {
  const promptId = await createPrompt(c);
  return repos.triggers.create(c, new Types.ObjectId(), triggerWrite(promptId, overrides), null);
}

const fire = (trigger: TriggerDoc, key: string, payload: unknown, c = ctx) =>
  fireTrigger(repos, c, { trigger, source: 'webhook', idempotencyKey: key, firedAt: NOW, payload });

beforeAll(async () => {
  db = await createTestDatabase(inject('mongoUri'), 'triggers');
  await ensureIndexes(db);
  repos = createRepositories(db);
});

afterAll(async () => {
  await db.dropAndClose();
});

beforeEach(async () => {
  await Promise.all(Object.values(db.connection.collections).map((c) => c.deleteMany({})));
  const a = await db.models.Workspace.create({ name: 'A', slug: 'a' });
  const b = await db.models.Workspace.create({ name: 'B', slug: 'b' });
  ctx = { workspaceId: a._id.toString() };
  other = { workspaceId: b._id.toString() };
});

describe('firing a trigger (P6-09)', () => {
  it('creates a queued run with the resolved input and full snapshot', async () => {
    const trigger = await createTrigger(ctx);
    const { run, duplicate } = await fire(trigger, 'webhook:1', { subject: 'Release' });
    expect(duplicate).toBe(false);
    expect(run).toMatchObject({
      status: 'queued',
      attempt: 0,
      maxAttempts: 3,
      source: 'webhook',
      triggerName: 'Inbox hook',
      chainDepth: 0,
      input: { topic: 'Release', count: 3 },
      context: { payload: { subject: 'Release' } },
      target: { type: 'prompt', version: 1 },
    });
    const updated = await repos.triggers.get(ctx, trigger._id.toString());
    expect(updated).toMatchObject({ lastFiredAt: NOW, lastRunStatus: 'queued' });
  });

  it('deduplicates by idempotency key, also under concurrent deliveries', async () => {
    const trigger = await createTrigger(ctx);
    const results = await Promise.all(
      Array.from({ length: 10 }, () => fire(trigger, 'webhook:same', { subject: 'x' })),
    );
    expect(results.filter((r) => !r.duplicate)).toHaveLength(1);
    expect(new Set(results.map((r) => r.run._id.toString())).size).toBe(1);
    expect(await db.models.Run.countDocuments({ workspaceId: new Types.ObjectId(ctx.workspaceId) })).toBe(1);
    // The same key in another workspace is a different run.
    const theirs = await createTrigger(other, {
      webhook: { ...triggerWrite(new Types.ObjectId()).webhook!, tokenHash: 'b'.repeat(64) },
    });
    expect((await fire(theirs, 'webhook:same', { subject: 'x' }, other)).duplicate).toBe(false);
  });

  it('rejects firings whose input is incomplete, and archived or missing targets', async () => {
    const trigger = await createTrigger(ctx);
    const missing = await fire(trigger, 'k1', { nothing: true }).catch((e: unknown) => e);
    expect(missing).toBeInstanceOf(FiringError);
    expect((missing as FiringError).issues).toEqual([{ variable: 'topic', message: 'topic is required' }]);
    await repos.prompts.setArchived(ctx, trigger.target.id.toString(), true, null);
    await expect(fire(trigger, 'k2', { subject: 'x' })).rejects.toThrow(/archived/);
    expect(await db.models.Run.countDocuments({ workspaceId: new Types.ObjectId(ctx.workspaceId) })).toBe(0);
  });

  it('uses the variables of a pinned version and lets overrides win', async () => {
    const trigger = await createTrigger(ctx, {
      inputMapping: { topic: { source: 'static', value: 'pinned' } },
    });
    const promptId = trigger.target.id.toString();
    await repos.prompts.saveVersion(ctx, promptId, {
      baseVersion: 1,
      snapshot: { ...promptSnapshot('{{ topic }} only'), variables: [promptSnapshot('').variables[0]!] },
      note: '',
      author,
    });
    const pinned = (await repos.triggers.update(
      ctx,
      trigger._id.toString(),
      {
        target: { ...trigger.target, versionPolicy: 'pinned', version: 1 },
      },
      null,
    ))!;
    const { run } = await fireTrigger(repos, ctx, {
      trigger: pinned,
      source: 'manual',
      idempotencyKey: 'manual:1',
      firedAt: NOW,
      overrides: { count: 7 },
    });
    expect(run.target.version).toBe(1);
    expect(run.input).toEqual({ topic: 'pinned', count: 7 });
    expect(run.context).toEqual({ overrides: { count: 7 } });
  });
});

describe('trigger and run repositories (P6-01)', () => {
  it('finds webhook triggers by token hash across workspaces, but not deleted ones', async () => {
    const trigger = await createTrigger(other);
    expect((await repos.triggers.findByWebhookTokenHash('a'.repeat(64)))?._id).toEqual(trigger._id);
    await repos.triggers.softDelete(other, trigger._id.toString(), null);
    expect(await repos.triggers.findByWebhookTokenHash('a'.repeat(64))).toBeNull();
    expect(await repos.triggers.get(other, trigger._id.toString())).toBeNull();
  });

  it('keeps workspaces apart and lists dependents', async () => {
    const source = await createTrigger(ctx);
    const listener = await createTrigger(ctx, {
      type: 'event',
      webhook: null,
      event: { sourceTriggerId: source._id, on: 'success' },
      name: 'After inbox',
    });
    expect((await repos.triggers.dependents(ctx, source._id.toString())).map((t) => t.name)).toEqual([
      'After inbox',
    ]);
    expect(await repos.triggers.get(other, source._id.toString())).toBeNull();
    expect((await repos.triggers.list(other, { page: 1, pageSize: 50 })).total).toBe(0);
    await fire(source, 'k', { subject: 'x' });
    expect((await repos.runs.list(other, { page: 1, pageSize: 50 })).total).toBe(0);
    expect(
      (await repos.runs.list(ctx, { triggerId: source._id.toString(), page: 1, pageSize: 50 })).total,
    ).toBe(1);
    expect(listener.event?.on).toBe('success');
  });

  it('serves run lists from indexes', async () => {
    const trigger = await createTrigger(ctx);
    await fire(trigger, 'k', { subject: 'x' });
    const workspaceId = new Types.ObjectId(ctx.workspaceId);
    for (const [filter, sort] of [
      [{ workspaceId }, { createdAt: -1, _id: -1 }],
      [{ workspaceId, status: 'queued' }, { createdAt: -1 }],
      [{ workspaceId, triggerId: trigger._id }, { createdAt: -1 }],
      [{ workspaceId, idempotencyKey: 'k' }, {}],
    ] as const) {
      expect(JSON.stringify(await db.models.Run.find(filter).sort(sort).explain())).not.toContain('COLLSCAN');
    }
    expect(
      JSON.stringify(
        await db.models.Trigger.find({ workspaceId, deletedAt: null }).sort({ updatedAt: -1 }).explain(),
      ),
    ).not.toContain('COLLSCAN');
  });
});
