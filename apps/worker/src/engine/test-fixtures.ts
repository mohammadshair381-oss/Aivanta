// Shared setup for the engine integration tests: a Mock provider connection, prompts using it,
// queued runs (as triggers create them) and engines wired to the in-memory replica set.
import {
  type Repositories,
  type RunDoc,
  type TriggerDoc,
  createRepositories,
  ensureIndexes,
} from '@aivanta/db';
import type { TestDatabase } from '@aivanta/db/testing';
import {
  type ClaimedJob,
  type JobQueue,
  createMongoJobQueue,
  ensureQueueIndexes,
  runJob,
} from '@aivanta/queue';
import type { Db } from 'mongodb';
import { Types } from 'mongoose';
import pino from 'pino';
import { type Engine, type EngineConfig, createEngine } from './engine';
import type { ReviveConfig } from './revive';
import { createMaintenance } from './maintenance';
import { createPromptExecutor } from './prompt-executor';
import type { Mailer } from '../workflows/nodes';

export const silent = pino({ level: 'silent' });

export interface Harness {
  db: TestDatabase;
  repos: Repositories;
  queue: JobQueue;
  ctx: { workspaceId: string };
  connectionId: Types.ObjectId;
}

export async function prepare(
  db: TestDatabase,
  limits?: { maxConcurrent: number | null; requestsPerMinute: number | null },
): Promise<Harness> {
  await Promise.all(Object.values(db.connection.collections).map((c) => c.deleteMany({})));
  await ensureIndexes(db);
  await ensureQueueIndexes(db.connection.db as unknown as Db);
  const repos = createRepositories(db);
  const ctx = { workspaceId: new Types.ObjectId().toString() };
  const connectionId = new Types.ObjectId();
  await repos.providers.create(ctx, {
    id: connectionId,
    name: `Mock ${connectionId.toString().slice(-4)}`,
    type: 'mock',
    baseUrl: null,
    encryptedApiKey: null,
    keyPreview: null,
    defaultModel: 'mock-echo',
    defaultParams: { temperature: null, maxTokens: null, topP: null },
    ...(limits ? { limits } : {}),
    enabled: true,
    createdBy: null,
  });
  const queue = createMongoJobQueue(db.connection.db as unknown as Db);
  return { db, repos, queue, ctx, connectionId };
}

/** A prompt on the Mock connection; `model` picks the mock behaviour (mock-echo, mock-slow, mock-error-*). */
export async function createPrompt(h: Harness, model = 'mock-echo', outputFormat: 'text' | 'json' = 'text') {
  const id = new Types.ObjectId();
  await h.repos.prompts.create(h.ctx, {
    id,
    snapshot: {
      name: `Prompt ${id.toString().slice(-6)}`,
      description: '',
      tags: [],
      systemPrompt: 'Be brief.',
      template: 'Summarise {{ topic }}',
      variables: [
        { name: 'topic', type: 'string', required: true, defaultValue: null, description: '', options: [] },
      ],
      settings: {
        connectionId: h.connectionId,
        model,
        temperature: null,
        maxTokens: null,
        topP: null,
        outputFormat,
        jsonSchema:
          outputFormat === 'json' ? { type: 'object', properties: { echo: { type: 'string' } } } : null,
      },
    },
    note: '',
    author: { id: null, name: 'Test' },
  });
  return id;
}

export interface RunOptions {
  promptId: Types.ObjectId;
  maxAttempts?: number;
  timeoutSeconds?: number;
  triggerId?: Types.ObjectId | null;
  concurrencyPolicy?: string;
  outputActions?: Array<Record<string, unknown>>;
  chainDepth?: number;
  key?: string;
  /** False: create the run only, as if the process crashed before enqueueing its job. */
  enqueue?: boolean;
}

/** A queued run plus its job, as a trigger firing creates them. */
export async function queueRun(h: Harness, options: RunOptions): Promise<RunDoc> {
  const { run } = await h.repos.runs.createQueued(h.ctx, {
    idempotencyKey: options.key ?? `test:${new Types.ObjectId().toString()}`,
    triggerId: options.triggerId ?? null,
    triggerName: options.triggerId ? 'Test trigger' : null,
    source: 'manual',
    target: { type: 'prompt', id: options.promptId, name: 'Prompt', version: 1 },
    maxAttempts: options.maxAttempts ?? 3,
    chainDepth: options.chainDepth ?? 0,
    parentRunId: null,
    input: { topic: 'the news' },
    context: {},
    scheduledFor: null,
    retry: {
      maxAttempts: options.maxAttempts ?? 3,
      backoff: 'fixed',
      initialDelaySeconds: 1,
      maxDelaySeconds: 1,
    },
    timeoutSeconds: options.timeoutSeconds ?? 30,
    concurrencyPolicy: options.concurrencyPolicy ?? 'allow',
    outputActions: options.outputActions ?? [{ type: 'store' }],
    createdBy: null,
  });
  if (options.enqueue !== false) {
    await h.queue.enqueue(
      runJob({
        id: run._id.toString(),
        workspaceId: h.ctx.workspaceId,
        maxAttempts: run.maxAttempts,
        targetType: run.target.type,
      }),
    );
  }
  return run;
}

