// Simplified automations, Phase 2 (ADR-042): the generalized automations model, one trigger per
// automation, adoption of legacy triggers, agent_task trigger targets, the reconciler's queries
// and migration 0004 (dry run first, additive and idempotent).
import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { adoptTrigger } from './adoption';
import { prepareRun } from './firing';
import { ensureIndexes } from './indexes';
import { adoptLegacyTriggers } from './migrations/0004-adopt-legacy-triggers';
import { MIGRATIONS_COLLECTION, dryRunMigrations, runMigrations } from './migrations';
import type { PromptSnapshotDoc, TriggerDoc } from './models';
import { type TriggerWrite, createRepositories } from './repositories';
import { agentRunInput, lookupTarget } from './targets';
import { type TestDatabase, createTestDatabase } from './testing';

/** The dry-run report of migration 0004, as the tests read it. */
interface Report0004 {
  adopt: unknown[];
  facebookBackfill: unknown[];
  duplicateTriggerOwners: unknown[];
  alreadyDone: { facebookAutomations: number; ownedTriggers: number };
}

let db: TestDatabase;
let repos: ReturnType<typeof createRepositories>;
let ctx: { workspaceId: string };
const NOW = new Date('2099-01-01T09:00:00Z');

const snapshot = (name: string, connectionId: Types.ObjectId | null): PromptSnapshotDoc => ({
  name,
  description: '',
  tags: [],
  systemPrompt: '',
  template: 'Hello',
  variables: [],
  settings: {
    connectionId,
    model: 'gemini-x',
    temperature: null,
    maxTokens: null,
    topP: null,
    outputFormat: 'text',
    jsonSchema: null,
  },
});

async function createPrompt(name: string, connectionId: Types.ObjectId | null = null) {
  const id = new Types.ObjectId();
  await repos.prompts.create(ctx, {
    id,
    snapshot: snapshot(name, connectionId),
    note: '',
    author: { id: null, name: 'Ada' },
  });
  return id;
}

