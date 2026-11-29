// Turning a trigger firing into a queued run (P6-09). Shared by the API (manual "Run now",
// inbound webhooks) and, from Phases 7–8, the worker (schedule slots, event chains), so every
// path resolves inputs and deduplicates the same way.
import { type FiringContext, type InputMapping, resolveInputMapping, resolveValues } from '@triggerx/core';
import type { ClientSession, Types } from 'mongoose';
import type { RunDoc, TriggerDoc } from './models';
import { type WorkspaceContext, toObjectId } from './repositories/ids';
import type { NewRun, RunRepository } from './repositories/runs';
import type { TriggerRepository } from './repositories/triggers';
import { type TargetRepositories, lookupTarget } from './targets';

/** The repositories a firing needs (passed in, so the API and the worker share this code). */
export interface FiringRepositories extends TargetRepositories {
  runs: RunRepository;
  triggers: TriggerRepository;
}

/** The firing cannot produce a valid run (missing target, missing or invalid input values). */
export class FiringError extends Error {
  constructor(
    message: string,
    readonly issues: Array<{ variable?: string; message: string }> = [],
  ) {
    super(message);
    this.name = 'FiringError';
  }
}

export interface FireInput {
  trigger: TriggerDoc;
  source: TriggerDoc['type'];
  idempotencyKey: string;
  firedAt: Date;
  payload?: unknown;
  upstream?: FiringContext['upstream'];
  overrides?: Record<string, unknown>;
  chainDepth?: number;
  parentRunId?: Types.ObjectId | null;
  scheduledFor?: Date | null;
  createdBy?: string | null;
}

/**
 * Resolve a firing into the run document to insert: target version, mapped and typed input, and
 * the policies copied from the trigger. Throws `FiringError` when no valid run can be made.
 */
export async function prepareRun(
  repos: TargetRepositories,
  ctx: WorkspaceContext,
  input: FireInput,
): Promise<NewRun> {
  const { trigger } = input;
  const target = await lookupTarget(repos, ctx, {
    type: trigger.target.type,
    id: trigger.target.id.toString(),
    versionPolicy: trigger.target.versionPolicy,
    version: trigger.target.version ?? null,
  });
  if (!target.ok) throw new FiringError(target.message);
  if (target.archived) throw new FiringError(`The target "${target.name}" is archived`);
  const context: FiringContext = {
    trigger: {
      id: trigger._id.toString(),
      name: trigger.name,
      type: trigger.type,
      firedAt: input.firedAt.toISOString(),
    },
    ...(input.payload !== undefined ? { payload: input.payload } : {}),
    ...(input.upstream ? { upstream: input.upstream } : {}),
  };
  const mapped = resolveInputMapping(trigger.inputMapping as InputMapping, context, input.overrides ?? {});
  const resolved = resolveValues(target.variables, mapped.values);
  const issues = [
    ...mapped.errors,
    ...resolved.errors.map((e) => ({ variable: e.variable, message: e.message })),
  ];
  if (issues.length) throw new FiringError('The input for this run is incomplete or invalid', issues);

  return {
    idempotencyKey: input.idempotencyKey,
    triggerId: trigger._id,
    triggerName: trigger.name,
    source: input.source,
    target: { type: trigger.target.type, id: trigger.target.id, name: target.name, version: target.version },
    maxAttempts: trigger.retry.maxAttempts,
    chainDepth: input.chainDepth ?? 0,
    parentRunId: input.parentRunId ?? null,
    // Only declared variables are kept: these are the values the target will render with.
    input: Object.fromEntries(
      target.variables.filter((v) => v.name in resolved.values).map((v) => [v.name, resolved.values[v.name]]),
    ),
    context: {
      ...(input.payload !== undefined ? { payload: input.payload } : {}),
      ...(input.upstream ? { upstream: input.upstream } : {}),
      ...(input.overrides && Object.keys(input.overrides).length ? { overrides: input.overrides } : {}),
    },
    scheduledFor: input.scheduledFor ?? null,
    retry: trigger.retry,
    timeoutSeconds: trigger.timeoutSeconds,
    concurrencyPolicy: trigger.concurrencyPolicy,
    outputActions: trigger.outputActions,
    createdBy: input.createdBy ? toObjectId(input.createdBy) : null,
  };
}

export async function fireTrigger(
  repos: FiringRepositories,
  ctx: WorkspaceContext,
  input: FireInput,
  options: { session?: ClientSession } = {},
): Promise<{ run: RunDoc; duplicate: boolean }> {
  const result = await repos.runs.createQueued(ctx, await prepareRun(repos, ctx, input), options.session);
  if (!result.duplicate) {
    await repos.triggers.recordFiring(ctx, input.trigger._id, input.firedAt, result.run.status);
  }
  return result;
}