export const ENGINE_DEFAULTS: Omit<EngineConfig, 'workerId'> = {
  concurrency: 4,
  leaseMs: 3_000,
  pollMs: 100,
  retentionDays: 30,
  maxChainDepth: 5,
};

export function startEngine(
  h: Harness,
  config: Partial<EngineConfig> & { workerId: string },
  extra: {
    fetch?: typeof fetch;
    resolveHost?: (host: string) => Promise<string[]>;
    mailer?: Mailer;
  } = {},
): Engine {
  const engine = createEngine({
    config: { ...ENGINE_DEFAULTS, ...config },
    queue: h.queue,
    repos: h.repos,
    executors: {
      prompt: createPromptExecutor({ repos: h.repos, keyring: null, resolveHost: extra.resolveHost }),
    },
    logger: silent,
    random: () => 0.5,
    ...(extra.fetch ? { fetch: extra.fetch } : {}),
    ...(extra.resolveHost ? { resolveHost: extra.resolveHost } : {}),
    ...(extra.mailer ? { mailer: extra.mailer } : {}),
  });
  engine.start();
  return engine;
}

/** `now` lets a test look ahead in time (the reconciler only acts on runs untouched for 10 s). */
export const maintenanceFor = (
  h: Harness,
  leaseMs = ENGINE_DEFAULTS.leaseMs,
  now?: () => Date,
  revive?: ReviveConfig,
) =>
  createMaintenance({
    config: {
      recoveryIntervalMs: 200,
      reconcileIntervalMs: 500,
      retentionIntervalMs: 60_000,
      retentionDays: 30,
      leaseMs,
      ...(revive ? { revive } : {}),
    },
    queue: h.queue,
    repos: h.repos,
    logger: silent,
    ...(now ? { now } : {}),
  });

export async function waitFor<T>(
  probe: () => Promise<T>,
  ok: (value: T) => boolean,
  timeoutMs = 15_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (ok(value)) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting; last value: ${JSON.stringify(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

export const getRun = (h: Harness, id: Types.ObjectId) => h.repos.execution.get(h.ctx, id) as Promise<RunDoc>;

export function eventTrigger(
  source: Types.ObjectId,
  promptId: Types.ObjectId,
): Omit<TriggerDoc, '_id' | 'workspaceId' | 'createdAt' | 'updatedAt'> {
  return {
    name: 'Follow-up',
    description: '',
    tags: [],
    enabled: true,
    type: 'event',
    schedule: null,
    event: { sourceTriggerId: source, on: 'success' },
    webhook: null,
    target: { type: 'prompt', id: promptId, versionPolicy: 'latest', version: null },
    inputMapping: { topic: { source: 'template', template: 'follow-up of {{ upstream.output }}' } },
    retry: { maxAttempts: 2, backoff: 'fixed', initialDelaySeconds: 1, maxDelaySeconds: 1 },
    timeoutSeconds: 30,
    concurrencyPolicy: 'allow',
    outputActions: [{ type: 'store' }],
    nextFireAt: null,
    nextDueAt: null,
    lastFiredAt: null,
    lastRunStatus: null,
    firedCount: 0,
    misfireCount: 0,
    lastMisfireAt: null,
    scheduleCompletedAt: null,
    lastScheduleError: null,
    schedulerFence: 0,
    deletedAt: null,
    createdBy: null,
    updatedBy: null,
  };
}

/**
 * Claim one specific run's job as a (soon dead) worker would. Other tests' jobs share the
 * collection, so any other job claimed on the way is handed straight back unchanged.
 */
export const claimRunJob = (h: Harness, runId: Types.ObjectId, workerId: string, leaseMs: number) =>
  claimJob(h, runId.toString(), workerId, leaseMs);

/** Claim one specific job (a run's, `post:<runId>`, `delivery:<id>`) the same way. */
export async function claimJob(h: Harness, id: string, workerId: string, leaseMs: number) {
  const others: ClaimedJob[] = [];
  try {
    for (;;) {
      const job = await h.queue.claim({ workerId, leaseMs });
      if (!job) throw new Error(`the job ${id} was not claimable`);
      if (job.id === id) return job;
      others.push(job);
    }
  } finally {
    for (const other of others) await h.queue.release(other.id, other.leaseToken, other.availableAt);
  }
}
