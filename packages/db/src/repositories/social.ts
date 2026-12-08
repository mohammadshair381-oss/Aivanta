// Publishing accounts, automations and their posts. Every operation takes a workspace context.
import type { Types } from 'mongoose';
import type { Database } from '../connection';
import type {
  AutomationDoc,
  AutomationStatusName,
  PublishingAccountDoc,
  SocialPostContentDoc,
  SocialPostDoc,
  SocialPostStateName,
} from '../models';
import { type WorkspaceContext, toObjectId } from './ids';

export class DuplicatePublishingAccountNameError extends Error {
  constructor() {
    super('A publishing account with this name already exists');
    this.name = 'DuplicatePublishingAccountNameError';
  }
}

/** Associated data for an account's encrypted token: copied into another record, it fails to decrypt. */
export const publishingTokenAad = (
  workspaceId: string | Types.ObjectId,
  accountId: string | Types.ObjectId,
) => `publishingAccounts:${String(workspaceId)}:${String(accountId)}`;

const isDuplicateKey = (err: unknown) => (err as { code?: number }).code === 11000;
const HISTORY_LIMIT = 50;

export type PublishingAccountPatch = Partial<
  Pick<
    PublishingAccountDoc,
    | 'name'
    | 'pageId'
    | 'pageName'
    | 'encryptedAccessToken'
    | 'tokenPreview'
    | 'graphApiVersion'
    | 'status'
    | 'lastCheckedAt'
    | 'lastError'
  >
>;

export function createPublishingAccountRepository(db: Database) {
  const { PublishingAccount } = db.models;
  const scope = (ctx: WorkspaceContext) => ({ workspaceId: toObjectId(ctx.workspaceId) });

  return {
    list: (ctx: WorkspaceContext) =>
      PublishingAccount.find(scope(ctx)).sort({ nameKey: 1 }).lean<PublishingAccountDoc[]>(),

    get: (ctx: WorkspaceContext, id: string | Types.ObjectId) =>
      PublishingAccount.findOne({ ...scope(ctx), _id: toObjectId(id) }).lean<PublishingAccountDoc>(),

    getMany: (ctx: WorkspaceContext, ids: Array<string | Types.ObjectId>) =>
      PublishingAccount.find({ ...scope(ctx), _id: db.mongoose.trusted({ $in: ids.map(toObjectId) }) }).lean<
        PublishingAccountDoc[]
      >(),

    /** Includes the encrypted token; only for code that is about to call the platform. */
    getWithSecret: (ctx: WorkspaceContext, id: string | Types.ObjectId) =>
      PublishingAccount.findOne({ ...scope(ctx), _id: toObjectId(id) })
        .select('+encryptedAccessToken')
        .lean<PublishingAccountDoc>(),

    async create(
      ctx: WorkspaceContext,
      input: Pick<
        PublishingAccountDoc,
        'name' | 'platform' | 'pageId' | 'encryptedAccessToken' | 'tokenPreview' | 'graphApiVersion'
      > & { id: Types.ObjectId; createdBy: string | null },
    ): Promise<PublishingAccountDoc> {
      try {
        const doc = await PublishingAccount.create({
          _id: input.id,
          workspaceId: toObjectId(ctx.workspaceId),
          name: input.name,
          nameKey: input.name.trim().toLowerCase(),
          platform: input.platform,
          pageId: input.pageId,
          encryptedAccessToken: input.encryptedAccessToken,
          tokenPreview: input.tokenPreview,
          graphApiVersion: input.graphApiVersion,
          createdBy: input.createdBy ? toObjectId(input.createdBy) : null,
        });
        const { encryptedAccessToken: _omit, ...rest } = doc.toObject();
        return { ...rest, encryptedAccessToken: null };
      } catch (err) {
        if (isDuplicateKey(err)) throw new DuplicatePublishingAccountNameError();
        throw err;
      }
    },

    async update(
      ctx: WorkspaceContext,
      id: string | Types.ObjectId,
      patch: PublishingAccountPatch,
    ): Promise<PublishingAccountDoc | null> {
      const set: Record<string, unknown> = { ...patch };
      if (patch.name !== undefined) set.nameKey = patch.name.trim().toLowerCase();
      try {
        return await PublishingAccount.findOneAndUpdate(
          { ...scope(ctx), _id: toObjectId(id) },
          { $set: set },
          { returnDocument: 'after', runValidators: true },
        ).lean<PublishingAccountDoc>();
      } catch (err) {
        if (isDuplicateKey(err)) throw new DuplicatePublishingAccountNameError();
        throw err;
      }
    },

    async remove(ctx: WorkspaceContext, id: string): Promise<boolean> {
      const result = await PublishingAccount.deleteOne({ ...scope(ctx), _id: toObjectId(id) });
      return result.deletedCount === 1;
    },
  };
}