function triggerWrite(target: TriggerWrite['target'], overrides: Partial<TriggerWrite> = {}): TriggerWrite {
  return {
    name: 'Morning digest',
    description: '',
    tags: [],
    enabled: true,
    type: 'manual',
    schedule: null,
    event: null,
    webhook: null,
    target,
    inputMapping: {},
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

const promptTrigger = async (name = 'Digest', overrides: Partial<TriggerWrite> = {}) => {
  const promptId = await createPrompt(
    `${name} prompt ${new Types.ObjectId().toString().slice(-6)}`,
    new Types.ObjectId(),
  );
  return repos.triggers.create(
    ctx,
    new Types.ObjectId(),
    triggerWrite(
      { type: 'prompt', id: promptId, versionPolicy: 'latest', version: null },
      { name, ...overrides },
    ),
    null,
  );
};

async function facebookAutomation(triggerId: Types.ObjectId, withEngine = true) {
  const id = new Types.ObjectId();
  await repos.automations.create(ctx, {
    id,
    triggerId,
    status: 'active',
    createdBy: null,
    name: 'Daily post',
    content: {
      source: 'Tips',
      category: '',
      language: 'English',
      tone: '',
      audience: '',
      instructions: '',
      hashtagCount: 2,
    },
    ai: { connectionId: new Types.ObjectId(), model: null },
    platform: 'facebook_page',
    accountId: new Types.ObjectId(),
    design: { mode: 'none', imageUrls: [] },
    approvalRequired: true,
    groups: [],
    ...(withEngine ? { engine: 'social_post' as const, planStatus: 'legacy' as const } : {}),
  });
  return id;
}

const Automation = () => db.models.Automation;
/** Creates through the Mongoose model on purpose (its validation is under test), from a partial document. */
const createAutomationDoc = (doc: Record<string, unknown>) =>
  Automation().create(doc as unknown as Parameters<ReturnType<typeof Automation>['create']>[0]);

beforeAll(async () => {
  db = await createTestDatabase(inject('mongoUri'), 'automations_phase2');
  await ensureIndexes(db);
  repos = createRepositories(db);
});
afterAll(async () => {
  await db.dropAndClose();
});
beforeEach(async () => {
  await Promise.all(Object.values(db.connection.collections).map((c) => c.deleteMany({})));
  const ws = await db.models.Workspace.create({ name: 'Default', slug: 'default' });
  ctx = { workspaceId: ws._id.toString() };
});

describe('automations model (ADR-042)', () => {
  it('requires the Facebook fields only for Facebook automations, and a trigger unless draft', async () => {
    const base = { workspaceId: new Types.ObjectId(ctx.workspaceId), name: 'x', status: 'draft' };
    // A document without an engine is a Facebook automation (pre-ADR-042): its fields are required.
    await expect(createAutomationDoc({ ...base, triggerId: new Types.ObjectId() })).rejects.toThrow(
      /content|accountId|platform/,
    );
    // A legacy or planned automation needs none of them.
    await expect(
      createAutomationDoc({
        ...base,
        engine: 'legacy',
        planStatus: 'legacy',
        triggerId: new Types.ObjectId(),
        targetSpec: { kind: 'legacy' },
      }),
    ).resolves.toBeTruthy();
    // A draft has no trigger yet; anything else must have one.
    await expect(
      createAutomationDoc({
        ...base,
        engine: 'agent_folder',
        planStatus: 'draft',
        targetSpec: { kind: 'folder', path: 'D:\\x' },
      }),
    ).resolves.toBeTruthy();
    await expect(
      createAutomationDoc({
        ...base,
        engine: 'agent_folder',
        planStatus: 'planned',
        targetSpec: { kind: 'folder' },
      }),
    ).rejects.toThrow(/triggerId/);
  });

  it('allows one automation per trigger (unique index), however many drafts have none', async () => {
    const triggerId = new Types.ObjectId();
    await facebookAutomation(triggerId);
    await expect(facebookAutomation(triggerId)).rejects.toMatchObject({ code: 11000 });
    const base = {
      workspaceId: new Types.ObjectId(ctx.workspaceId),
      name: 'd',
      status: 'draft',
      engine: 'answer',
      planStatus: 'draft',
    };
    await createAutomationDoc(base);
    await expect(createAutomationDoc(base)).resolves.toBeTruthy();
    const indexes = await Automation().collection.indexes();
    expect(indexes.find((i) => i.name === 'automation_trigger_unique')).toMatchObject({ unique: true });
    // The older non-unique index on the same keys stays (dropping it needs owner approval).
    expect(indexes.some((i) => i.name === 'workspaceId_1_triggerId_1')).toBe(true);
  });

  it('lists only Facebook automations for today\u2019s Automations page; listAll lists every engine', async () => {
    await facebookAutomation(new Types.ObjectId(), false);
    await facebookAutomation(new Types.ObjectId(), true);
    await repos.automations.createLegacy(ctx, {
      id: new Types.ObjectId(),
      name: 'Legacy',
      instruction: 'Runs the prompt "X"',
      triggerId: new Types.ObjectId(),
      legacyTarget: { type: 'prompt', id: new Types.ObjectId() },
      status: 'active',
      ai: null,
      createdBy: null,
    });
    expect(await repos.automations.list(ctx)).toHaveLength(2);
    expect(await repos.automations.listAll(ctx)).toHaveLength(3);
  });
});

describe('adopting legacy triggers', () => {
  it('turns a prompt trigger into a legacy automation once, keeping the prompt\u2019s AI connection', async () => {
    const connectionId = new Types.ObjectId();
    const promptId = await createPrompt('Weekly report', connectionId);
    const trigger = await repos.triggers.create(
      ctx,
      new Types.ObjectId(),
      triggerWrite(
        { type: 'prompt', id: promptId, versionPolicy: 'latest', version: null },
        { enabled: false, name: 'Weekly' },
      ),
      null,
    );
    expect(await adoptTrigger(repos, ctx, trigger)).toBe('adopted');
    const automation = await repos.automations.byTrigger(ctx, trigger._id);
    expect(automation).toMatchObject({
      name: 'Weekly',
      engine: 'legacy',
      planStatus: 'legacy',
      status: 'paused',
      instruction: 'Runs the prompt "Weekly report"',
      legacyTarget: { type: 'prompt' },
      ai: { connectionId, model: 'gemini-x' },
    });
    expect((await repos.triggers.get(ctx, trigger._id.toString()))?.managed).toBe(true);
    // Again: nothing new.
    const fresh = (await repos.triggers.get(ctx, trigger._id.toString())) as TriggerDoc;
    expect(await adoptTrigger(repos, ctx, fresh)).toBe('already_owned');
    expect(await repos.automations.listAll(ctx)).toHaveLength(1);
  });

  it('never adopts automation-owned or deleted triggers', async () => {
    const social = await repos.triggers.create(
      ctx,
      new Types.ObjectId(),
      triggerWrite({ type: 'social_post', id: new Types.ObjectId(), versionPolicy: 'latest', version: null }),
      null,
    );
    expect(await adoptTrigger(repos, ctx, social)).toBe('skipped');
    const deleted = await promptTrigger('Gone');
    await repos.triggers.softDelete(ctx, deleted._id.toString(), null);
    const deletedDoc = (await db.connection
      .collection('triggers')
      .findOne({ _id: deleted._id })) as unknown as TriggerDoc;
    expect(deletedDoc.deletedAt).toBeInstanceOf(Date);
    expect(await adoptTrigger(repos, ctx, deletedDoc)).toBe('skipped');
    expect(await repos.automations.listAll(ctx)).toHaveLength(0);
  });
});

describe('agent_task trigger targets', () => {
  async function agentAutomation(plan: Record<string, unknown> | null) {
    const id = new Types.ObjectId();
    await createAutomationDoc({
      _id: id,
      workspaceId: new Types.ObjectId(ctx.workspaceId),
      name: 'Summarize sales',
      status: 'active',
      engine: 'agent_folder',
      planStatus: 'planned',
      targetSpec: { kind: 'folder', path: 'D:\\Aivanta-OpenCode-Test' },
      instruction: 'Every weekday at 9am, summarize sales.csv into summary.md',
      plan,
      triggerId: new Types.ObjectId(),
    });
    return id;
  }

  it('resolves to the automation and builds the run input from its instruction and plan', async () => {
    const id = await agentAutomation({
      verification: [{ type: 'file_contains', path: 'summary.md', text: 'Total', url: '' }],
    });
    const lookup = await lookupTarget(repos, ctx, {
      type: 'agent_task',
      id: id.toString(),
      versionPolicy: 'latest',
      version: null,
    });
    expect(lookup).toMatchObject({
      ok: true,
      name: 'Summarize sales',
      // A planned folder task (ADR-044): its folder, steps, limits and host checks.
      runInput: {
        instruction: 'Every weekday at 9am, summarize sales.csv into summary.md',
        check: null,
        folder: {
          path: 'D:\\Aivanta-OpenCode-Test',
          steps: [],
          constraints: [],
          checks: [{ type: 'file_contains', path: 'summary.md', text: 'Total' }],
        },
      },
    });
    // Older agent tasks: the instruction and the exact-text check only.
    expect(agentRunInput({ instruction: 'x', plan: null })).toEqual({ instruction: 'x', check: null });
    expect(
      agentRunInput({
        instruction: 'x',
        plan: { verification: [{ type: 'file_contains', path: 'a.txt', text: 'hi' }] },
      }),
    ).toEqual({ instruction: 'x', check: { path: 'a.txt', content: 'hi' } });
  });

  it('refuses a target whose automation runs a different engine', async () => {
    const facebookId = await facebookAutomation(new Types.ObjectId());
    const lookup = await lookupTarget(repos, ctx, {
      type: 'agent_task',
      id: facebookId.toString(),
      versionPolicy: 'latest',
      version: null,
    });
    expect(lookup).toMatchObject({ ok: false, field: 'id' });
  });

  it('fires one attempt only, whatever the trigger says, with the automation\u2019s input', async () => {
    const id = await agentAutomation(null);
    const trigger = await repos.triggers.create(
      ctx,
      new Types.ObjectId(),
      triggerWrite({ type: 'agent_task', id, versionPolicy: 'latest', version: null }, { managed: true }),
      null,
    );
    const run = await prepareRun(repos, ctx, {
      trigger,
      source: 'manual',
      idempotencyKey: 'k1',
      firedAt: NOW,
    });
    expect(run.maxAttempts).toBe(1);
    expect(run.retry.maxAttempts).toBe(1);
    expect(run.input).toEqual({
      instruction: 'Every weekday at 9am, summarize sales.csv into summary.md',
      check: null,
      folder: { path: 'D:\\Aivanta-OpenCode-Test', steps: [], constraints: [], checks: [] },
    });
    expect(run.target).toMatchObject({ type: 'agent_task', name: 'Summarize sales' });
  });
});

describe('reconciler queries', () => {
  it('finds managed triggers no automation owns, and automations whose trigger is gone', async () => {
    const owned = await promptTrigger('Owned');
    await adoptTrigger(repos, ctx, owned);
    const orphan = await promptTrigger('Orphan', { managed: true });
    expect((await repos.triggers.managedWithoutOwner(10)).map((t) => t.name)).toEqual(['Orphan']);
    await repos.triggers.softDelete(ctx, owned._id.toString(), null);
    const missing = await repos.automations.withMissingTrigger(10);
    expect(missing.map((a) => a.name)).toEqual(['Owned']);
    expect(orphan.managed).toBe(true);
  });

  it('finds agent runs still waiting, and only workers that can run agents', async () => {
    const at = new Date();
    await repos.runs.createQueued(ctx, {
      idempotencyKey: 'agent:1',
      triggerId: null,
      triggerName: null,
      source: 'manual',
      target: { type: 'agent_task', id: new Types.ObjectId(), name: 'A', version: null },
      maxAttempts: 1,
      chainDepth: 0,
      parentRunId: null,
      input: { instruction: 'x', check: null },
      context: {},
      scheduledFor: null,
      retry: { maxAttempts: 1, backoff: 'fixed', initialDelaySeconds: 1, maxDelaySeconds: 1 },
      timeoutSeconds: 60,
      concurrencyPolicy: 'allow',
      outputActions: [{ type: 'store' }],
      createdBy: null,
    });
    const waiting = await repos.execution.waitingAgentRuns(new Date(at.getTime() + 1000), 10);
    expect(waiting).toHaveLength(1);
    const base = {
      hostname: 'pc',
      pid: 1,
      version: '1',
      startedAt: at,
      lastHeartbeatAt: at,
      activeJobs: 0,
      rssMb: 1,
      status: 'running' as const,
    };
    await repos.execution.heartbeatWorker({ _id: 'hosted', ...base, capabilities: [] }, 60_000);
    expect(await repos.execution.capableWorkers('agent', new Date(at.getTime() - 1000))).toHaveLength(0);
    await repos.execution.heartbeatWorker({ _id: 'pc', ...base, capabilities: ['agent'] }, 60_000);
    expect(
      (await repos.execution.capableWorkers('agent', new Date(at.getTime() - 1000))).map((w) => w._id),
    ).toEqual(['pc']);
    expect(await repos.execution.failWaitingAgent(ctx, waiting[0]!, 60, at)).toBe(true);
    const failed = await repos.execution.get(ctx, waiting[0]!._id);
    expect(failed).toMatchObject({ status: 'failed', error: { category: 'worker_lost' } });
    expect(failed?.error?.message).toMatch(/Your PC's Aivanta worker was not available/);
    expect(await repos.execution.failWaitingAgent(ctx, waiting[0]!, 60, at)).toBe(false);
  });
});

describe('migration 0004-adopt-legacy-triggers', () => {
  it('dry run reports exactly what it would change and writes nothing', async () => {
    const triggerA = await promptTrigger('Digest A');
    const socialTrigger = await repos.triggers.create(
      ctx,
      new Types.ObjectId(),
      triggerWrite(
        { type: 'social_post', id: new Types.ObjectId(), versionPolicy: 'latest', version: null },
        { name: 'Post' },
      ),
      null,
    );
    await facebookAutomation(socialTrigger._id, false);
    const before = JSON.stringify(
      await Promise.all([
        db.connection.collection('automations').find({}).toArray(),
        db.connection.collection('triggers').find({}).toArray(),
      ]),
    );
    const [entry] = (await dryRunMigrations(db, [adoptLegacyTriggers])) as Array<{ report: Report0004 }>;
    expect(entry!.report.adopt).toEqual([
      expect.objectContaining({
        triggerId: triggerA._id.toString(),
        triggerName: 'Digest A',
        newAutomation: expect.objectContaining({ status: 'active' }),
      }),
    ]);
    expect(entry!.report.facebookBackfill).toEqual([
      expect.objectContaining({
        name: 'Daily post',
        set: expect.objectContaining({ engine: 'social_post', planStatus: 'legacy' }),
      }),
    ]);
    expect(entry!.report.duplicateTriggerOwners).toEqual([]);
    const after = JSON.stringify(
      await Promise.all([
        db.connection.collection('automations').find({}).toArray(),
        db.connection.collection('triggers').find({}).toArray(),
      ]),
    );
    expect(after).toBe(before);
    expect(await db.connection.collection(MIGRATIONS_COLLECTION).countDocuments({})).toBe(0);
  });

  it('applies additively and idempotently: nothing deleted, re-running changes nothing', async () => {
    const triggerA = await promptTrigger('Digest A');
    const socialTrigger = await repos.triggers.create(
      ctx,
      new Types.ObjectId(),
      triggerWrite(
        { type: 'social_post', id: new Types.ObjectId(), versionPolicy: 'latest', version: null },
        { name: 'Post' },
      ),
      null,
    );
    const fbId = await facebookAutomation(socialTrigger._id, false);
    const runsBefore = await db.connection.collection('runs').countDocuments({});
    await runMigrations(db, [adoptLegacyTriggers]);
    const fb = await db.connection.collection('automations').findOne({ _id: fbId });
    expect(fb).toMatchObject({
      engine: 'social_post',
      planStatus: 'legacy',
      targetSpec: { kind: 'facebook_page' },
    });
    const adopted = await repos.automations.byTrigger(ctx, triggerA._id);
    expect(adopted).toMatchObject({ engine: 'legacy', name: 'Digest A', status: 'active' });
    expect((await repos.triggers.get(ctx, triggerA._id.toString()))?.managed).toBe(true);
    expect((await repos.triggers.get(ctx, socialTrigger._id.toString()))?.managed).toBe(true);
    expect(await db.connection.collection('triggers').countDocuments({})).toBe(2);
    expect(await db.connection.collection('runs').countDocuments({})).toBe(runsBefore);
    // The plan of a second pass is empty.
    const report = (await adoptLegacyTriggers.dryRun!({
      db,
      logger: { debug() {}, info() {}, warn() {}, error() {} } as never,
    })) as Report0004;
    expect(report.adopt).toEqual([]);
    expect(report.facebookBackfill).toEqual([]);
    expect(report.alreadyDone).toEqual({ facebookAutomations: 1, ownedTriggers: 1 });
  });

  it('refuses to run while two automations share a trigger', async () => {
    const t = await promptTrigger('Shared');
    // Two owners of one trigger can exist only in data written before the unique index.
    await Automation().collection.dropIndex('automation_trigger_unique');
    await facebookAutomation(t._id);
    await facebookAutomation(t._id);
    const [entry] = (await dryRunMigrations(db, [adoptLegacyTriggers])) as Array<{ report: Report0004 }>;
    expect(entry!.report.duplicateTriggerOwners).toHaveLength(1);
    await expect(runMigrations(db, [adoptLegacyTriggers])).rejects.toThrow(
      /owned by more than one automation/,
    );
    await db.connection.collection('automations').deleteMany({});
    await ensureIndexes(db);
  });
});
