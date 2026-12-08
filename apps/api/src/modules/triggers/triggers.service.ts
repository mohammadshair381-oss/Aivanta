// Trigger management (P6-01…P6-11). Firing turns into a queued run through the shared
// `fireTrigger`; execution starts with the engine in Phase 8.
import { createHash, randomUUID } from 'node:crypto';
import {
  type ResolveHost,
  describeSchedule,
  dueAtFor,
  firstSlot,
  nextFireTimes,
  randomToken,
  validateSchedule,
} from '@aivanta/core';
import {
  adoptTrigger,
  engineOf,
  FiringError,
  fireTrigger,
  isObjectId,
  type Repositories,
  type TriggerDoc,
  schedulePolicyFromDoc,
  targetNames,
  triggerWebhookAad,
} from '@aivanta/db';
import {
  type FiringResult,
  type RunNowRequest,
  type SchedulePreview,
  type TriggerDetail,
  type TriggerListQuery,
  type TriggerSummary,
  type UpcomingFires,
  type SchedulerStatus,
  type WebhookCredentials,
  runNowRequestSchema,
  triggerInputSchema,
} from '@aivanta/shared';
import { type JobQueue, runJob } from '@aivanta/queue';
import type { Request } from 'express';
import { Types } from 'mongoose';
import type { ApiConfig } from '../../config';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ServiceUnavailableError,
  ValidationError,
} from '../../errors';
import type { AuthContext } from '../../http/auth-context';
import type { AuditLog } from '../audit';
import {
  type Lookups,
  scheduleFromDoc,
  scheduleToDoc,
  toRunSummary,
  toTriggerDetail,
  toTriggerSummary,
} from './mapping';
import { type ParsedTriggerInput, createTriggerValidator } from './validation';

interface Deps {
  repos: Repositories;
  config: ApiConfig;
  audit: AuditLog;
  now?: () => Date;
  resolveHost?: ResolveHost;
  random?: () => number;
  queue: JobQueue;
}

const RECENT_RUNS = 10;
/** Targets whose triggers only their automation creates (ADR-042). */
const AUTOMATION_OWNED_TARGETS = new Set(['social_post', 'agent_task']);
/** `managed`: the call comes from the automation that owns the trigger. */
interface ManagedOptions {
  managed?: boolean;
}
export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const aad = triggerWebhookAad;

