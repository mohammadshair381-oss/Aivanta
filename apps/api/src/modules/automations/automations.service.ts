// Social publishing automations: a content source saved once, written into a fresh post at every
// slot of a weekly schedule and published to a connected account.
//
// Nothing here schedules or publishes. An automation owns one ordinary schedule trigger (target
// type `social_post`), so the existing scheduler fires it, the worker writes and publishes the
// post, and start / pause / stop / resume are the trigger's enabled flag plus a note of what the
// owner asked for.
import { composePostMessage, describeSchedule, nextFireTimes, validateSchedule } from '@aivanta/core';
import {
  type AutomationDoc,
  type PublishingAccountDoc,
  type Repositories,
  type SocialPostDoc,
  type TriggerDoc,
  isObjectId,
  scheduleFromDoc,
  schedulePolicyFromDoc,
  engineOf,
} from '@aivanta/db';
import { JOB_TYPES, type JobQueue } from '@aivanta/queue';
import {
  type AutomationAction,
  type AutomationDetail,
  type AutomationSchedule,
  type AutomationStatus,
  type AutomationSummary,
  type AutomationTotals,
  DEFAULT_RETRY_POLICY,
  DEFAULT_TIMEOUT_SECONDS,
  type FiringResult,
  type SocialPost,
  type SocialPostListQuery,
  type TriggerInput,
  approveSocialPostSchema,
  automationInputSchema,
  rejectSocialPostSchema,
  resolveSocialPostSchema,
  shareSocialPostSchema,
} from '@aivanta/shared';
import type { Request } from 'express';
import { Types } from 'mongoose';
import type { z } from 'zod';
import type { ApiConfig } from '../../config';
import { ConflictError, NotFoundError, ValidationError } from '../../errors';
import type { AuthContext } from '../../http/auth-context';
import type { AuditLog } from '../audit';
import type { TriggersService } from '../triggers/triggers.service';

interface Deps {
  repos: Repositories;
  config: ApiConfig;
  audit: AuditLog;
  triggers: TriggersService;
  queue: JobQueue;
  now?: () => Date;
}

type ParsedInput = z.output<typeof automationInputSchema>;

const NO_TOTALS: AutomationTotals = {
  published: 0,
  failed: 0,
  needsVerification: 0,
  awaitingApproval: 0,
  skipped: 0,
};
const UPCOMING = 5;
const PUBLISH_JOB_ATTEMPTS = 3;
const iso = (date: Date | null | undefined) => (date ? date.toISOString() : null);

