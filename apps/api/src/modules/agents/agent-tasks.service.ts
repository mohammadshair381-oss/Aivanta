// Agent tasks (ADR-039): an admin submits an instruction; it becomes a queued run of target type
// `agent_task` and the worker hands it to the OpenCode runtime. The API only records and queues
// (CLAUDE.md §2.3.6): it never talks to OpenCode itself.
import { randomUUID } from 'node:crypto';
import type { Repositories } from '@aivanta/db';
import { type JobQueue, runJob } from '@aivanta/queue';
import { type FiringResult, type AgentTaskInput, createAgentTaskSchema } from '@aivanta/shared';
import type { Request } from 'express';
import { Types } from 'mongoose';
import type { AuthContext } from '../../http/auth-context';
import type { AuditLog } from '../audit';
import { toRunSummary } from '../triggers/mapping';

interface Deps {
  repos: Repositories;
  queue: JobQueue;
  audit: AuditLog;
}

/** A short name for lists: the first line of the instruction. */
export function agentTaskName(instruction: string): string {
  const firstLine = instruction.split(/\r?\n/, 1)[0]?.trim() ?? '';
  return firstLine.length > 80 ? `${firstLine.slice(0, 79)}…` : firstLine || 'Agent task';
}

export function createAgentTasksService({ repos, queue, audit }: Deps) {
  return {
    async create(auth: AuthContext, body: unknown, req: Request): Promise<FiringResult> {
      const { instruction, check, timeoutSeconds } = createAgentTaskSchema.parse(body);
      const ctx = { workspaceId: auth.workspaceId };
      const input: AgentTaskInput = { instruction, check };
      const { run } = await repos.runs.createQueued(ctx, {
        idempotencyKey: `agent:${randomUUID()}`,
        triggerId: null,
        triggerName: null,
        source: 'manual',
        // An agent task has no saved definition: the run carries the instruction itself.
        target: {
          type: 'agent_task',
          id: new Types.ObjectId(),
          name: agentTaskName(instruction),
          version: null,
        },
        // One attempt: an agent acts on files, so a failed task is never repeated on its own.
        maxAttempts: 1,
        chainDepth: 0,
        parentRunId: null,
        input,
        context: {},
        scheduledFor: null,
        retry: { maxAttempts: 1, backoff: 'fixed', initialDelaySeconds: 1, maxDelaySeconds: 1 },
        timeoutSeconds,
        concurrencyPolicy: 'allow',
        outputActions: [{ type: 'store' }],
        createdBy: new Types.ObjectId(auth.userId),
      });
      await queue.enqueue(
        runJob({
          id: run._id.toString(),
          workspaceId: auth.workspaceId,
          maxAttempts: 1,
          targetType: 'agent_task',
        }),
      );
      await audit.record(auth.workspaceId, req, {
        actorUserId: auth.userId,
        action: 'agent_task.create',
        outcome: 'success',
        targetType: 'run',
        targetId: run._id.toString(),
        metadata: { check: check ? check.path : null, timeoutSeconds },
      });
      return { run: toRunSummary(run, { triggers: new Map() }), duplicate: false };
    },
  };
}

export type AgentTasksService = ReturnType<typeof createAgentTasksService>;