export function createTriggersService({
  repos,
  config,
  audit,
  now = () => new Date(),
  resolveHost,
  random = Math.random,
  queue,
}: Deps) {
  const ctx = (auth: AuthContext) => ({ workspaceId: auth.workspaceId });
  const validator = createTriggerValidator({ repos, config, now, resolveHost });

  function keyring() {
    if (!config.keyring) {
      throw new ServiceUnavailableError(
        'Secret encryption is not configured. Set TRIGGERX_MASTER_KEY (see .env.example) to use webhook triggers.',
      );
    }
    return config.keyring;
  }

  function newWebhook(workspaceId: string, id: Types.ObjectId, requireSignature: boolean) {
    const ring = keyring();
    const token = randomToken();
    return {
      tokenHash: sha256(token),
      encryptedToken: ring.encrypt(token, aad(workspaceId, id, 'token')),
      encryptedSecret: ring.encrypt(`whsec_${randomToken()}`, aad(workspaceId, id, 'secret')),
      requireSignature,
    };
  }

  function webhookUrl(doc: TriggerDoc): string | null {
    if (!doc.webhook || !config.keyring) return null;
    const token = config.keyring.decrypt(doc.webhook.encryptedToken, aad(doc.workspaceId, doc._id, 'token'));
    return `${config.triggers.publicApiUrl}/hooks/${token}`;
  }

  /**
   * Where the schedule continues (P7-08, P7-09): the next slot from now, or — when resuming with
   * catch-up — from the last fire, so missed slots are replayed (capped by the scheduler). The
   * due time adds jitter. Saving these fields together makes an edit atomic for the scheduler,
   * whose compare-and-set on `nextDueAt` then fails.
   */
  function scheduleFields(
    doc: Pick<TriggerDoc, 'enabled' | 'schedule' | 'firedCount' | 'createdAt'> & {
      lastFiredAt?: Date | null;
    },
    resuming = false,
  ): Pick<TriggerDoc, 'nextFireAt' | 'nextDueAt'> {
    if (!doc.enabled || !doc.schedule) return { nextFireAt: null, nextDueAt: null };
    const policy = schedulePolicyFromDoc(doc.schedule);
    const next = firstSlot(scheduleFromDoc(doc.schedule), {
      now: now(),
      anchor: doc.createdAt,
      firedCount: doc.firedCount,
      policy,
      resumeFrom: resuming ? (doc.lastFiredAt ?? null) : null,
    });
    return { nextFireAt: next, nextDueAt: next ? dueAtFor(next, policy.jitterSeconds, random) : null };
  }

  async function lookups(auth: AuthContext, docs: TriggerDoc[]): Promise<Lookups> {
    const all = await repos.triggers.all(ctx(auth));
    const names = await targetNames(
      repos,
      ctx(auth),
      docs.map((d) => ({ type: d.target.type, id: d.target.id.toString() })),
    );
    return {
      targetNames: names,
      triggers: new Map(all.map((t) => [t._id.toString(), { name: t.name, type: t.type }])),
    };
  }

  async function load(auth: AuthContext, id: string): Promise<TriggerDoc> {
    const doc = isObjectId(id) ? await repos.triggers.get(ctx(auth), id) : null;
    if (!doc) throw new NotFoundError('Trigger not found');
    return doc;
  }

  async function detail(auth: AuthContext, doc: TriggerDoc): Promise<TriggerDetail> {
    const recentRuns = await repos.runs.recentForTrigger(ctx(auth), doc._id, RECENT_RUNS);
    return toTriggerDetail(doc, await lookups(auth, [doc]), { recentRuns, webhookUrl: webhookUrl(doc) });
  }

  /**
   * A trigger created by an automation is changed and deleted through that automation, which
   * keeps the two in step; only the automations service passes `managed`. A `legacy` automation
   * (a trigger adopted under ADR-042) is the exception: until the new Automations UI replaces the
   * Triggers page, its trigger is still edited there, and the automation follows (`syncLegacy`).
   */
  async function assertNotManaged(auth: AuthContext, doc: TriggerDoc, managed: boolean | undefined) {
    if (managed) return;
    const owner = await repos.automations.byTrigger(ctx(auth), doc._id);
    if (owner && engineOf(owner) !== 'legacy') {
      throw new ConflictError(
        owner.planStatus === 'planned'
          ? `This trigger belongs to the task "${owner.name}". Run, pause or delete it from the task.`
          : `This trigger belongs to the automation "${owner.name}". Change or delete it on the Automations page.`,
      );
    }
  }

  /** Triggers for these targets are created only by their automation (ADR-042). */
  function assertTargetAllowed(type: string, managed: boolean | undefined) {
    if (!managed && AUTOMATION_OWNED_TARGETS.has(type)) {
      throw new ValidationError([
        { path: 'body.target.type', message: 'Triggers for this target are created by their automation' },
      ]);
    }
  }

  /** Agent tasks start an autonomous agent: only admins may run or switch them (ADR-039, ADR-042). */
  function assertAgentRole(auth: AuthContext, doc: TriggerDoc) {
    if (doc.target.type === 'agent_task' && auth.role !== 'admin') {
      throw new ForbiddenError('Only admins can run or change agent automations');
    }
  }

  function record(
    auth: AuthContext,
    req: Request,
    action: string,
    targetId: string,
    metadata: Record<string, unknown> = {},
  ) {
    return audit.record(auth.workspaceId, req, {
      actorUserId: auth.userId,
      action,
      outcome: 'success',
      targetType: 'trigger',
      targetId,
      metadata,
    });
  }

  /** The fields shared by create and update, from validated input. */
  function writeFields(input: ParsedTriggerInput, base: { firedCount: number; createdAt: Date }) {
    const schedule = input.schedule ? scheduleToDoc(input.schedule) : null;
    return {
      name: input.name,
      description: input.description,
      tags: [...new Set(input.tags)],
      enabled: input.enabled,
      type: input.type,
      schedule,
      event: input.event
        ? { sourceTriggerId: new Types.ObjectId(input.event.sourceTriggerId), on: input.event.on }
        : null,
      target: {
        type: input.target.type,
        id: new Types.ObjectId(input.target.id),
        versionPolicy: input.target.versionPolicy,
        version: input.target.versionPolicy === 'pinned' ? input.target.version : null,
      },
      inputMapping: input.inputMapping as Record<string, unknown>,
      retry: input.retry,
      timeoutSeconds: input.timeoutSeconds,
      concurrencyPolicy: input.concurrencyPolicy,
      outputActions: input.outputActions as Array<Record<string, unknown>>,
      // The saved values win over the current document (the edit must recalculate from the new schedule).
      ...scheduleFields({ ...base, enabled: input.enabled, schedule }),
    };
  }

  return {
    async list(
      auth: AuthContext,
      query: TriggerListQuery,
    ): Promise<{ items: TriggerSummary[]; total: number }> {
      const result = await repos.triggers.list(ctx(auth), {
        search: query.search,
        type: query.type,
        enabled: query.enabled === undefined ? undefined : query.enabled === 'true',
        page: query.page,
        pageSize: query.pageSize,
      });
      const maps = await lookups(auth, result.items);
      return { items: result.items.map((doc) => toTriggerSummary(doc, maps)), total: result.total };
    },

    get: async (auth: AuthContext, id: string) => detail(auth, await load(auth, id)),

    async create(
      auth: AuthContext,
      body: unknown,
      req: Request,
      options: ManagedOptions & { id?: Types.ObjectId } = {},
    ): Promise<TriggerDetail> {
      const input = triggerInputSchema.parse(body);
      assertTargetAllowed(input.target.type, options.managed);
      const id = options.id ?? new Types.ObjectId();
      await validator.validate(auth, input, id.toString());
      const fields = writeFields(input, { firedCount: 0, createdAt: now() });
      let doc = await repos.triggers.create(
        ctx(auth),
        id,
        {
          ...fields,
          managed: Boolean(options.managed),
          webhook: input.webhook ? newWebhook(auth.workspaceId, id, input.webhook.requireSignature) : null,
          updatedBy: null,
        },
        auth.userId,
      );
      await record(auth, req, 'trigger.create', id.toString(), { type: input.type, name: input.name });
      // Every trigger belongs to an automation: one made here is adopted as a legacy automation.
      if (!options.managed && (await adoptTrigger(repos, ctx(auth), doc)) === 'adopted') {
        doc = (await repos.triggers.get(ctx(auth), id.toString())) ?? doc;
      }
      return detail(auth, doc);
    },

    async update(
      auth: AuthContext,
      id: string,
      body: unknown,
      req: Request,
      options: ManagedOptions = {},
    ): Promise<TriggerDetail> {
      const current = await load(auth, id);
      await assertNotManaged(auth, current, options.managed);
      const input = triggerInputSchema.parse(body);
      assertTargetAllowed(input.target.type, options.managed);
      if (input.type !== current.type) {
        throw new ValidationError([
          { path: 'body.type', message: 'The trigger type cannot be changed; create a new trigger instead' },
        ]);
      }
      await validator.validate(auth, input, id);
      const fields = writeFields(input, current);
      const webhook =
        current.webhook && input.webhook
          ? { ...current.webhook, requireSignature: input.webhook.requireSignature }
          : current.webhook;
      const doc = await repos.triggers.update(ctx(auth), id, { ...fields, webhook }, auth.userId);
      if (!doc) throw new NotFoundError('Trigger not found');
      await record(auth, req, 'trigger.update', id);
      await repos.automations.syncLegacy(ctx(auth), id, {
        name: doc.name,
        status: doc.enabled ? 'active' : 'paused',
      });
      return detail(auth, doc);
    },

    async setEnabled(
      auth: AuthContext,
      id: string,
      enabled: boolean,
      req: Request,
      options: ManagedOptions = {},
    ): Promise<TriggerDetail> {
      const current = await load(auth, id);
      // A task's or automation's trigger is switched by its owner (pause/resume), never here: the
      // owner's own status would otherwise contradict what fires.
      await assertNotManaged(auth, current, options.managed);
      assertAgentRole(auth, current);
      if (current.enabled === enabled) return detail(auth, current);
      const doc = await repos.triggers.update(
        ctx(auth),
        id,
        { enabled, ...scheduleFields({ ...current, enabled }, enabled) },
        auth.userId,
      );
      if (!doc) throw new NotFoundError('Trigger not found');
      await record(auth, req, enabled ? 'trigger.enable' : 'trigger.disable', id);
      await repos.automations.syncLegacy(ctx(auth), id, { status: enabled ? 'active' : 'paused' });
      return detail(auth, doc);
    },

    /** The copy starts disabled, with its own webhook URL and secret, so nothing fires twice. */
    async duplicate(auth: AuthContext, id: string, req: Request): Promise<TriggerDetail> {
      const source = await load(auth, id);
      // Same gates as create and run-now: a copy of an automation-owned trigger (even one whose
      // automation is gone) would escape its automation's control (ADR-042).
      await assertNotManaged(auth, source, false);
      assertAgentRole(auth, source);
      assertTargetAllowed(source.target.type, false);
      const copyId = new Types.ObjectId();
      const {
        _id: _i,
        workspaceId: _w,
        createdAt: _c,
        updatedAt: _u,
        deletedAt: _d,
        lastFiredAt: _l,
        lastRunStatus: _s,
        lastRunId: _lr,
        lastRunVersion: _lv,
        firedCount: _f,
        createdBy: _b,
        misfireCount: _m,
        lastMisfireAt: _lm,
        scheduleCompletedAt: _sc,
        lastScheduleError: _se,
        schedulerFence: _sf,
        managed: _mg,
        ...rest
      } = source;
      const doc = await repos.triggers.create(
        ctx(auth),
        copyId,
        {
          ...rest,
          name: `Copy of ${source.name}`.slice(0, 100),
          enabled: false,
          nextFireAt: null,
          nextDueAt: null,
          webhook: source.webhook
            ? newWebhook(auth.workspaceId, copyId, source.webhook.requireSignature)
            : null,
          // A copy that chains into the same triggers would double their runs; keep only store/webhook.
          outputActions: source.outputActions.filter((a) => a.type !== 'chain'),
        },
        auth.userId,
      );
      await record(auth, req, 'trigger.duplicate', copyId.toString(), { duplicatedFrom: id });
      const copy =
        (await adoptTrigger(repos, ctx(auth), doc)) === 'adopted'
          ? await repos.triggers.get(ctx(auth), copyId.toString())
          : null;
      return detail(auth, copy ?? doc);
    },

    async remove(auth: AuthContext, id: string, req: Request, options: ManagedOptions = {}): Promise<void> {
      await assertNotManaged(auth, await load(auth, id), options.managed);
      const dependents = await repos.triggers.dependents(ctx(auth), id);
      if (dependents.length) {
        throw new ConflictError(
          `Other triggers depend on this one: ${dependents.map((d) => d.name).join(', ')}. Change or delete them first.`,
        );
      }
      await repos.triggers.softDelete(ctx(auth), id, auth.userId);
      await record(auth, req, 'trigger.delete', id);
      // A legacy automation goes with its trigger (an automation-owned one is removed by its owner).
      if (!options.managed) {
        const owner = await repos.automations.byTrigger(ctx(auth), id);
        if (owner && engineOf(owner) === 'legacy')
          await repos.automations.archive(ctx(auth), owner._id, now());
      }
    },

    /** P6-08: any trigger can be run by hand, with optional input overrides. */
    async runNow(auth: AuthContext, id: string, body: RunNowRequest, req: Request): Promise<FiringResult> {
      const trigger = await load(auth, id);
      assertAgentRole(auth, trigger);
      const { input, idempotencyKey } = runNowRequestSchema.parse(body);
      try {
        const result = await fireTrigger(repos, ctx(auth), {
          trigger,
          source: 'manual',
          idempotencyKey: `manual:${id}:${idempotencyKey ?? randomUUID()}`,
          firedAt: now(),
          payload: input,
          overrides: input,
          createdBy: auth.userId,
        });
        await queue.enqueue(
          runJob({
            id: result.run._id.toString(),
            workspaceId: auth.workspaceId,
            maxAttempts: result.run.maxAttempts,
            targetType: result.run.target.type,
          }),
        );
        if (!result.duplicate)
          await record(auth, req, 'trigger.run', id, { runId: result.run._id.toString() });
        const maps = await lookups(auth, [trigger]);
        return { run: toRunSummary(result.run, maps), duplicate: result.duplicate };
      } catch (error) {
        if (error instanceof FiringError) {
          throw new ValidationError(
            error.issues.map((i) => ({
              path: i.variable ? `body.input.${i.variable}` : 'body.input',
              message: i.message,
            })),
            error.message,
          );
        }
        throw error;
      }
    },

    async webhookCredentials(auth: AuthContext, id: string): Promise<WebhookCredentials> {
      const doc = await load(auth, id);
      if (!doc.webhook) throw new BadRequestError('This is not a webhook trigger');
      const secret = keyring().decrypt(doc.webhook.encryptedSecret, aad(doc.workspaceId, doc._id, 'secret'));
      return { url: webhookUrl(doc) as string, secret, requireSignature: doc.webhook.requireSignature };
    },

    /** New URL (the old one stops working) or new signing secret. */
    async rotateWebhook(
      auth: AuthContext,
      id: string,
      part: 'url' | 'secret',
      req: Request,
    ): Promise<WebhookCredentials> {
      const doc = await load(auth, id);
      if (!doc.webhook) throw new BadRequestError('This is not a webhook trigger');
      const fresh = newWebhook(auth.workspaceId, doc._id, doc.webhook.requireSignature);
      const webhook =
        part === 'url'
          ? { ...doc.webhook, tokenHash: fresh.tokenHash, encryptedToken: fresh.encryptedToken }
          : { ...doc.webhook, encryptedSecret: fresh.encryptedSecret };
      await repos.triggers.update(ctx(auth), id, { webhook }, auth.userId);
      await record(auth, req, 'trigger.webhook_rotate', id, { part });
      return this.webhookCredentials(auth, id);
    },

    /** P7-12: every schedule slot in the next `days` days across the workspace, soonest first. */
    async upcoming(auth: AuthContext, days: number): Promise<UpcomingFires> {
      const from = now();
      const to = new Date(from.getTime() + days * 86_400_000);
      const limit = 500;
      const all = (await repos.triggers.all(ctx(auth))).filter(
        (t) => t.type === 'schedule' && t.enabled && t.schedule && t.nextFireAt,
      );
      const maps = await lookups(auth, all);
      const items: UpcomingFires['items'] = [];
      for (const trigger of all) {
        const schedule = scheduleFromDoc(trigger.schedule as NonNullable<TriggerDoc['schedule']>);
        const times = nextFireTimes(schedule, {
          from: new Date(from.getTime() - 1),
          count: limit + 1,
          firedCount: trigger.firedCount,
          anchor: trigger.createdAt,
        }).filter((t) => t.getTime() <= to.getTime());
        const summary = toTriggerSummary(trigger, maps);
        for (const at of times) {
          items.push({
            at: at.toISOString(),
            triggerId: summary.id,
            triggerName: summary.name,
            targetName: summary.target.name,
            scheduleDescription: summary.scheduleDescription ?? '',
          });
        }
      }
      items.sort((a, b) => a.at.localeCompare(b.at) || a.triggerName.localeCompare(b.triggerName));
      return {
        from: from.toISOString(),
        to: to.toISOString(),
        items: items.slice(0, limit),
        truncated: items.length > limit,
      };
    },

    /** P7-11: the scheduler's last published state. Healthy = ticked within the last 15 s. */
    async schedulerStatus(): Promise<SchedulerStatus> {
      const state = await repos.scheduler.state();
      if (!state)
        return { healthy: false, leaderId: null, lastTickAt: null, lagMs: null, runsCreated: 0, misfires: 0 };
      return {
        healthy: now().getTime() - state.lastTickAt.getTime() <= 15_000,
        leaderId: state.leaderId,
        lastTickAt: state.lastTickAt.toISOString(),
        lagMs: Math.round(state.lagMs),
        runsCreated: state.runsCreated,
        misfires: state.misfires,
      };
    },

    /** P6-04: description, issues and the next 10 fire times, without saving anything. */
    schedulePreview(input: Parameters<typeof scheduleToDoc>[0]): SchedulePreview {
      const schedule = scheduleFromDoc(scheduleToDoc(input));
      const issues = validateSchedule(schedule, {
        now: now(),
        minIntervalSeconds: config.triggers.minIntervalSeconds,
      });
      const times = issues.length ? [] : nextFireTimes(schedule, { from: now(), count: 10, anchor: now() });
      return {
        description: describeSchedule(schedule),
        nextFireTimes: times.map((t) => t.toISOString()),
        issues,
      };
    },
  };
}

export type TriggersService = ReturnType<typeof createTriggersService>;
