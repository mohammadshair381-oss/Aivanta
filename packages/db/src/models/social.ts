// Social publishing automations: connected publishing accounts (a Facebook Page and its encrypted
// access token), the automations themselves (a saved content source, the AI connection, design and
// approval settings — the schedule lives on the automation's trigger) and one `socialPosts`
// document per occurrence, keyed by the run that produced it.
import { Schema, type Types } from 'mongoose';
import { workspaceScoped } from './workspace-scope';

export const SOCIAL_PLATFORMS = ['facebook_page'] as const;
export type SocialPlatformName = (typeof SOCIAL_PLATFORMS)[number];

export interface PublishingAccountDoc {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  name: string;
  /** Lower-cased name; uniqueness is case-insensitive per workspace. */
  nameKey: string;
  platform: SocialPlatformName;
  pageId: string;
  pageName: string | null;
  /** `v1.<keyId>.<iv>.<tag>.<ciphertext>`; never selected by default. */
  encryptedAccessToken: string | null;
  tokenPreview: string | null;
  graphApiVersion: string | null;
  status: 'ok' | 'error' | 'untested';
  lastCheckedAt: Date | null;
  lastError: string | null;
  createdBy: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

export const publishingAccountSchema = new Schema<PublishingAccountDoc>(
  {
    name: { type: String, required: true, trim: true, minlength: 1, maxlength: 80 },
    nameKey: { type: String, required: true, maxlength: 80 },
    platform: { type: String, enum: SOCIAL_PLATFORMS, required: true, immutable: true },
    pageId: { type: String, required: true, match: /^\d{5,32}$/ },
    pageName: { type: String, default: null, maxlength: 200 },
    encryptedAccessToken: { type: String, default: null, select: false, maxlength: 4_000 },
    tokenPreview: { type: String, default: null, maxlength: 20 },
    graphApiVersion: { type: String, default: null, match: /^v\d{1,2}\.\d{1,2}$/ },
    status: { type: String, enum: ['ok', 'error', 'untested'], required: true, default: 'untested' },
    lastCheckedAt: { type: Date, default: null },
    lastError: { type: String, default: null, maxlength: 500 },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { collection: 'publishingAccounts', timestamps: true, minimize: false },
);
publishingAccountSchema.plugin(workspaceScoped);
publishingAccountSchema.index({ workspaceId: 1, nameKey: 1 }, { unique: true });

export const AUTOMATION_STATUSES = ['draft', 'active', 'paused', 'stopped'] as const;
export type AutomationStatusName = (typeof AUTOMATION_STATUSES)[number];
export const DESIGN_MODES = ['none', 'image_urls'] as const;

export interface AutomationContentDoc {
  source: string;
  category: string;
  language: string;
  tone: string;
  audience: string;
  instructions: string;
  hashtagCount: number;
}

/**
 * What runs an automation (ADR-042). `social_post`: the Facebook publisher (every automation made
 * before ADR-042). `legacy`: an existing trigger adopted as an automation; its `legacyTarget` (a
 * prompt, browser task or workflow) runs exactly as before. The others are planned automations
 * (design §5, Phase 3 onward).
 */
export const AUTOMATION_ENGINES = [
  'social_post',
  'agent_folder',
  'agent_website',
  'answer',
  'legacy',
] as const;
export type AutomationEngineName = (typeof AUTOMATION_ENGINES)[number];
/** `planned`: saved with a validated plan. `draft`: not planned yet, cannot run. `legacy`: made before plans existed. */
export const PLAN_STATUSES = ['planned', 'draft', 'legacy'] as const;
export type PlanStatusName = (typeof PLAN_STATUSES)[number];
export const TARGET_KINDS = [
  'folder',
  'website',
  'facebook_page',
  'webhook',
  'email',
  'show_me',
  'legacy',
] as const;
export type TargetKindName = (typeof TARGET_KINDS)[number];

/** The automation's Target input, as the user chose it. */
export interface AutomationTargetSpecDoc {
  kind: TargetKindName;
  /** folder: absolute path inside an allowed agent folder. */
  path?: string | null;
  /** website: the URL whose origin is the allowed scope; webhook: the receiving URL. */
  url?: string | null;
  /** facebook_page: the publishing account. */
  accountId?: Types.ObjectId | null;
  /** website: a saved sign-in (browser session). */
  sessionId?: Types.ObjectId | null;
  /** email: the address that receives the result. */
  to?: string | null;
}

/** Documents written before ADR-042 have no engine: they are all Facebook automations. */
export const engineOf = (doc: { engine?: AutomationEngineName | null }): AutomationEngineName =>
  doc.engine ?? 'social_post';

export interface AutomationDoc {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  name: string;
  /** Missing on documents written before ADR-042 (read with `engineOf`). */
  engine?: AutomationEngineName;
  planStatus?: PlanStatusName;
  targetSpec?: AutomationTargetSpecDoc | null;
  /** The user's instruction (planned automations); a description for legacy ones. */
  instruction?: string;
  /** The validated plan (design §5.2); null for drafts and legacy automations. */
  plan?: Record<string, unknown> | null;
  plannedAt?: Date | null;
  /** The connection that made the plan (it may later differ from `ai.connectionId`). */
  planConnectionId?: Types.ObjectId | null;
  /** `answer` automations: the internal prompt they run (Phase 4). */
  managedPromptId?: Types.ObjectId | null;
  /** `legacy` automations: what their trigger runs. */
  legacyTarget?: { type: string; id: Types.ObjectId } | null;
  /**
   * What the owner last asked for. The trigger's `enabled` flag decides whether anything fires, so
   * `active` here with a disabled trigger reads as paused.
   */
  status: AutomationStatusName;
  /** The fields below up to `groups` are required for Facebook automations only. */
  content: AutomationContentDoc;
  /** The assigned AI connection and model (by connection ID, never by name: design R-6). */
  ai: { connectionId: Types.ObjectId; model: string | null };
  platform: SocialPlatformName;
  accountId: Types.ObjectId;
  design: { mode: (typeof DESIGN_MODES)[number]; imageUrls: string[] };
  approvalRequired: boolean;
  /** Facebook groups for the manual sharing checklist. */
  groups: Array<{ name: string; url: string }>;
  /** The one trigger that fires this automation (unique per workspace); none for drafts. */
  triggerId: Types.ObjectId;
  archivedAt: Date | null;
  createdBy: Types.ObjectId | null;
  updatedBy: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Required only for Facebook automations (documents without an engine are Facebook ones). */
function isSocial(this: { engine?: string | null; ownerDocument?: () => { engine?: string | null } }) {
  const owner = typeof this.ownerDocument === 'function' ? this.ownerDocument() : this;
  return (owner.engine ?? 'social_post') === 'social_post';
}
function needsTrigger(this: { planStatus?: string | null }) {
  return this.planStatus !== 'draft';
}

const groupSchema = new Schema(
  {
    name: { type: String, required: true, maxlength: 100 },
    url: { type: String, required: true, maxlength: 2_000 },
  },
  { _id: false },
);

export const automationSchema = new Schema<AutomationDoc>(
  {
    name: { type: String, required: true, trim: true, minlength: 1, maxlength: 100 },
    status: { type: String, enum: AUTOMATION_STATUSES, required: true, default: 'draft' },
    engine: { type: String, enum: AUTOMATION_ENGINES },
    planStatus: { type: String, enum: PLAN_STATUSES },
    targetSpec: {
      type: new Schema<AutomationTargetSpecDoc>(
        {
          kind: { type: String, enum: TARGET_KINDS, required: true },
          path: { type: String, default: null, maxlength: 1_000 },
          url: { type: String, default: null, maxlength: 2_000 },
          accountId: { type: Schema.Types.ObjectId, ref: 'PublishingAccount', default: null },
          sessionId: { type: Schema.Types.ObjectId, ref: 'BrowserSession', default: null },
          to: { type: String, default: null, maxlength: 320 },
        },
        { _id: false },
      ),
      default: null,
    },
    instruction: { type: String, default: '', maxlength: 4_000 },
    plan: { type: Schema.Types.Mixed, default: null },
    plannedAt: { type: Date, default: null },
    planConnectionId: { type: Schema.Types.ObjectId, ref: 'ProviderConnection', default: null },
    managedPromptId: { type: Schema.Types.ObjectId, ref: 'Prompt', default: null },
    legacyTarget: {
      type: new Schema(
        {
          type: { type: String, required: true, maxlength: 40 },
          id: { type: Schema.Types.ObjectId, required: true },
        },
        { _id: false },
      ),
      default: null,
    },
    content: {
      type: new Schema<AutomationContentDoc>(
        {
          source: { type: String, required: true, minlength: 1, maxlength: 5_000 },
          category: { type: String, default: '', maxlength: 80 },
          language: { type: String, required: true, maxlength: 40 },
          tone: { type: String, default: '', maxlength: 80 },
          audience: { type: String, default: '', maxlength: 200 },
          instructions: { type: String, default: '', maxlength: 2_000 },
          hashtagCount: { type: Number, required: true, min: 0, max: 15 },
        },
        { _id: false },
      ),
      required: isSocial,
    },
    ai: {
      type: new Schema(
        {
          connectionId: { type: Schema.Types.ObjectId, ref: 'ProviderConnection', required: isSocial },
          model: { type: String, default: null, maxlength: 200 },
        },
        { _id: false },
      ),
      required: isSocial,
    },
    platform: { type: String, enum: SOCIAL_PLATFORMS, required: isSocial },
    accountId: { type: Schema.Types.ObjectId, ref: 'PublishingAccount', required: isSocial },
    design: {
      type: new Schema(
        {
          mode: { type: String, enum: DESIGN_MODES, required: true },
          imageUrls: { type: [{ type: String, maxlength: 2_000 }], default: [] },
        },
        { _id: false },
      ),
      required: isSocial,
    },
    approvalRequired: { type: Boolean, required: true, default: false },
    groups: { type: [groupSchema], default: [] },
    triggerId: { type: Schema.Types.ObjectId, ref: 'Trigger', required: needsTrigger },
    archivedAt: { type: Date, default: null },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { collection: 'automations', timestamps: true, minimize: false },
);
automationSchema.plugin(workspaceScoped);
automationSchema.index({ workspaceId: 1, archivedAt: 1, updatedAt: -1 });
automationSchema.index({ workspaceId: 1, accountId: 1 });
automationSchema.index({ workspaceId: 1, triggerId: 1 });
/**
 * One trigger per automation, enforced by the database (ADR-042). A separately named index next to
 * the older non-unique one above, which stays (dropping an index needs owner approval).
 */
automationSchema.index(
  { workspaceId: 1, triggerId: 1 },
  {
    name: 'automation_trigger_unique',
    unique: true,
    partialFilterExpression: { triggerId: { $type: 'objectId' } },
  },
);

export const SOCIAL_POST_STATES = [
  'pending',
  'generating_content',
  'generating_design',
  'awaiting_approval',
  'publishing',
  'published',
  'failed',
  'needs_verification',
  'skipped',
] as const;
export type SocialPostStateName = (typeof SOCIAL_POST_STATES)[number];

export interface SocialPostContentDoc {
  title: string;
  caption: string;
  hashtags: string[];
  /** The text that is published. */
  message: string;
}

export interface SocialPostUsageDoc {
  connectionId: Types.ObjectId;
  connectionName: string;
  providerType: string;
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
  costMicroUsd: number | null;
}

export interface SocialPostPublishDoc {
  accountId: Types.ObjectId;
  /**
   * Set just before the post is sent to the platform and cleared only when the platform certainly
   * did not take it. Set without a `postId` means "the outcome is unknown": never send again
   * without checking the Page first.
   */
  attemptedAt: Date | null;
  postId: string | null;
  postUrl: string | null;
  publishedAt: Date | null;
  /** Publish or check jobs requested so far (each gets its own job ID). */
  requests: number;
}

export interface SocialPostDoc {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  automationId: Types.ObjectId;
  triggerId: Types.ObjectId | null;
  /** The run that produced this post: one post per run, however often the run is retried. */
  runId: Types.ObjectId;
  state: SocialPostStateName;
  scheduledFor: Date | null;
  startedAt: Date | null;
  /** The content source as it was when this post was written. */
  contentSource: string;
  content: SocialPostContentDoc | null;
  usage: SocialPostUsageDoc | null;
  design: { mode: (typeof DESIGN_MODES)[number]; imageUrl: string | null } | null;
  approval: {
    required: boolean;
    decision: 'approved' | 'rejected' | null;
    decidedAt: Date | null;
    decidedBy: Types.ObjectId | null;
  };
  publish: SocialPostPublishDoc;
  groups: Array<{ name: string; url: string; sharedAt: Date | null }>;
  error: { category: string; message: string } | null;
  history: Array<{ at: Date; state: SocialPostStateName; message: string }>;
  createdAt: Date;
  updatedAt: Date;
}

export const socialPostSchema = new Schema<SocialPostDoc>(
  {
    automationId: { type: Schema.Types.ObjectId, ref: 'Automation', required: true },
    triggerId: { type: Schema.Types.ObjectId, ref: 'Trigger', default: null },
    runId: { type: Schema.Types.ObjectId, ref: 'Run', required: true },
    state: { type: String, enum: SOCIAL_POST_STATES, required: true, default: 'pending' },
    scheduledFor: { type: Date, default: null },
    startedAt: { type: Date, default: null },
    contentSource: { type: String, required: true, maxlength: 5_000 },
    content: {
      type: new Schema<SocialPostContentDoc>(
        {
          title: { type: String, default: '', maxlength: 300 },
          caption: { type: String, required: true, maxlength: 10_000 },
          hashtags: { type: [{ type: String, maxlength: 120 }], default: [] },
          message: { type: String, required: true, maxlength: 20_000 },
        },
        { _id: false },
      ),
      default: null,
    },
    usage: {
      type: new Schema<SocialPostUsageDoc>(
        {
          connectionId: { type: Schema.Types.ObjectId, required: true },
          connectionName: { type: String, required: true, maxlength: 80 },
          providerType: { type: String, required: true, maxlength: 40 },
          model: { type: String, required: true, maxlength: 200 },
          inputTokens: { type: Number, default: null, min: 0 },
          outputTokens: { type: Number, default: null, min: 0 },
          costMicroUsd: { type: Number, default: null, min: 0 },
        },
        { _id: false },
      ),
      default: null,
    },
    design: {
      type: new Schema(
        {
          mode: { type: String, enum: DESIGN_MODES, required: true },
          imageUrl: { type: String, default: null, maxlength: 2_000 },
        },
        { _id: false },
      ),
      default: null,
    },
    approval: {
      type: new Schema(
        {
          required: { type: Boolean, required: true, default: false },
          decision: { type: String, enum: ['approved', 'rejected', null], default: null },
          decidedAt: { type: Date, default: null },
          decidedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
        },
        { _id: false },
      ),
      default: () => ({}),
    },
    publish: {
      type: new Schema<SocialPostPublishDoc>(
        {
          accountId: { type: Schema.Types.ObjectId, ref: 'PublishingAccount', required: true },
          attemptedAt: { type: Date, default: null },
          postId: { type: String, default: null, maxlength: 200 },
          postUrl: { type: String, default: null, maxlength: 2_000 },
          publishedAt: { type: Date, default: null },
          requests: { type: Number, required: true, default: 0, min: 0 },
        },
        { _id: false },
      ),
      required: true,
    },
    groups: {
      type: [
        new Schema(
          {
            name: { type: String, required: true, maxlength: 100 },
            url: { type: String, required: true, maxlength: 2_000 },
            sharedAt: { type: Date, default: null },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    error: {
      type: new Schema(
        {
          category: { type: String, required: true, maxlength: 40 },
          message: { type: String, required: true, maxlength: 2_000 },
        },
        { _id: false },
      ),
      default: null,
    },
    history: {
      type: [
        new Schema(
          {
            at: { type: Date, required: true },
            state: { type: String, enum: SOCIAL_POST_STATES, required: true },
            message: { type: String, required: true, maxlength: 500 },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
  },
  { collection: 'socialPosts', timestamps: true, minimize: false },
);
socialPostSchema.plugin(workspaceScoped);
// One post per run: a retried or recovered run finds its post instead of writing a second one.
socialPostSchema.index({ workspaceId: 1, runId: 1 }, { unique: true });
socialPostSchema.index({ workspaceId: 1, automationId: 1, createdAt: -1 });
socialPostSchema.index({ workspaceId: 1, automationId: 1, state: 1, createdAt: -1 });
