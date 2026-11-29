// Trigger management (P6-01…P6-11). Firing turns into a queued run through the shared
// `fireTrigger`; execution starts with the engine in Phase 8.
import { createHash, randomUUID } from 'node:crypto';
import {
  type ResolveHost,
  describeSchedule,
  nextFireTimes,
  randomToken,
  validateSchedule,
} from '@triggerx/core';
import { FiringError, fireTrigger, isObjectId, type Repositories, type TriggerDoc } from '@triggerx/db';
import {
  type FiringResult,
  type RunNowRequest,
  type SchedulePreview,
  type TriggerDetail,
  type TriggerListQuery,
  type TriggerSummary,
  type WebhookCredentials,
  runNowRequestSchema,
  triggerInputSchema,
} from '@triggerx/shared';
import type { Request } from 'express';
import { Types } from 'mongoose';
import type { ApiConfig } from '../../config';
import {
  BadRequestError,
  ConflictError,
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
}

const RECENT_RUNS = 10;
export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const aad = (workspaceId: string | Types.ObjectId, id: string | Types.ObjectId, part: 'token' | 'secret') =>
  `triggers:${String(workspaceId)}:${String(id)}:${part}`;

export function createTriggersService({ repos, config, audit, now = () => new Date(), resolveHost }: Deps) {
  const ctx = (auth: AuthContext) => ({ workspaceId: auth.workspaceId });
  const validator = createTriggerValidator({ repos, config, now, resolveHost });

  function keyring() {
    if (!config.keyring) {
      throw new ServiceUnavailableError(
        'Secret encryption is not configured. Set TRIGGERX_MASTER_KEY (see apps/api/.env.example) to use webhook triggers.',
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

  function computeNextFire(
    doc: Pick<TriggerDoc, 'enabled' | 'schedule' | 'firedCount' | 'createdAt'>,
  ): Date | null {
    if (!doc.enabled || !doc.schedule) return null;
    return (
      nextFireTimes(scheduleFromDoc(doc.schedule), {
        from: now(),
        count: 1,
        firedCount: doc.firedCount,
        anchor: doc.createdAt,
      })[0] ?? null
    );
  }

  async function lookups(auth: AuthContext, docs: TriggerDoc[]): Promise<Lookups> {
    const all = await repos.triggers.all(ctx(auth));
    const promptIds = [...new Set(docs.map((d) => d.target.id.toString()))];
    const prompts = promptIds.length ? await repos.prompts.getMany(ctx(auth), promptIds) : [];
    return {
      targetNames: new Map(prompts.map((p) => [p._id.toString(), p.name])),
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
      nextFireAt: computeNextFire({ enabled: input.enabled, schedule, ...base }),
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

    async create(auth: AuthContext, body: unknown, req: Request): Promise<TriggerDetail> {
      const input = triggerInputSchema.parse(body);
      const id = new Types.ObjectId();
      await validator.validate(auth, input, id.toString());
      const fields = writeFields(input, { firedCount: 0, createdAt: now() });
      const doc = await repos.triggers.create(
        ctx(auth),
        id,
        {
          ...fields,
          webhook: input.webhook ? newWebhook(auth.workspaceId, id, input.webhook.requireSignature) : null,
          updatedBy: null,
        },
        auth.userId,
      );
      await record(auth, req, 'trigger.create', id.toString(), { type: input.type, name: input.name });
      return detail(auth, doc);
    },

    async update(auth: AuthContext, id: string, body: unknown, req: Request): Promise<TriggerDetail> {
      const current = await load(auth, id);
      const input = triggerInputSchema.parse(body);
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
      return detail(auth, doc);
    },

    async setEnabled(auth: AuthContext, id: string, enabled: boolean, req: Request): Promise<TriggerDetail> {
      const current = await load(auth, id);
      if (current.enabled === enabled) return detail(auth, current);
      const doc = await repos.triggers.update(
        ctx(auth),
        id,
        { enabled, nextFireAt: computeNextFire({ ...current, enabled }) },
        auth.userId,
      );
      if (!doc) throw new NotFoundError('Trigger not found');
      await record(auth, req, enabled ? 'trigger.enable' : 'trigger.disable', id);
      return detail(auth, doc);
    },

    /** The copy starts disabled, with its own webhook URL and secret, so nothing fires twice. */
    async duplicate(auth: AuthContext, id: string, req: Request): Promise<TriggerDetail> {
      const source = await load(auth, id);
      const copyId = new Types.ObjectId();
      const {
        _id: _i,
        workspaceId: _w,
        createdAt: _c,
        updatedAt: _u,
        deletedAt: _d,
        lastFiredAt: _l,
        lastRunStatus: _s,
        firedCount: _f,
        createdBy: _b,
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
          webhook: source.webhook
            ? newWebhook(auth.workspaceId, copyId, source.webhook.requireSignature)
            : null,
          // A copy that chains into the same triggers would double their runs; keep only store/webhook.
          outputActions: source.outputActions.filter((a) => a.type !== 'chain'),
        },
        auth.userId,
      );
      await record(auth, req, 'trigger.duplicate', copyId.toString(), { duplicatedFrom: id });
      return detail(auth, doc);
    },

    async remove(auth: AuthContext, id: string, req: Request): Promise<void> {
      await load(auth, id);
      const dependents = await repos.triggers.dependents(ctx(auth), id);
      if (dependents.length) {
        throw new ConflictError(
          `Other triggers depend on this one: ${dependents.map((d) => d.name).join(', ')}. Change or delete them first.`,
        );
      }
      await repos.triggers.softDelete(ctx(auth), id, auth.userId);
      await record(auth, req, 'trigger.delete', id);
    },

    /** P6-08: any trigger can be run by hand, with optional input overrides. */
    async runNow(auth: AuthContext, id: string, body: RunNowRequest, req: Request): Promise<FiringResult> {
      const trigger = await load(auth, id);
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
