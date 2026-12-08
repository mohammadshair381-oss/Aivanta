// Saved tasks (ADR-044, increment 2). A task is an automation document that owns one managed
// trigger (ADR-042); the trigger does the firing, so schedules, retries, history and recovery are
// the existing ones. Saving re-checks the confirmed plan with the same fixed rules the planner used
// (no second AI call), so a plan edited on its way back cannot get past them.
//
// Engines: `answer` (a hidden prompt owned by the task, its result shown in Aivanta, POSTed to a web
// address or emailed), `agent_folder` (the OpenCode agent on the task's folder, under the worker's
// folder rules) and `agent_website` (the agent in a real browser behind a per-run proxy, ADR-046).
// Facebook tasks are planned but saved through the Automations page for now (PROGRESS.md).
import { type Schedule, describeSchedule, taskRunPolicy, validateTaskPlan } from '@aivanta/core';
import {
  type AutomationDoc,
  type Repositories,
  type TriggerDoc,
  engineOf,
  isObjectId,
  scheduleFromDoc,
} from '@aivanta/db';
import {
  DEFAULT_RETRY_POLICY,
  type OutputAction,
  type RunStatus,
  type TaskAction,
  type TaskCreate,
  type TaskDetail,
  type TaskPlan,
  type TaskStatus,
  type TaskSummary,
  type TaskTarget,
  type TriggerInput,
  taskCreateSchema,
  taskPlanSchema,
} from '@aivanta/shared';
import type { Request } from 'express';
import { Types } from 'mongoose';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../errors';
import type { AuthContext } from '../../http/auth-context';
import type { AuditLog } from '../audit';
import type { TriggersService } from '../triggers/triggers.service';
import { type TaskPlannerService, withoutTiming } from './planner.service';

interface Deps {
  repos: Repositories;
  audit: AuditLog;
  triggers: TriggersService;
  planner: Pick<TaskPlannerService, 'assignedConnection' | 'checkTarget'>;
  now?: () => Date;
}

const RECENT_RUNS = 10;
/** Tasks that drive the OpenCode agent on this PC: admins only (ADR-039, ADR-042). */
const AGENT_ENGINES = new Set(['agent_folder', 'agent_website']);
const LEGACY_LABELS: Record<string, string> = {
  prompt: 'a prompt',
  browser_task: 'a browser task',
  workflow: 'a workflow',
};