export function toSocialPost(doc: SocialPostDoc): SocialPost {
  return {
    id: doc._id.toString(),
    runId: doc.runId.toString(),
    automationId: doc.automationId.toString(),
    triggerId: doc.triggerId?.toString() ?? null,
    state: doc.state,
    scheduledFor: iso(doc.scheduledFor),
    startedAt: iso(doc.startedAt),
    contentSource: doc.contentSource,
    content: doc.content
      ? {
          title: doc.content.title,
          caption: doc.content.caption,
          hashtags: doc.content.hashtags,
          message: doc.content.message,
        }
      : null,
    design: doc.design ? { mode: doc.design.mode, imageUrl: doc.design.imageUrl } : null,
    approval: {
      required: doc.approval?.required ?? false,
      decision: doc.approval?.decision ?? null,
      decidedAt: iso(doc.approval?.decidedAt),
    },
    postId: doc.publish.postId,
    postUrl: doc.publish.postUrl,
    publishedAt: iso(doc.publish.publishedAt),
    error: doc.error ? { category: doc.error.category, message: doc.error.message } : null,
    groups: doc.groups.map((group) => ({ name: group.name, url: group.url, sharedAt: iso(group.sharedAt) })),
    history: doc.history.map((entry) => ({
      at: entry.at.toISOString(),
      state: entry.state,
      message: entry.message,
    })),
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}

/** The job that publishes (or re-checks) one post. Each request has its own ID, so it runs once. */
export function socialPublishJob(post: SocialPostDoc) {
  return {
    id: `social:${post._id.toString()}:${post.publish.requests}`,
    workspaceId: post.workspaceId.toString(),
    type: JOB_TYPES.socialPublish,
    payload: { postId: post._id.toString() },
    maxAttempts: PUBLISH_JOB_ATTEMPTS,
  };
}

export function createAutomationsService({
  repos,
  config,
  audit,
  triggers,
  queue,
  now = () => new Date(),
}: Deps) {
  const ctx = (auth: AuthContext) => ({ workspaceId: auth.workspaceId });

  function record(
    auth: AuthContext,
    req: Request,
    action: string,
    targetType: 'automation' | 'social_post',
    targetId: string,
    metadata: Record<string, unknown> = {},
  ) {
    return audit.record(auth.workspaceId, req, {
      actorUserId: auth.userId,
      action,
      outcome: 'success',
      targetType,
      targetId,
      metadata,
    });
  }

  async function load(auth: AuthContext, id: string): Promise<AutomationDoc> {
    const doc = isObjectId(id) ? await repos.automations.get(ctx(auth), id) : null;
    // This page manages Facebook automations; other engines arrive with the new Automations UI.
    if (!doc || doc.archivedAt || engineOf(doc) !== 'social_post')
      throw new NotFoundError('Automation not found');
    return doc;
  }

  async function loadPost(auth: AuthContext, id: string): Promise<SocialPostDoc> {
    const doc = isObjectId(id) ? await repos.socialPosts.get(ctx(auth), id) : null;
    if (!doc) throw new NotFoundError('Execution not found');
    return doc;
  }

  /** The trigger decides whether anything fires; the stored status says why it does not. */
  function statusOf(doc: AutomationDoc, trigger: TriggerDoc | null): AutomationStatus {
    if (trigger?.enabled) return 'active';
    return doc.status === 'active' ? 'paused' : doc.status;
  }

  function scheduleOf(trigger: TriggerDoc | null): AutomationSummary['schedule'] {
    const stored = trigger?.schedule;
    if (!stored || stored.kind !== 'weekly') {
      return { timezone: stored?.timezone ?? 'UTC', slots: [], misfirePolicy: 'fire_once', description: '' };
    }
    const policy = schedulePolicyFromDoc(stored).misfirePolicy;
    return {
      timezone: stored.timezone,
      slots: (stored.slots ?? []).map((slot) => ({
        weekdays: [...slot.weekdays],
        time: slot.time,
        enabled: slot.enabled,
      })),
      misfirePolicy: policy === 'skip' ? 'skip' : 'fire_once',
      description: describeSchedule(scheduleFromDoc(stored)),
    };
  }

  function toSummary(
    doc: AutomationDoc,
    related: {
      trigger: TriggerDoc | null;
      account: PublishingAccountDoc | null;
      totals: AutomationTotals;
      latest: SocialPostDoc | null;
    },
  ): AutomationSummary {
    const { trigger, account, latest } = related;
    return {
      id: doc._id.toString(),
      name: doc.name,
      status: statusOf(doc, trigger),
      contentSource: doc.content.source,
      category: doc.content.category,
      platform: doc.platform,
      account: account ? { id: account._id.toString(), name: account.name, pageId: account.pageId } : null,
      schedule: scheduleOf(trigger),
      approvalRequired: doc.approvalRequired,
      triggerId: doc.triggerId.toString(),
      nextRunAt: trigger?.enabled ? iso(trigger.nextFireAt) : null,
      lastRunAt: iso(latest?.startedAt ?? latest?.createdAt),
      lastState: latest?.state ?? null,
      lastPostUrl: latest?.publish.postUrl ?? null,
      totals: related.totals,
      updatedAt: doc.updatedAt.toISOString(),
    };
  }

  async function summaries(auth: AuthContext, docs: AutomationDoc[]): Promise<AutomationSummary[]> {
    if (docs.length === 0) return [];
    const ids = docs.map((doc) => doc._id);
    const [triggerDocs, accounts, counts, latest] = await Promise.all([
      Promise.all(docs.map((doc) => repos.triggers.get(ctx(auth), doc.triggerId.toString()))),
      repos.publishingAccounts.getMany(ctx(auth), [...new Set(docs.map((doc) => doc.accountId.toString()))]),
      repos.socialPosts.counts(ctx(auth), ids),
      repos.socialPosts.latest(ctx(auth), ids),
    ]);
    const accountById = new Map(accounts.map((account) => [account._id.toString(), account]));
    return docs.map((doc, index) =>
      toSummary(doc, {
        trigger: triggerDocs[index] ?? null,
        account: accountById.get(doc.accountId.toString()) ?? null,
        totals: counts.get(doc._id.toString()) ?? NO_TOTALS,
        latest: latest.get(doc._id.toString()) ?? null,
      }),
    );
  }

  async function detail(auth: AuthContext, doc: AutomationDoc): Promise<AutomationDetail> {
    const [summary] = await summaries(auth, [doc]);
    const [trigger, connection] = await Promise.all([
      repos.triggers.get(ctx(auth), doc.triggerId.toString()),
      repos.providers.get(ctx(auth), doc.ai.connectionId.toString()),
    ]);
    const upcoming =
      trigger?.enabled && trigger.schedule
        ? nextFireTimes(scheduleFromDoc(trigger.schedule), {
            from: new Date(now().getTime() - 1),
            count: UPCOMING,
            firedCount: trigger.firedCount,
            anchor: trigger.createdAt,
          })
        : [];
    return {
      ...(summary as AutomationSummary),
      content: { ...doc.content },
      ai: {
        connectionId: doc.ai.connectionId.toString(),
        connectionName: connection?.name ?? null,
        model: doc.ai.model,
      },
      design: { mode: doc.design.mode, imageUrls: [...doc.design.imageUrls] },
      groups: doc.groups.map((group) => ({ name: group.name, url: group.url })),
      upcoming: upcoming.map((at) => at.toISOString()),
      createdAt: doc.createdAt.toISOString(),
    };
  }

  /** The AI connection and the publishing account must exist; the schedule must be valid. */
  async function validate(auth: AuthContext, input: ParsedInput): Promise<void> {
    const issues: Array<{ path: string; message: string }> = [];
    const connection = isObjectId(input.ai.connectionId)
      ? await repos.providers.get(ctx(auth), input.ai.connectionId)
      : null;
    if (!connection)
      issues.push({ path: 'body.ai.connectionId', message: 'Choose an AI provider connection' });
    else if (!connection.enabled)
      issues.push({
        path: 'body.ai.connectionId',
        message: `The connection "${connection.name}" is disabled`,
      });
    else if (!input.ai.model && !connection.defaultModel)
      issues.push({ path: 'body.ai.model', message: 'Choose a model (the connection has no default model)' });
    const account = isObjectId(input.accountId)
      ? await repos.publishingAccounts.get(ctx(auth), input.accountId)
      : null;
    if (!account) issues.push({ path: 'body.accountId', message: 'Choose a publishing account' });
    const schedule = scheduleFromDoc(scheduleDoc(input.schedule));
    for (const issue of validateSchedule(schedule, {
      now: now(),
      minIntervalSeconds: config.triggers.minIntervalSeconds,
    })) {
      issues.push({ path: `body.schedule.${issue.field}`, message: issue.message });
    }
    if (issues.length) throw new ValidationError(issues);
  }

  const scheduleDoc = (schedule: AutomationSchedule) => ({
    kind: 'weekly' as const,
    cron: null,
    intervalSeconds: null,
    runAt: null,
    slots: schedule.slots,
    timezone: schedule.timezone,
    startAt: null,
    endAt: null,
    maxRuns: null,
    misfirePolicy: schedule.misfirePolicy,
    catchUpLimit: 10,
    jitterSeconds: 0,
  });

  /** The automation's trigger: its schedule, plus policies a publishing run needs. */
  function triggerInput(
    input: ParsedInput,
    automationId: string,
    base: Pick<
      TriggerInput,
      'enabled' | 'description' | 'tags' | 'retry' | 'timeoutSeconds' | 'outputActions'
    >,
  ): TriggerInput {
    return {
      ...base,
      name: input.name,
      type: 'schedule',
      schedule: {
        kind: 'weekly',
        slots: input.schedule.slots,
        timezone: input.schedule.timezone,
        startAt: null,
        endAt: null,
        maxRuns: null,
        misfirePolicy: input.schedule.misfirePolicy,
        catchUpLimit: 10,
        jitterSeconds: 0,
      },
      target: { type: 'social_post', id: automationId, versionPolicy: 'latest', version: null },
      inputMapping: {},
      // One post at a time: a slot that comes due while the last post is still being written waits.
      concurrencyPolicy: 'queue',
    };
  }

  const fields = (input: ParsedInput) => ({
    name: input.name,
    // A Facebook automation made with this form (ADR-042: its engine and its target, the Page).
    engine: 'social_post' as const,
    planStatus: 'legacy' as const,
    targetSpec: { kind: 'facebook_page' as const, accountId: new Types.ObjectId(input.accountId) },
    content: input.content,
    ai: { connectionId: new Types.ObjectId(input.ai.connectionId), model: input.ai.model || null },
    platform: input.platform,
    accountId: new Types.ObjectId(input.accountId),
    design: {
      mode: input.design.mode,
      imageUrls: input.design.mode === 'image_urls' ? input.design.imageUrls : [],
    },
    approvalRequired: input.approvalRequired,
    groups: input.groups,
  });

  async function enqueuePublish(post: SocialPostDoc) {
    await queue.enqueue(socialPublishJob(post));
  }

  return {
    async list(auth: AuthContext): Promise<{ items: AutomationSummary[] }> {
      return { items: await summaries(auth, await repos.automations.list(ctx(auth))) };
    },

    get: async (auth: AuthContext, id: string) => detail(auth, await load(auth, id)),

    async create(auth: AuthContext, body: unknown, req: Request): Promise<AutomationDetail> {
      const input = automationInputSchema.parse(body);
      await validate(auth, input);
      const id = new Types.ObjectId();
      const triggerId = new Types.ObjectId();
      // The trigger's target check needs the automation to exist, so it is saved first and removed
      // again if the trigger cannot be created.
      const doc = await repos.automations.create(ctx(auth), {
        ...fields(input),
        id,
        triggerId,
        status: input.activate ? 'active' : 'draft',
        createdBy: auth.userId,
      });
      try {
        await triggers.create(
          auth,
          triggerInput(input, id.toString(), {
            enabled: input.activate,
            description: 'Created by an automation. Change it on the Automations page.',
            tags: ['automation'],
            retry: DEFAULT_RETRY_POLICY,
            timeoutSeconds: DEFAULT_TIMEOUT_SECONDS,
            outputActions: [{ type: 'store' }],
          }),
          req,
          { id: triggerId, managed: true },
        );
      } catch (error) {
        await repos.automations.remove(ctx(auth), id);
        throw error;
      }
      await record(auth, req, 'automation.create', 'automation', id.toString(), {
        name: input.name,
        activated: input.activate,
      });
      return detail(auth, doc);
    },

    /** Edit in place: the same automation, trigger and history, with the new settings and schedule. */
    async update(auth: AuthContext, id: string, body: unknown, req: Request): Promise<AutomationDetail> {
      const current = await load(auth, id);
      const input = automationInputSchema.parse(body);
      await validate(auth, input);
      const trigger = await triggers.get(auth, current.triggerId.toString());
      await triggers.update(
        auth,
        trigger.id,
        triggerInput(input, id, {
          enabled: trigger.enabled,
          description: trigger.description,
          tags: trigger.tags,
          retry: trigger.retry,
          timeoutSeconds: trigger.timeoutSeconds,
          outputActions: trigger.outputActions,
        }),
        req,
        { managed: true },
      );
      const doc = await repos.automations.update(ctx(auth), id, fields(input), auth.userId);
      if (!doc) throw new NotFoundError('Automation not found');
      await record(auth, req, 'automation.update', 'automation', id);
      return detail(auth, doc);
    },

    /**
     * start / resume switch the schedule on from the next slot; pause switches it off; stop also
     * skips posts that were waiting for approval. Settings and history are kept in every case.
     */
    async setStatus(
      auth: AuthContext,
      id: string,
      action: AutomationAction,
      req: Request,
    ): Promise<AutomationDetail> {
      const current = await load(auth, id);
      const enable = action === 'start' || action === 'resume';
      await triggers.setEnabled(auth, current.triggerId.toString(), enable, req, { managed: true });
      const status: AutomationStatus = enable ? 'active' : action === 'pause' ? 'paused' : 'stopped';
      const doc = await repos.automations.update(ctx(auth), id, { status }, auth.userId);
      if (!doc) throw new NotFoundError('Automation not found');
      let skipped = 0;
      if (action === 'stop') {
        skipped = await repos.socialPosts.skipAwaiting(ctx(auth), id, 'The automation was stopped', now());
      }
      await record(auth, req, `automation.${action}`, 'automation', id, action === 'stop' ? { skipped } : {});
      return detail(auth, doc);
    },

    /** Delete keeps the history: the automation is archived and its trigger removed. */
    async remove(auth: AuthContext, id: string, req: Request): Promise<void> {
      const current = await load(auth, id);
      await triggers.remove(auth, current.triggerId.toString(), req, { managed: true });
      await repos.socialPosts.skipAwaiting(ctx(auth), id, 'The automation was deleted', now());
      await repos.automations.update(ctx(auth), id, { status: 'stopped', archivedAt: now() }, auth.userId);
      await record(auth, req, 'automation.delete', 'automation', id, { name: current.name });
    },

    /** One extra post right now, outside the schedule (the trigger's "Run now"). */
    async runNow(auth: AuthContext, id: string, req: Request): Promise<FiringResult> {
      const current = await load(auth, id);
      return triggers.runNow(auth, current.triggerId.toString(), { input: {} }, req);
    },

    async executions(
      auth: AuthContext,
      id: string,
      query: SocialPostListQuery,
    ): Promise<{ items: SocialPost[]; total: number }> {
      await load(auth, id);
      const result = await repos.socialPosts.list(ctx(auth), id, query);
      return { items: result.items.map(toSocialPost), total: result.total };
    },

    getPost: async (auth: AuthContext, id: string) => toSocialPost(await loadPost(auth, id)),

    /** Approve a waiting post, optionally with edited text, and hand it to the worker to publish. */
    async approve(auth: AuthContext, id: string, body: unknown, req: Request): Promise<SocialPost> {
      const edits = approveSocialPostSchema.parse(body);
      const post = await loadPost(auth, id);
      if (post.state !== 'awaiting_approval' || !post.content) {
        throw new ConflictError('This post is not waiting for approval');
      }
      const text = {
        title: edits.title ?? post.content.title,
        caption: edits.caption ?? post.content.caption,
        hashtags: edits.hashtags ?? post.content.hashtags,
      };
      const edited = Boolean(edits.title ?? edits.caption ?? edits.hashtags);
      const next = await repos.socialPosts.transition(
        ctx(auth),
        id,
        ['awaiting_approval'],
        'publishing',
        edited ? 'Approved with edits; waiting to be published' : 'Approved; waiting to be published',
        now(),
        {
          content: { ...text, message: composePostMessage(text) },
          approval: {
            decision: 'approved',
            decidedAt: now(),
            decidedBy: new Types.ObjectId(auth.userId),
          },
        },
        { requests: 1 },
      );
      if (!next) throw new ConflictError('This post is not waiting for approval any more');
      await enqueuePublish(next);
      await record(auth, req, 'social_post.approve', 'social_post', id, { edited });
      return toSocialPost(next);
    },

    async reject(auth: AuthContext, id: string, body: unknown, req: Request): Promise<SocialPost> {
      const { reason } = rejectSocialPostSchema.parse(body);
      const next = await repos.socialPosts.transition(
        ctx(auth),
        (await loadPost(auth, id))._id,
        ['awaiting_approval'],
        'skipped',
        reason ? `Rejected: ${reason}` : 'Rejected',
        now(),
        {
          approval: {
            decision: 'rejected',
            decidedAt: now(),
            decidedBy: new Types.ObjectId(auth.userId),
          },
        },
      );
      if (!next) throw new ConflictError('This post is not waiting for approval');
      await record(auth, req, 'social_post.reject', 'social_post', id);
      return toSocialPost(next);
    },

    /** Settle a post whose publication could not be confirmed (see `resolveSocialPostSchema`). */
    async resolve(auth: AuthContext, id: string, body: unknown, req: Request): Promise<SocialPost> {
      const input = resolveSocialPostSchema.parse(body);
      const post = await loadPost(auth, id);
      const from = ['needs_verification'] as const;
      let next: SocialPostDoc | null;
      if (input.outcome === 'published') {
        const automation = await repos.automations.get(ctx(auth), post.automationId);
        next = await repos.socialPosts.transition(
          ctx(auth),
          id,
          from,
          'published',
          'Marked as published by a person',
          now(),
          {
            error: null,
            publish: { postUrl: input.postUrl, publishedAt: post.publish.attemptedAt ?? now() },
            groups: (automation?.groups ?? []).map((group) => ({ ...group, sharedAt: null })),
          },
        );
      } else if (input.outcome === 'not_published') {
        next = await repos.socialPosts.transition(
          ctx(auth),
          id,
          from,
          'failed',
          'Marked as not published by a person',
          now(),
          {
            error: { category: 'unknown', message: 'The post did not reach the Page' },
            publish: { attemptedAt: null },
          },
        );
      } else {
        // check_again keeps the attempt on record, so the worker only looks and never posts;
        // publish_again clears it, which is the owner saying "it is not there — post it".
        const again = input.outcome === 'publish_again';
        next = await repos.socialPosts.transition(
          ctx(auth),
          id,
          from,
          'publishing',
          again ? 'Publishing again at a person’s request' : 'Checking the Page again',
          now(),
          again ? { error: null, publish: { attemptedAt: null, postId: null } } : {},
          { requests: 1 },
        );
        if (next) await enqueuePublish(next);
      }
      if (!next) throw new ConflictError('This post is not waiting to be checked');
      await record(auth, req, 'social_post.resolve', 'social_post', id, { outcome: input.outcome });
      return toSocialPost(next);
    },

    /** Tick a group of the manual sharing checklist. */
    async share(auth: AuthContext, id: string, body: unknown): Promise<SocialPost> {
      const input = shareSocialPostSchema.parse(body);
      await loadPost(auth, id);
      const next = await repos.socialPosts.setGroupShared(
        ctx(auth),
        id,
        input.url,
        input.shared ? now() : null,
      );
      if (!next) throw new NotFoundError('That group is not on this post’s checklist');
      return toSocialPost(next);
    },
  };
}

export type AutomationsService = ReturnType<typeof createAutomationsService>;
