// Planning a task (design §5, increment 1). The user gives Name, Instruction and Target; the AI
// connection assigned to the workspace proposes a plan as JSON; fixed rules (packages/core) decide.
// One interactive provider call (CLAUDE.md §2.3 rule 6, R1), with one repair attempt when the plan
// breaks a rule. A provider failure is reported as that connection's failure: no other connection
// is ever tried (design R-7). Nothing is saved here: tasks.service.ts saves a confirmed plan.
import {
  ENGINES_FOR_TARGET,
  TASK_PLAN_JSON_SCHEMA,
  UnsafeUrlError,
  assertSafeUrl,
  describeSchedule,
  nextFireTimes,
  validateTaskPlan,
  type ResolveHost,
} from '@aivanta/core';
import { type ProviderConnectionDoc, type Repositories, isObjectId } from '@aivanta/db';
import { type ChatMessage, ProviderError, estimateCostMicroUsd } from '@aivanta/providers';
import {
  type TaskDraft,
  type TaskPlan,
  type TaskPlanResult,
  taskDraftSchema,
  taskPlanSchema,
} from '@aivanta/shared';
import type { Request } from 'express';
import type { ApiConfig } from '../../config';
import { AppError, ForbiddenError, ValidationError } from '../../errors';
import type { AuthContext } from '../../http/auth-context';
import type { AuditLog } from '../audit';
import type { PricingService } from '../providers/pricing.service';
import type { ProvidersService } from '../providers/providers.service';

/** The workspace setting holding the AI connection tasks use (by ID, design R-6). */
export const TASKS_DEFAULT_CONNECTION_KEY = 'tasks.defaultConnectionId';

/** The assigned connection could not plan the task (no fallback is tried). */
export class PlanningFailedError extends AppError {
  constructor(message: string, details?: unknown) {
    super(502, 'planning_failed', message, details);
  }
}

const ADMIN_ONLY_TARGETS = new Set(['folder', 'website']);

/** A plan with no timing: the task runs once, now (an invented schedule is never kept). */
export function withoutTiming(plan: TaskPlan): TaskPlan {
  return {
    ...plan,
    timing_kind: 'none',
    timing_phrase: '',
    timing_weekdays: [],
    timing_time: '',
    timing_interval_seconds: 0,
    timing_cron: '',
    timing_run_at: '',
  };
}

