// Runs (Phases 6 and 8): list and detail, cancel and re-run. Execution itself happens in the
// worker; the API only changes run state through the same compare-and-set transitions.
import { randomUUID } from 'node:crypto';
import { type Repositories, isObjectId } from '@aivanta/db';
import { type JobQueue, runJob } from '@aivanta/queue';
import type { Types } from 'mongoose';
import type { RunDetail, RunListQuery, RunSummary, TriggerType } from '@aivanta/shared';
import type { Request } from 'express';
import { ConflictError, ForbiddenError, NotFoundError } from '../../errors';
import type { AuthContext } from '../../http/auth-context';
import type { AuditLog } from '../audit';
import { toRunDetail, toRunSummary } from './mapping';

interface Deps {
  repos: Repositories;
  queue: JobQueue;
  audit: AuditLog;
  now?: () => Date;
}

export function createRunsService({ repos, queue, audit, now = () => new Date() }: Deps) {
  const ctx = (auth: AuthContext) => ({ workspaceId: auth.workspaceId });

  /** Live names and types of the triggers these runs came from (only those, only two fields). */
  async function triggerLookup(auth: AuthContext, runs: Array<{ triggerId: Types.ObjectId | null }>) {
    const ids = [...new Set(runs.flatMap((r) => (r.triggerId ? [r.triggerId.toString()] : [])))];
    const all = ids.length ? await repos.triggers.names(ctx(auth), ids) : [];
    return {
      triggers: new Map(all.map((t) => [t._id.toString(), { name: t.name, type: t.type as TriggerType }])),
    };
  }

  async function load(auth: AuthContext, id: string) {
    const run = isObjectId(id) ? await repos.runs.get(ctx(auth), id) : null;
    if (!run) throw new NotFoundError('Run not found');
    return run;
  }

  async function detail(auth: AuthContext, id: string): Promise<RunDetail> {
    const run = await load(auth, id);
    const [attempts, logs, deliveries, steps, artifacts, workflowSteps, lookups] = await Promise.all([
      repos.execution.attempts(ctx(auth), run._id),
      repos.execution.logs(ctx(auth), run._id),
      repos.execution.deliveries(ctx(auth), run._id),
      repos.artifacts.steps(ctx(auth), run._id),
      repos.artifacts.forRun(ctx(auth), run._id),
      run.target.type === 'workflow' ? repos.workflows.steps(ctx(auth), run._id) : [],
      triggerLookup(auth, [run]),
    ]);
    return toRunDetail(run, lookups, { attempts, logs, deliveries, steps, artifacts, workflowSteps });
  }

  const record = (auth: AuthContext, req: Request, action: string, targetId: string, metadata = {}) =>
    audit.record(auth.workspaceId, req, {
      actorUserId: auth.userId,
      action,
      outcome: 'success',
      targetType: 'run',
      targetId,
      metadata,
    });

  return {
    async list(auth: AuthContext, query: RunListQuery): Promise<{ items: RunSummary[]; total: number }> {
      if (query.triggerId && !isObjectId(query.triggerId)) return { items: [], total: 0 };
      const result = await repos.runs.list(ctx(auth), {
        status: query.status,
        triggerId: query.triggerId,
        deadLettered: query.deadLettered === undefined ? undefined : query.deadLettered === 'true',
        targetType: query.targetType,
        page: query.page,
        pageSize: query.pageSize,
      });
      const lookups = await triggerLookup(auth, result.items);
      return { items: result.items.map((run) => toRunSummary(run, lookups)), total: result.total };
    },

    get: detail,

    /** P8-05: a queued or waiting run is cancelled at once; a running one stops within seconds. */
    async cancel(auth: AuthContext, id: string, req: Request): Promise<RunDetail> {
      const run = await load(auth, id);
      const outcome = await repos.execution.cancel(ctx(auth), run, now());
      if (!outcome) throw new ConflictError('This run has already finished');
      await queue.cancel(run._id.toString());
      await record(auth, req, 'run.cancel', id, { outcome });
      return detail(auth, id);
    },

    /** Run the same target again with the same input, as a new run. */
    async rerun(auth: AuthContext, id: string, req: Request): Promise<RunDetail> {
      const source = await load(auth, id);
      // Agent tasks start an autonomous agent, which only admins may do (ADR-039).
      if (source.target.type === 'agent_task' && auth.role !== 'admin') {
        throw new ForbiddenError('Only admins can run an agent task again');
      }
      // A Facebook run published a post: running it again would publish a second one (ADR-042).
      if (source.target.type === 'social_post') {
        throw new ConflictError(
          'Running this again would publish the post a second time. Use "Post now" on the automation instead.',
        );
      }
      if (source.payloadsPurgedAt) {
        throw new ConflictError('The input of this run was removed by retention, so it cannot be run again');
      }
      const { run } = await repos.runs.createQueued(ctx(auth), {
        idempotencyKey: `rerun:${id}:${randomUUID()}`,
        triggerId: source.triggerId,
        triggerName: source.triggerName,
        source: 'manual',
        target: source.target,
        maxAttempts: source.maxAttempts,
        chainDepth: 0,
        parentRunId: source._id,
        input: source.input,
        context: { ...source.context, rerunOf: id },
        scheduledFor: null,
        retry: source.retry,
        timeoutSeconds: source.timeoutSeconds,
        concurrencyPolicy: source.concurrencyPolicy,
        outputActions: source.outputActions,
        createdBy: null,
      });
      // The re-run becomes its trigger's last run, like any other run of the trigger.
      if (run.triggerId) await repos.triggers.syncLastRun(ctx(auth), run.triggerId, run, { firedAt: now() });
      await queue.enqueue(
        runJob({
          id: run._id.toString(),
          workspaceId: auth.workspaceId,
          maxAttempts: run.maxAttempts,
          targetType: run.target.type,
        }),
      );
      await record(auth, req, 'run.rerun', run._id.toString(), { rerunOf: id });
      return detail(auth, run._id.toString());
    },
  };
}

export type RunsService = ReturnType<typeof createRunsService>;