export type AutomationFields = Pick<
  AutomationDoc,
  | 'name'
  | 'content'
  | 'ai'
  | 'platform'
  | 'accountId'
  | 'design'
  | 'approvalRequired'
  | 'groups'
  | 'engine'
  | 'planStatus'
  | 'targetSpec'
>;

export function createAutomationRepository(db: Database) {
  const { Automation } = db.models;
  const scope = (ctx: WorkspaceContext) => ({ workspaceId: toObjectId(ctx.workspaceId) });

  return {
    /**
     * Live Facebook publishing automations, most recently changed first: what today's Automations
     * page lists. Documents without an engine predate ADR-042 and are Facebook ones.
     */
    list: (ctx: WorkspaceContext) =>
      Automation.find({
        ...scope(ctx),
        archivedAt: null,
        engine: db.mongoose.trusted({ $in: [null, 'social_post'] }),
      })
        .sort({ updatedAt: -1 })
        .lean<AutomationDoc[]>(),

    /** Every live automation, of every engine (ADR-042). */
    listAll: (ctx: WorkspaceContext) =>
      Automation.find({ ...scope(ctx), archivedAt: null })
        .sort({ updatedAt: -1 })
        .lean<AutomationDoc[]>(),

    /** An existing trigger adopted as a legacy automation (ADR-042); its trigger keeps running it. */
    async createLegacy(
      ctx: WorkspaceContext,
      input: {
        id: Types.ObjectId;
        name: string;
        instruction: string;
        triggerId: Types.ObjectId;
        legacyTarget: { type: string; id: Types.ObjectId };
        status: AutomationStatusName;
        ai: { connectionId: Types.ObjectId; model: string | null } | null;
        createdBy: Types.ObjectId | null;
      },
    ): Promise<AutomationDoc> {
      const [doc] = await Automation.create([
        {
          _id: input.id,
          workspaceId: toObjectId(ctx.workspaceId),
          name: input.name,
          status: input.status,
          engine: 'legacy',
          planStatus: 'legacy',
          targetSpec: { kind: 'legacy' },
          instruction: input.instruction,
          legacyTarget: input.legacyTarget,
          triggerId: input.triggerId,
          ...(input.ai ? { ai: input.ai } : {}),
          createdBy: input.createdBy,
          updatedBy: input.createdBy,
        },
      ]);
      if (!doc) throw new Error('automation insert failed');
      return doc.toObject();
    },

    /** Keeps a legacy automation in step with its trigger (name, on/off) while the Triggers page exists. */
    syncLegacy: (
      ctx: WorkspaceContext,
      triggerId: string | Types.ObjectId,
      patch: Partial<Pick<AutomationDoc, 'name' | 'status' | 'instruction'>>,
    ) =>
      Automation.updateOne(
        { ...scope(ctx), triggerId: toObjectId(triggerId), engine: 'legacy', archivedAt: null },
        { $set: patch },
        { runValidators: true },
      ),

    /** Soft delete (runs and posts keep their link). */
    archive: async (ctx: WorkspaceContext, id: string | Types.ObjectId, at: Date) =>
      (
        await Automation.updateOne(
          { ...scope(ctx), _id: toObjectId(id), archivedAt: null },
          { $set: { archivedAt: at } },
        )
      ).modifiedCount === 1,

    /** Live automations (all workspaces) whose trigger is missing or deleted (ADR-042 reconciler). */
    withMissingTrigger: (limit: number) =>
      Automation.aggregate<
        Pick<AutomationDoc, '_id' | 'workspaceId' | 'name' | 'engine' | 'status' | 'triggerId'>
      >([
        { $match: { archivedAt: null, triggerId: { $type: 'objectId' } } },
        {
          $lookup: {
            from: 'triggers',
            let: { ws: '$workspaceId', id: '$triggerId' },
            pipeline: [
              {
                $match: {
                  $expr: { $and: [{ $eq: ['$workspaceId', '$$ws'] }, { $eq: ['$_id', '$$id'] }] },
                  deletedAt: null,
                },
              },
              { $project: { _id: 1 } },
            ],
            as: 'trigger',
          },
        },
        { $match: { trigger: { $size: 0 } } },
        { $project: { _id: 1, workspaceId: 1, name: 1, engine: 1, status: 1, triggerId: 1 } },
        { $limit: limit },
      ]).option({ crossWorkspace: true } as Record<string, unknown>),

    /** Includes archived automations, so old runs and triggers can still name them. */
    get: (ctx: WorkspaceContext, id: string | Types.ObjectId) =>
      Automation.findOne({ ...scope(ctx), _id: toObjectId(id) }).lean<AutomationDoc>(),

    getMany: (ctx: WorkspaceContext, ids: Array<string | Types.ObjectId>) =>
      Automation.find({ ...scope(ctx), _id: db.mongoose.trusted({ $in: ids.map(toObjectId) }) }).lean<
        AutomationDoc[]
      >(),

    async create(
      ctx: WorkspaceContext,
      input: AutomationFields & {
        id: Types.ObjectId;
        triggerId: Types.ObjectId;
        status: AutomationStatusName;
        createdBy: string | null;
      },
    ): Promise<AutomationDoc> {
      const { id, createdBy, ...fields } = input;
      const doc = await Automation.create({
        ...fields,
        _id: id,
        workspaceId: toObjectId(ctx.workspaceId),
        createdBy: createdBy ? toObjectId(createdBy) : null,
        updatedBy: createdBy ? toObjectId(createdBy) : null,
      });
      return doc.toObject();
    },

    update: (
      ctx: WorkspaceContext,
      id: string | Types.ObjectId,
      patch: Partial<AutomationFields & Pick<AutomationDoc, 'status' | 'archivedAt'>>,
      updatedBy: string | null,
    ) =>
      Automation.findOneAndUpdate(
        { ...scope(ctx), _id: toObjectId(id), archivedAt: null },
        { $set: { ...patch, updatedBy: updatedBy ? toObjectId(updatedBy) : null } },
        { returnDocument: 'after', runValidators: true },
      ).lean<AutomationDoc>(),

    /** A task Aivanta planned (ADR-044): the three inputs, the checked plan and its trigger. */
    async createPlanned(
      ctx: WorkspaceContext,
      input: Pick<
        AutomationDoc,
        | 'name'
        | 'engine'
        | 'targetSpec'
        | 'instruction'
        | 'plan'
        | 'plannedAt'
        | 'planConnectionId'
        | 'managedPromptId'
        | 'ai'
        | 'triggerId'
        | 'status'
      > & { id: Types.ObjectId; createdBy: string | null },
    ): Promise<AutomationDoc> {
      const { id, createdBy, ...fields } = input;
      const by = createdBy ? toObjectId(createdBy) : null;
      const doc = await Automation.create({
        ...fields,
        _id: id,
        workspaceId: toObjectId(ctx.workspaceId),
        planStatus: 'planned',
        createdBy: by,
        updatedBy: by,
      });
      return doc.toObject();
    },

    /** Only for undoing a create whose trigger could not be saved. */
    remove: (ctx: WorkspaceContext, id: string | Types.ObjectId) =>
      Automation.deleteOne({ ...scope(ctx), _id: toObjectId(id) }),

    /** The live automation that owns a trigger, if any. */
    byTrigger: (ctx: WorkspaceContext, triggerId: string | Types.ObjectId) =>
      Automation.findOne({
        ...scope(ctx),
        triggerId: toObjectId(triggerId),
        archivedAt: null,
      }).lean<AutomationDoc>(),

    /** Live automations that publish through an account (it cannot be removed while any exist). */
    countUsingAccount: (ctx: WorkspaceContext, accountId: string) =>
      Automation.countDocuments({ ...scope(ctx), accountId: toObjectId(accountId), archivedAt: null }),
  };
}