/** "2026-12-05T14:30 (Saturday)" in the user's timezone, for the planner. */
function localNow(at: Date, timeZone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      weekday: 'long',
      hourCycle: 'h23',
    })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute} (${parts.weekday})`;
}

const SYSTEM_PROMPT = [
  'You plan tasks for Aivanta, an automation platform. Reply with one JSON object matching the schema, nothing else.',
  'Rules:',
  '- Choose the engine only from allowedEngines.',
  '- Report timing ONLY if the instruction states when to run. Copy those exact words into timing_phrase. Never invent a schedule; if none is stated, timing_kind is "none".',
  '- Times are in the user timezone. Weekdays are ISO numbers (1 = Monday).',
  '- steps: short, concrete actions. constraints: limits the task must respect.',
  '- verification: how to check the real result. For files the task writes prefer file_changed; paths are relative to the target folder.',
  '- Ask one short clarification question only when the task cannot be done safely as stated; otherwise leave it empty.',
  '- Never add actions the instruction does not ask for (no purchases, deletions, messages or form submissions unless asked).',
].join('\n');

interface Deps {
  repos: Repositories;
  config: ApiConfig;
  audit: AuditLog;
  providers: ProvidersService;
  pricing: PricingService;
  now?: () => Date;
  resolveHost?: ResolveHost;
}

/** What the AI is told about the target: enough to plan, never secrets or file contents. */
function describeTarget(draft: TaskDraft, accountName: string | null) {
  const t = draft.target;
  switch (t.kind) {
    case 'folder':
      return { kind: t.kind, folder: t.path };
    case 'website':
      return { kind: t.kind, site: new URL(t.url).origin, startPage: t.url, signedIn: Boolean(t.sessionId) };
    case 'facebook_page':
      return { kind: t.kind, page: accountName };
    case 'webhook':
      return { kind: t.kind, deliverResultTo: new URL(t.url).origin };
    case 'email':
      return { kind: t.kind, deliverResultTo: 'email' };
    case 'show_me':
      return { kind: t.kind, deliverResultTo: 'Aivanta' };
  }
}

export function createTaskPlannerService({
  repos,
  config,
  audit,
  providers,
  pricing,
  now = () => new Date(),
  resolveHost,
}: Deps) {
  const ctx = (auth: AuthContext) => ({ workspaceId: auth.workspaceId });

  /** The connection tasks use: the workspace default, or the only enabled one. Never a guess. */
  async function assignedConnection(auth: AuthContext): Promise<ProviderConnectionDoc> {
    const enabled = (await repos.providers.list(ctx(auth))).filter((c) => c.enabled);
    const chosen = await repos.settings.get<string | null>(ctx(auth), TASKS_DEFAULT_CONNECTION_KEY, null);
    if (chosen) {
      const doc = enabled.find((c) => c._id.toString() === chosen);
      if (doc) return doc;
      throw new ValidationError([
        {
          path: 'connection',
          message:
            'The AI connection chosen for tasks is disabled or was removed. Choose another in Settings.',
        },
      ]);
    }
    if (enabled.length === 1) return enabled[0]!;
    throw new ValidationError([
      {
        path: 'connection',
        message: enabled.length
          ? 'Choose which AI connection tasks use, in Settings.'
          : 'Add an AI connection in Settings first.',
      },
    ]);
  }

  /** Who may use the target, and whether it is safe; returns the Facebook Page's name, if any. */
  async function checkTarget(auth: AuthContext, draft: TaskDraft): Promise<string | null> {
    const t = draft.target;
    if (ADMIN_ONLY_TARGETS.has(t.kind) && auth.role !== 'admin') {
      throw new ForbiddenError('Only admins can create tasks that work in folders or on websites');
    }
    if (
      t.kind === 'folder' &&
      (!/^([a-zA-Z]:[\\/]|\/)/.test(t.path) || t.path.split(/[\\/]/).includes('..'))
    ) {
      throw new ValidationError([
        { path: 'body.target.path', message: 'Give the full path of a folder, e.g. D:\\Reports' },
      ]);
    }
    if (t.kind === 'website' && t.sessionId) {
      const session = isObjectId(t.sessionId)
        ? await repos.browserSessions.get(ctx(auth), t.sessionId)
        : null;
      if (!session) {
        throw new ValidationError([
          { path: 'body.target.sessionId', message: 'That saved sign-in does not exist' },
        ]);
      }
    }
    if (t.kind === 'website' || t.kind === 'webhook') {
      try {
        await assertSafeUrl(t.url, { allowPrivate: false, resolve: resolveHost });
      } catch (error) {
        if (error instanceof UnsafeUrlError) {
          throw new ValidationError([{ path: 'body.target.url', message: error.message }]);
        }
        throw error;
      }
    }
    if (t.kind === 'facebook_page') {
      const account = isObjectId(t.accountId)
        ? await repos.publishingAccounts.get(ctx(auth), t.accountId)
        : null;
      if (!account)
        throw new ValidationError([
          { path: 'body.target.accountId', message: 'That Facebook Page is not connected' },
        ]);
      return account.name;
    }
    return null;
  }

  return {
    assignedConnection,
    checkTarget,

    async plan(auth: AuthContext, body: unknown, req: Request): Promise<TaskPlanResult> {
      const draft = taskDraftSchema.parse(body);
      const accountName = await checkTarget(auth, draft);
      const connection = await assignedConnection(auth);
      const model = connection.defaultModel;
      if (!model) {
        throw new ValidationError([
          {
            path: 'connection',
            message: `The connection "${connection.name}" has no default model. Set one in Settings.`,
          },
        ]);
      }
      const timezone = auth.user.timezone || 'UTC';
      const at = now();
      const userMessage = JSON.stringify({
        name: draft.name,
        instruction: draft.instruction,
        target: describeTarget(draft, accountName),
        allowedEngines: ENGINES_FOR_TARGET[draft.target.kind],
        userTimezone: timezone,
        now: localNow(at, timezone),
      });
      const conn = { id: connection._id.toString(), name: connection.name, model };
      const recordOutcome = (
        outcome: 'planned' | 'clarify' | 'failed',
        extra: Record<string, unknown> = {},
      ) =>
        audit.record(auth.workspaceId, req, {
          actorUserId: auth.userId,
          action: 'task.plan',
          outcome: outcome === 'failed' ? 'failure' : 'success',
          targetType: 'providerConnection',
          targetId: conn.id,
          metadata: { name: draft.name, targetKind: draft.target.kind, outcome, ...extra },
        });

      const { adapter } = await providers.openAdapter(auth, conn.id).catch(async (error: unknown) => {
        if (error instanceof ProviderError) {
          await recordOutcome('failed', { category: error.category });
          throw new PlanningFailedError(`"${connection.name}" could not plan this: ${error.message}`, {
            category: error.category,
          });
        }
        throw error;
      });
      const messages: ChatMessage[] = [{ role: 'user', content: userMessage }];
      let inputTokens = 0;
      let outputTokens = 0;
      let lastProblems: string[] = [];
      // The first answer, and at most one repair attempt (design §5.3).
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        let text: string;
        try {
          const result = await adapter.generate({
            model,
            system: SYSTEM_PROMPT,
            messages,
            temperature: 0,
            maxTokens: 1_500,
            responseFormat: { type: 'json', schema: TASK_PLAN_JSON_SCHEMA, name: 'task_plan' },
            timeoutMs: config.providers.playgroundTimeoutMs,
          });
          text = result.text;
          inputTokens += result.usage.inputTokens ?? 0;
          outputTokens += result.usage.outputTokens ?? 0;
        } catch (error) {
          if (!(error instanceof ProviderError)) throw error;
          await recordOutcome('failed', { category: error.category });
          throw new PlanningFailedError(`"${connection.name}" could not plan this: ${error.message}`, {
            category: error.category,
          });
        }
        let candidate: TaskPlan | null = null;
        let problems: string[] = [];
        try {
          const parsed = taskPlanSchema.safeParse(JSON.parse(text));
          if (parsed.success) candidate = parsed.data;
          else problems = parsed.error.issues.map((i) => `${i.path.join('.') || 'plan'}: ${i.message}`);
        } catch {
          problems = ['the answer was not a JSON object'];
        }
        if (candidate) {
          if (candidate.clarification.trim()) {
            await recordOutcome('clarify');
            return { status: 'clarify', question: candidate.clarification.trim(), connection: conn };
          }
          const check = validateTaskPlan(candidate, {
            targetKind: draft.target.kind,
            targetUrl: draft.target.kind === 'website' ? draft.target.url : null,
            instruction: draft.instruction,
            timezone,
            now: at,
          });
          problems = check.issues;
          if (!problems.length) {
            const plan = check.schedule ? candidate : withoutTiming(candidate);
            const table = (await pricing.get(auth)).entries;
            const usage = { inputTokens, outputTokens };
            await recordOutcome('planned', { engine: plan.engine, attempts: attempt });
            return {
              status: 'planned',
              plan,
              timing: check.schedule
                ? {
                    kind: 'schedule',
                    description: describeSchedule(check.schedule),
                    next: nextFireTimes(check.schedule, { from: at, count: 3 }).map((d) => d.toISOString()),
                    note: null,
                  }
                : {
                    kind: 'now',
                    description: 'Runs once, as soon as you save it',
                    next: [],
                    note: check.timingNote,
                  },
              connection: conn,
              usage: { ...usage, costMicroUsd: estimateCostMicroUsd(table, connection.type, model, usage) },
            };
          }
        }
        lastProblems = problems;
        messages.push({ role: 'assistant', content: text.slice(0, 8_000) });
        messages.push({
          role: 'user',
          content: `Your plan broke these rules:\n- ${problems.join('\n- ')}\nReply with a corrected plan as one JSON object.`,
        });
      }
      await recordOutcome('failed', { problems: lastProblems });
      throw new PlanningFailedError(`The plan from "${connection.name}" did not pass Aivanta's checks.`, {
        problems: lastProblems,
      });
    },
  };
}

export type TaskPlannerService = ReturnType<typeof createTaskPlannerService>;
