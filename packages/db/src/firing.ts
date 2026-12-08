// Turning a trigger firing into a queued run (P6-09). Shared by the API (manual "Run now",
// inbound webhooks) and, from Phases 7–8, the worker (schedule slots, event chains), so every
// path resolves inputs and deduplicates the same way.
import { type FiringContext, type InputMapping, resolveInputMapping, resolveValues } from '@aivanta/core';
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
  const isAgent = trigger.target.type === 'agent_task';

  return {
    idempotencyKey: input.idempotencyKey,
    triggerId: trigger._id,
    triggerName: trigger.name,
    source: input.source,
    target: { type: trigger.target.type, id: trigger.target.id, name: target.name, version: target.version },
    // An agent acts on files and websites, so its run never repeats on its own (ADR-039).
    maxAttempts: isAgent ? 1 : trigger.retry.maxAttempts,
    chainDepth: input.chainDepth ?? 0,
    parentRunId: input.parentRunId ?? null,
    // Only declared variables are kept: these are the values the target will render with. An
    // automation that supplies the whole input (agent tasks) uses that instead.
    input:
      target.runInput ??
      Object.fromEntries(
        target.variables
          .filter((v) => v.name in resolved.values)
          .map((v) => [v.name, resolved.values[v.name]]),
      ),
    context: {
      ...(input.payload !== undefined ? { payload: input.payload } : {}),
      ...(input.upstream ? { upstream: input.upstream } : {}),
      ...(input.overrides && Object.keys(input.overrides).length ? { overrides: input.overrides } : {}),
    },
    scheduledFor: input.scheduledFor ?? null,
    retry: isAgent ? { ...trigger.retry, maxAttempts: 1 } : trigger.retry,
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
  // Also for a repeated request (same idempotency key): the first one may have stopped before
  // this write. The sync never moves the trigger backwards, so repeating it is harmless. The
  // repeat's own time is not the run's firing time, so the run's creation time stands in.
  await repos.triggers.syncLastRun(
    ctx,
    input.trigger._id,
    result.run,
    result.duplicate ? {} : { firedAt: input.firedAt, session: options.session },
  );
  return result;
}