export interface NewSocialPost {
  runId: Types.ObjectId;
  automationId: Types.ObjectId;
  triggerId: Types.ObjectId | null;
  accountId: Types.ObjectId;
  scheduledFor: Date | null;
  contentSource: string;
  approvalRequired: boolean;
  state: SocialPostStateName;
  startedAt: Date | null;
  error?: SocialPostDoc['error'];
  message: string;
  at: Date;
}

export type SocialPostPatch = Partial<
  Pick<SocialPostDoc, 'content' | 'usage' | 'design' | 'error' | 'groups' | 'startedAt'>
> & {
  approval?: Partial<SocialPostDoc['approval']>;
  publish?: Partial<SocialPostDoc['publish']>;
};

export interface SocialPostCounts {
  published: number;
  failed: number;
  needsVerification: number;
  awaitingApproval: number;
  skipped: number;
}

export function createSocialPostRepository(db: Database) {
  const { SocialPost } = db.models;
  const scope = (ctx: WorkspaceContext) => ({ workspaceId: toObjectId(ctx.workspaceId) });
  const event = (state: SocialPostStateName, message: string, at: Date) => ({
    $each: [{ at, state, message: message.slice(0, 500) }],
    $slice: -HISTORY_LIMIT,
  });

  /** `{ approval: { decision } }` → `{ 'approval.decision': … }`, so sibling fields are kept. */
  function flatten(patch: SocialPostPatch): Record<string, unknown> {
    const { approval, publish, ...rest } = patch;
    const set: Record<string, unknown> = { ...rest };
    for (const [key, value] of Object.entries(approval ?? {})) set[`approval.${key}`] = value;
    for (const [key, value] of Object.entries(publish ?? {})) set[`publish.${key}`] = value;
    return set;
  }

  return {
    get: (ctx: WorkspaceContext, id: string | Types.ObjectId) =>
      SocialPost.findOne({ ...scope(ctx), _id: toObjectId(id) }).lean<SocialPostDoc>(),

    getByRun: (ctx: WorkspaceContext, runId: string | Types.ObjectId) =>
      SocialPost.findOne({ ...scope(ctx), runId: toObjectId(runId) }).lean<SocialPostDoc>(),

    /**
     * The post of a run, created on first use. Calling it again (a retry, a recovered run) returns
     * the existing post unchanged.
     */
    async ensureForRun(ctx: WorkspaceContext, input: NewSocialPost): Promise<SocialPostDoc> {
      const filter = { ...scope(ctx), runId: input.runId };
      const insert = {
        automationId: input.automationId,
        triggerId: input.triggerId,
        state: input.state,
        scheduledFor: input.scheduledFor,
        startedAt: input.startedAt,
        contentSource: input.contentSource,
        approval: { required: input.approvalRequired, decision: null, decidedAt: null, decidedBy: null },
        publish: {
          accountId: input.accountId,
          attemptedAt: null,
          postId: null,
          postUrl: null,
          publishedAt: null,
          requests: 0,
        },
        error: input.error ?? null,
        history: [{ at: input.at, state: input.state, message: input.message.slice(0, 500) }],
      };
      try {
        return (await SocialPost.findOneAndUpdate(
          filter,
          { $setOnInsert: insert },
          { upsert: true, returnDocument: 'after', runValidators: true },
        ).lean<SocialPostDoc>()) as SocialPostDoc;
      } catch (err) {
        // Two attempts of the same run raced on the unique index: the other one created it.
        if (!isDuplicateKey(err)) throw err;
        return (await SocialPost.findOne(filter).lean<SocialPostDoc>()) as SocialPostDoc;
      }
    },

    /**
     * Move a post to `to` only if it is still in one of the `from` states (compare-and-set), so two
     * workers or a late retry can never both act on it. Returns null when the state had moved on.
     * `requests` counts a new publish request; `maxRequests` also requires that no more than that
     * many were made, so a late clean-up never undoes a request a person made meanwhile.
     */
    transition(
      ctx: WorkspaceContext,
      id: string | Types.ObjectId,
      from: readonly SocialPostStateName[],
      to: SocialPostStateName,
      message: string,
      at: Date,
      patch: SocialPostPatch = {},
      options: { requests?: number; maxRequests?: number } = {},
    ): Promise<SocialPostDoc | null> {
      return SocialPost.findOneAndUpdate(
        {
          ...scope(ctx),
          _id: toObjectId(id),
          state: db.mongoose.trusted({ $in: [...from] }),
          ...(options.maxRequests === undefined
            ? {}
            : { 'publish.requests': db.mongoose.trusted({ $lte: options.maxRequests }) }),
        },
        {
          $set: { ...flatten(patch), state: to },
          $push: { history: event(to, message, at) },
          ...(options.requests ? { $inc: { 'publish.requests': options.requests } } : {}),
        },
        { returnDocument: 'after', runValidators: true },
      ).lean<SocialPostDoc>();
    },

    /**
     * Record that a post is about to be sent to the platform. False when an attempt is already on
     * record (another worker, or an earlier try whose outcome is unknown): do not send.
     */
    async markPublishAttempt(ctx: WorkspaceContext, id: string | Types.ObjectId, at: Date): Promise<boolean> {
      const result = await SocialPost.updateOne(
        {
          ...scope(ctx),
          _id: toObjectId(id),
          state: 'publishing',
          'publish.attemptedAt': null,
          'publish.postId': null,
        },
        { $set: { 'publish.attemptedAt': at } },
      );
      return result.modifiedCount === 1;
    },

    /** Save fields without changing the state. */
    patch: (ctx: WorkspaceContext, id: string | Types.ObjectId, patch: SocialPostPatch) =>
      SocialPost.findOneAndUpdate(
        { ...scope(ctx), _id: toObjectId(id) },
        { $set: flatten(patch) },
        { returnDocument: 'after', runValidators: true },
      ).lean<SocialPostDoc>(),

    async list(
      ctx: WorkspaceContext,
      automationId: string,
      options: { page: number; pageSize: number; state?: SocialPostStateName },
    ): Promise<{ items: SocialPostDoc[]; total: number }> {
      const filter = {
        ...scope(ctx),
        automationId: toObjectId(automationId),
        ...(options.state ? { state: options.state } : {}),
      };
      const [items, total] = await Promise.all([
        SocialPost.find(filter)
          .sort({ createdAt: -1 })
          .skip((options.page - 1) * options.pageSize)
          .limit(options.pageSize)
          .lean<SocialPostDoc[]>(),
        SocialPost.countDocuments(filter),
      ]);
      return { items, total };
    },

    /** What earlier posts of an automation said, newest first, so the next one can differ. */
    async recentContent(
      ctx: WorkspaceContext,
      automationId: string | Types.ObjectId,
      limit: number,
      excludeId: Types.ObjectId,
    ): Promise<SocialPostContentDoc[]> {
      const docs = await SocialPost.find({
        ...scope(ctx),
        automationId: toObjectId(automationId),
        _id: db.mongoose.trusted({ $ne: excludeId }),
        content: db.mongoose.trusted({ $ne: null }),
      })
        .sort({ createdAt: -1 })
        .limit(limit)
        .select('content')
        .lean<Array<Pick<SocialPostDoc, 'content'>>>();
      return docs.flatMap((doc) => (doc.content ? [doc.content] : []));
    },

    /** Posts of an automation created before this one: picks the next image in rotation. */
    countBefore: (ctx: WorkspaceContext, automationId: string | Types.ObjectId, createdAt: Date) =>
      SocialPost.countDocuments({
        ...scope(ctx),
        automationId: toObjectId(automationId),
        createdAt: db.mongoose.trusted({ $lt: createdAt }),
      }),

    /** Totals per automation for the manager page. */
    async counts(
      ctx: WorkspaceContext,
      automationIds: Types.ObjectId[],
    ): Promise<Map<string, SocialPostCounts>> {
      const rows = await SocialPost.aggregate<{
        _id: { a: Types.ObjectId; s: SocialPostStateName };
        n: number;
      }>([
        { $match: { ...scope(ctx), automationId: { $in: automationIds } } },
        { $group: { _id: { a: '$automationId', s: '$state' }, n: { $sum: 1 } } },
      ]);
      const result = new Map<string, SocialPostCounts>();
      for (const row of rows) {
        const key = row._id.a.toString();
        const counts = result.get(key) ?? {
          published: 0,
          failed: 0,
          needsVerification: 0,
          awaitingApproval: 0,
          skipped: 0,
        };
        if (row._id.s === 'published') counts.published = row.n;
        else if (row._id.s === 'failed') counts.failed = row.n;
        else if (row._id.s === 'needs_verification') counts.needsVerification = row.n;
        else if (row._id.s === 'awaiting_approval') counts.awaitingApproval = row.n;
        else if (row._id.s === 'skipped') counts.skipped = row.n;
        result.set(key, counts);
      }
      return result;
    },

    /** The newest post of each automation. */
    async latest(
      ctx: WorkspaceContext,
      automationIds: Types.ObjectId[],
    ): Promise<Map<string, SocialPostDoc>> {
      const docs = await Promise.all(
        automationIds.map((automationId) =>
          SocialPost.findOne({ ...scope(ctx), automationId })
            .sort({ createdAt: -1 })
            .lean<SocialPostDoc>(),
        ),
      );
      return new Map(docs.flatMap((doc) => (doc ? [[doc.automationId.toString(), doc] as const] : [])));
    },

    /** Stop: posts still waiting for approval will not be published. */
    async skipAwaiting(
      ctx: WorkspaceContext,
      automationId: string | Types.ObjectId,
      message: string,
      at: Date,
    ): Promise<number> {
      const result = await SocialPost.updateMany(
        { ...scope(ctx), automationId: toObjectId(automationId), state: 'awaiting_approval' },
        { $set: { state: 'skipped' }, $push: { history: event('skipped', message, at) } },
      );
      return result.modifiedCount;
    },

    /** Tick or untick one group of the sharing checklist. */
    setGroupShared: (ctx: WorkspaceContext, id: string, url: string, sharedAt: Date | null) =>
      SocialPost.findOneAndUpdate(
        { ...scope(ctx), _id: toObjectId(id), 'groups.url': url },
        { $set: { 'groups.$.sharedAt': sharedAt } },
        { returnDocument: 'after' },
      ).lean<SocialPostDoc>(),
  };
}

export type PublishingAccountRepository = ReturnType<typeof createPublishingAccountRepository>;
export type AutomationRepository = ReturnType<typeof createAutomationRepository>;
export type SocialPostRepository = ReturnType<typeof createSocialPostRepository>;
