// Shared setup for the scheduler integration tests: a prompt, schedule triggers and schedulers that
// run on a fake clock against the in-memory replica set.
import { DEFAULT_SCHEDULE_POLICY, type SchedulePolicy } from '@triggerx/core';
import {
  type Repositories,
  type RunDoc,
  type TriggerDoc,
  type TriggerScheduleDoc,
  createRepositories,
} from '@triggerx/db';
import type { TestDatabase } from '@triggerx/db/testing';
import { Types } from 'mongoose';
import pino from 'pino';
import { DEFAULT_SCHEDULER_CONFIG, type Scheduler, type SchedulerConfig, createScheduler } from './scheduler';

export const silent = pino({ level: 'silent' });

export class FakeClock {
  constructor(private ms: number) {}
  now = () => new Date(this.ms);
  set(iso: string) {
    this.ms = Date.parse(iso);
  }
  advance(seconds: number) {
    this.ms += seconds * 1000;
  }
}

export async function createPrompt(repos: Repositories, ctx: { workspaceId: string }) {
  const id = new Types.ObjectId();
  await repos.prompts.create(ctx, {
    id,
    snapshot: {
      name: `Digest ${id.toString().slice(-6)}`,
      description: '',
      tags: [],
      systemPrompt: '',
      template: 'News for {{ when }}',
      variables: [
        { name: 'when', type: 'string', required: true, defaultValue: null, description: '', options: [] },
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
    },
    note: '',
    author: { id: null, name: 'Test' },
  });
  return id;
}

export interface ScheduleTriggerOptions {
  schedule: Partial<TriggerScheduleDoc>;
  policy?: Partial<SchedulePolicy>;
  nextFireAt: Date;
  createdAt?: Date;
  enabled?: boolean;
}

/** A schedule trigger whose input maps `when` to the slot time, as the wizard would save it. */
export async function createScheduleTrigger(
  db: TestDatabase,
  repos: Repositories,
  ctx: { workspaceId: string },
  promptId: Types.ObjectId,
  options: ScheduleTriggerOptions,
): Promise<TriggerDoc> {
  const id = new Types.ObjectId();
  const schedule: TriggerScheduleDoc = {
    kind: 'interval',
    cron: null,
    intervalSeconds: 60,
    runAt: null,
    timezone: 'UTC',
    startAt: null,
    endAt: null,
    maxRuns: null,
    ...DEFAULT_SCHEDULE_POLICY,
    ...options.policy,
    ...options.schedule,
  };
  const doc = await repos.triggers.create(
    ctx,
    id,
    {
      name: `Schedule ${id.toString().slice(-6)}`,
      description: '',
      tags: [],
      enabled: options.enabled ?? true,
      type: 'schedule',
      schedule,
      event: null,
      webhook: null,
      target: { type: 'prompt', id: promptId, versionPolicy: 'latest', version: null },
      inputMapping: { when: { source: 'template', template: '{{ trigger.firedAt }}' } },
      retry: { maxAttempts: 3, backoff: 'exponential', initialDelaySeconds: 30, maxDelaySeconds: 600 },
      timeoutSeconds: 300,
      concurrencyPolicy: 'allow',
      outputActions: [{ type: 'store' }],
      nextFireAt: options.nextFireAt,
      nextDueAt: options.enabled === false ? null : options.nextFireAt,
      updatedBy: null,
    },
    null,
  );
  // Interval slots sit on a grid anchored at the trigger's creation: pin it for exact slot times.
  const createdAt = options.createdAt ?? options.nextFireAt;
  // Raw driver call: Mongoose treats `createdAt` as immutable.
  await db.models.Trigger.collection.updateOne({ _id: id }, { $set: { createdAt } });
  return { ...doc, createdAt };
}

export function makeScheduler(
  db: TestDatabase,
  clock: FakeClock,
  config: Partial<SchedulerConfig> & { workerId: string },
  hooks: { afterRunsCreated?: (trigger: TriggerDoc) => void | Promise<void> } = {},
): Scheduler {
  return createScheduler({
    config: { ...DEFAULT_SCHEDULER_CONFIG, ...config },
    db,
    repos: createRepositories(db),
    logger: silent,
    now: clock.now,
    random: () => 0.5,
    afterRunsCreated: hooks.afterRunsCreated,
  });
}

export const slotsOf = (runs: Array<Pick<RunDoc, 'scheduledFor'>>) =>
  runs.map((r) => (r.scheduledFor as Date).toISOString()).sort();

export function everyMinute(fromIso: string, count: number): string[] {
  const start = Date.parse(fromIso);
  return Array.from({ length: count }, (_, i) => new Date(start + i * 60_000).toISOString());
}