/** `{{` in the user's words is text, not a template expression. */
const literal = (text: string) => text.replace(/\{\{/g, '\\{{');

/** The hidden prompt an `answer` task runs: the plan's steps and limits, then the instruction. */
function answerPrompt(name: string, instruction: string, plan: TaskPlan) {
  const constraints = plan.constraints.filter(Boolean);
  const steps = plan.steps.filter(Boolean);
  return {
    systemPrompt: literal(
      [
        'You carry out a task for the user of Aivanta and reply with the result only.',
        'You cannot browse, send messages or change files: produce the content the task asks for, and never claim to have done anything else.',
        ...(constraints.length ? ['', 'Limits:', ...constraints.map((c) => `- ${c}`)] : []),
      ].join('\n'),
    ),
    template: literal(
      [
        `Task: ${name}`,
        '',
        instruction,
        ...(steps.length ? ['', 'Steps:', ...steps.map((s, i) => `${i + 1}. ${s}`)] : []),
      ].join('\n'),
    ),
  };
}

/** The trigger's schedule settings for a checked schedule. */
function scheduleConfig(schedule: Schedule, misfirePolicy: 'skip' | 'fire_once') {
  const policy = { misfirePolicy, catchUpLimit: 10, jitterSeconds: 0 };
  if (schedule.kind === 'once') {
    return {
      kind: 'once' as const,
      runAt: schedule.runAt.toISOString(),
      timezone: schedule.timezone,
      ...policy,
    };
  }
  const bounds = { startAt: null, endAt: null, maxRuns: null };
  if (schedule.kind === 'weekly') {
    return {
      kind: 'weekly' as const,
      slots: schedule.slots,
      timezone: schedule.timezone,
      ...bounds,
      ...policy,
    };
  }
  if (schedule.kind === 'interval') {
    return {
      kind: 'interval' as const,
      intervalSeconds: schedule.intervalSeconds,
      timezone: schedule.timezone,
      ...bounds,
      ...policy,
    };
  }
  return { kind: 'cron' as const, cron: schedule.cron, timezone: schedule.timezone, ...bounds, ...policy };
}

/** Where the result of an `answer` task goes. */
function outputActionsFor(target: TaskTarget): OutputAction[] {
  if (target.kind === 'webhook')
    return [{ type: 'webhook', url: target.url, headers: {}, bodyTemplate: null }];
  if (target.kind === 'email') return [{ type: 'store' }, { type: 'email', to: [target.to] }];
  return [{ type: 'store' }];
}

function targetSpecOf(target: TaskTarget): NonNullable<AutomationDoc['targetSpec']> {
  switch (target.kind) {
    case 'folder':
      return { kind: 'folder', path: target.path };
    case 'website':
      return {
        kind: 'website',
        url: target.url,
        sessionId: target.sessionId ? new Types.ObjectId(target.sessionId) : null,
      };
    case 'facebook_page':
      return { kind: 'facebook_page', accountId: new Types.ObjectId(target.accountId) };
    case 'webhook':
      return { kind: 'webhook', url: target.url };
    case 'email':
      return { kind: 'email', to: target.to };
    case 'show_me':
      return { kind: 'show_me' };
  }
}

/** The task's Target as the user gave it; null for older automations that have none. */
function targetOf(doc: AutomationDoc): TaskTarget | null {
  const spec = doc.targetSpec;
  if (!spec) return null;
  switch (spec.kind) {
    case 'folder':
      return spec.path ? { kind: 'folder', path: spec.path } : null;
    case 'website':
      return spec.url
        ? { kind: 'website', url: spec.url, sessionId: spec.sessionId?.toString() ?? null }
        : null;
    case 'facebook_page':
      return spec.accountId ? { kind: 'facebook_page', accountId: spec.accountId.toString() } : null;
    case 'webhook':
      return spec.url ? { kind: 'webhook', url: spec.url } : null;
    case 'email':
      return spec.to ? { kind: 'email', to: spec.to } : null;
    case 'show_me':
      return { kind: 'show_me' };
    default:
      return null;
  }
}

function targetLabel(doc: AutomationDoc): string {
  const engine = engineOf(doc);
  if (engine === 'social_post') return 'Posts to a Facebook Page';
  if (engine === 'legacy')
    return `Runs ${LEGACY_LABELS[doc.legacyTarget?.type ?? ''] ?? 'an older automation'}`;
  const target = targetOf(doc);
  switch (target?.kind) {
    case 'folder':
      return `Works in ${target.path}`;
    case 'website':
      return `Works on ${new URL(target.url).host}`;
    case 'webhook':
      return `Sends the result to ${new URL(target.url).host}`;
    case 'email':
      return `Emails the result to ${target.to}`;
    case 'show_me':
      return 'Shows the result in Aivanta';
    default:
      return 'Posts to a Facebook Page';
  }
}

export function createTasksService({ repos, audit, triggers, planner, now = () => new Date() }: Deps) {
  const ctx = (auth: AuthContext) => ({ workspaceId: auth.workspaceId });

  function record(auth: AuthContext, req: Request, action: string, id: string, metadata = {}) {
    return audit.record(auth.workspaceId, req, {
      actorUserId: auth.userId,
      action,
      outcome: 'success',
      targetType: 'automation',
      targetId: id,
      metadata,
    });
  }

  async function load(auth: AuthContext, id: string): Promise<AutomationDoc> {
    const doc = isObjectId(id) ? await repos.automations.get(ctx(auth), id) : null;
    if (!doc || doc.archivedAt) throw new NotFoundError('Task not found');
    return doc;
  }

  /** Only tasks Aivanta planned are run and changed here; older ones keep their own pages for now. */
  async function loadPlanned(auth: AuthContext, id: string): Promise<AutomationDoc> {
    const doc = await load(auth, id);
    if (doc.planStatus !== 'planned') {
      throw new ConflictError(`"${doc.name}" was not made as a task. Change it on its own page.`);
    }
    return doc;
  }

  const triggerOf = (auth: AuthContext, doc: AutomationDoc) =>
    doc.triggerId ? repos.triggers.get(ctx(auth), doc.triggerId.toString()) : Promise.resolve(null);

  function summary(doc: AutomationDoc, trigger: TriggerDoc | null): TaskSummary {
    const planned = doc.planStatus === 'planned';
    const stored = trigger?.type === 'schedule' ? trigger.schedule : null;
    const status: TaskStatus = trigger?.enabled ? 'active' : doc.status === 'active' ? 'paused' : doc.status;
    return {
      id: doc._id.toString(),
      name: doc.name,
      engine: engineOf(doc),
      planned,
      status,
      targetLabel: targetLabel(doc),
      timing: stored
        ? { kind: 'schedule', description: describeSchedule(scheduleFromDoc(stored)) }
        : planned
          ? { kind: 'now', description: 'Once, when it was saved' }
          : { kind: 'manual', description: 'When you run it' },
      nextRunAt: trigger?.enabled ? (trigger.nextFireAt?.toISOString() ?? null) : null,
      lastRun: trigger?.lastRunStatus
        ? {
            id: trigger.lastRunId?.toString() ?? null,
            status: trigger.lastRunStatus as RunStatus,
            at: trigger.lastFiredAt?.toISOString() ?? null,
          }
        : null,
      updatedAt: doc.updatedAt.toISOString(),
    };
  }

  async function detail(auth: AuthContext, doc: AutomationDoc): Promise<TaskDetail> {
    const trigger = await triggerOf(auth, doc);
    const runs = trigger ? await repos.runs.recentForTrigger(ctx(auth), trigger._id, RECENT_RUNS) : [];
    const connectionId = doc.ai?.connectionId?.toString() ?? null;
    const connection = connectionId ? await repos.providers.get(ctx(auth), connectionId) : null;
    const plan = doc.plan ? taskPlanSchema.safeParse(doc.plan) : null;
    return {
      ...summary(doc, trigger),
      instruction: doc.instruction ?? '',
      target: targetOf(doc),
      plan: plan?.success ? plan.data : null,
      connection: connection
        ? { id: connection._id.toString(), name: connection.name, model: doc.ai?.model ?? null }
        : null,
      recentRuns: runs.map((run) => ({
        id: run._id.toString(),
        status: run.status as RunStatus,
        createdAt: run.createdAt.toISOString(),
        finishedAt: run.finishedAt?.toISOString() ?? null,
        error: run.error?.message ?? null,
      })),
    };
  }

  /** The confirmed plan, checked again with the fixed rules; its timing as the trigger will use it. */
  function checkPlan(auth: AuthContext, input: TaskCreate) {
    if (input.plan.clarification.trim()) {
      throw new ValidationError([
        { path: 'body.plan.clarification', message: 'Answer the question first, then plan again' },
      ]);
    }
    const check = validateTaskPlan(input.plan, {
      targetKind: input.target.kind,
      targetUrl: input.target.kind === 'website' ? input.target.url : null,
      instruction: input.instruction,
      timezone: auth.user.timezone || 'UTC',
      now: now(),
    });
    if (check.issues.length) {
      throw new ValidationError(check.issues.map((message) => ({ path: 'body.plan', message })));
    }
    return { plan: check.schedule ? input.plan : withoutTiming(input.plan), schedule: check.schedule };
  }

  return {
    async list(auth: AuthContext): Promise<{ items: TaskSummary[] }> {
      const docs = await repos.automations.listAll(ctx(auth));
      const items = await Promise.all(docs.map(async (doc) => summary(doc, await triggerOf(auth, doc))));
      return { items };
    },

    get: async (auth: AuthContext, id: string) => detail(auth, await load(auth, id)),

    async create(auth: AuthContext, body: unknown, req: Request): Promise<TaskDetail> {
      const input = taskCreateSchema.parse(body);
      await planner.checkTarget(auth, input);
      const connection = await planner.assignedConnection(auth);
      const { plan, schedule } = checkPlan(auth, input);
      if (plan.engine === 'social_post') {
        throw new ValidationError([
          {
            path: 'body.target',
            message: 'Facebook tasks cannot be saved here yet: use the Automations page for Facebook posts.',
          },
        ]);
      }
      const agent = plan.engine === 'agent_folder' || plan.engine === 'agent_website';
      const policy = taskRunPolicy(plan.engine);
      const ids = { task: new Types.ObjectId(), trigger: new Types.ObjectId(), prompt: new Types.ObjectId() };
      const model = connection.defaultModel;
      const doc = await repos.automations.createPlanned(ctx(auth), {
        id: ids.task,
        name: input.name,
        engine: plan.engine,
        targetSpec: targetSpecOf(input.target),
        instruction: input.instruction,
        plan: plan as unknown as Record<string, unknown>,
        plannedAt: now(),
        planConnectionId: connection._id,
        managedPromptId: agent ? null : ids.prompt,
        ai: { connectionId: connection._id, model },
        triggerId: ids.trigger,
        status: 'active',
        createdBy: auth.userId,
      });
      try {
        // An agent task runs the OpenCode agent on its folder (the run input comes from the task);
        // an answer task runs its own hidden prompt.
        if (!agent)
          await repos.prompts.create(ctx(auth), {
            id: ids.prompt,
            managedBy: ids.task,
            note: 'Created by a task',
            author: { id: auth.userId, name: auth.user.name },
            snapshot: {
              name: `Task ${ids.task.toString()}`,
              description: `Runs the task "${input.name}"`,
              tags: ['task'],
              ...answerPrompt(input.name, input.instruction, plan),
              variables: [],
              settings: {
                connectionId: connection._id,
                model,
                temperature: null,
                maxTokens: null,
                topP: null,
                outputFormat: 'markdown',
                jsonSchema: null,
              },
            },
          });
        const trigger: TriggerInput = {
          name: input.name,
          description: 'Created by a task. Change it on the Tasks page.',
          tags: ['task'],
          enabled: true,
          type: schedule ? 'schedule' : 'manual',
          // A missed agent run is skipped, not run late on someone's PC.
          schedule: schedule ? scheduleConfig(schedule, agent ? 'skip' : 'fire_once') : null,
          target: agent
            ? { type: 'agent_task', id: ids.task.toString(), versionPolicy: 'latest', version: null }
            : { type: 'prompt', id: ids.prompt.toString(), versionPolicy: 'latest', version: null },
          inputMapping: {},
          retry: { ...DEFAULT_RETRY_POLICY, maxAttempts: policy.maxAttempts },
          timeoutSeconds: policy.timeoutSeconds,
          concurrencyPolicy: policy.concurrencyPolicy,
          outputActions: agent ? [{ type: 'store' }] : outputActionsFor(input.target),
        };
        await triggers.create(auth, trigger, req, { id: ids.trigger, managed: true });
      } catch (error) {
        // Undo: nothing half-made stays behind (a prompt already written is archived, not deleted).
        await repos.automations.remove(ctx(auth), ids.task);
        if (await repos.prompts.get(ctx(auth), ids.prompt.toString()))
          await repos.prompts.setArchived(ctx(auth), ids.prompt.toString(), true, auth.userId);
        throw error;
      }
      await record(auth, req, 'task.create', ids.task.toString(), {
        name: input.name,
        engine: plan.engine,
        targetKind: input.target.kind,
        scheduled: Boolean(schedule),
      });
      // No timing in the instruction: it runs once, now.
      if (!schedule) await triggers.runNow(auth, ids.trigger.toString(), { input: {} }, req);
      return detail(auth, doc);
    },

    async act(auth: AuthContext, id: string, action: TaskAction, req: Request): Promise<TaskDetail> {
      const doc = await loadPlanned(auth, id);
      const triggerId = doc.triggerId.toString();
      if (action === 'run') {
        await triggers.runNow(auth, triggerId, { input: {} }, req);
      } else {
        const enable = action === 'resume';
        await triggers.setEnabled(auth, triggerId, enable, req, { managed: true });
        await repos.automations.update(ctx(auth), id, { status: enable ? 'active' : 'paused' }, auth.userId);
      }
      await record(auth, req, `task.${action}`, id);
      return detail(auth, await load(auth, id));
    },

    /** Delete keeps the history: the task is archived, its trigger removed, its prompt archived. */
    async remove(auth: AuthContext, id: string, req: Request): Promise<void> {
      const doc = await loadPlanned(auth, id);
      if (AGENT_ENGINES.has(engineOf(doc)) && auth.role !== 'admin') {
        throw new ForbiddenError('Only admins can delete tasks that work in folders or on websites');
      }
      await triggers.remove(auth, doc.triggerId.toString(), req, { managed: true });
      if (doc.managedPromptId)
        await repos.prompts.setArchived(ctx(auth), doc.managedPromptId.toString(), true, auth.userId);
      await repos.automations.update(ctx(auth), id, { status: 'stopped', archivedAt: now() }, auth.userId);
      await record(auth, req, 'task.delete', id, { name: doc.name });
    },
  };
}

export type TasksService = ReturnType<typeof createTasksService>;
