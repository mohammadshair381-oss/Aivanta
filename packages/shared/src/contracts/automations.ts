// Social publishing automations: a saved content source that is turned into a fresh post at every
// slot of a weekly schedule and published to a connected account (a Facebook Page, through Meta's
// Graph API). The schedule lives on the automation's trigger; these contracts cover the rest.
import { z } from 'zod';
import { idSchema, isoDateTimeSchema, listQuerySchema, paginatedSchema } from './common';
import { misfirePolicySchema, weeklySlotSchema } from './triggers';

export const socialPlatformSchema = z.enum(['facebook_page']);
export type SocialPlatform = z.infer<typeof socialPlatformSchema>;

// ── Publishing accounts ──────────────────────────────────────────────────────────────────────

const accountFields = {
  name: z.string().trim().min(1, 'Name is required').max(80),
  platform: socialPlatformSchema.default('facebook_page'),
  pageId: z
    .string()
    .trim()
    .regex(/^\d{5,32}$/, 'Enter the numeric Page ID'),
  /** Pin a Graph API version (e.g. "v24.0"); null uses the Meta app's default version. */
  graphApiVersion: z
    .string()
    .trim()
    .regex(/^v\d{1,2}\.\d{1,2}$/, 'Use a version like v24.0')
    .nullable()
    .default(null),
};
const accessTokenSchema = z.string().trim().min(20, 'Paste the Page access token').max(1_000);

export const createPublishingAccountSchema = z.object({ ...accountFields, accessToken: accessTokenSchema });
export type CreatePublishingAccount = z.input<typeof createPublishingAccountSchema>;
/** Leave `accessToken` out to keep the stored token. */
export const updatePublishingAccountSchema = z.object({
  ...accountFields,
  accessToken: accessTokenSchema.optional(),
});
export type UpdatePublishingAccount = z.input<typeof updatePublishingAccountSchema>;

export const publishingAccountSchema = z.object({
  id: idSchema,
  name: z.string(),
  platform: socialPlatformSchema,
  pageId: z.string(),
  /** The Page's name as Meta reported it at the last check. */
  pageName: z.string().nullable(),
  /** The last characters of the stored token; the token itself is never returned. */
  tokenPreview: z.string().nullable(),
  graphApiVersion: z.string().nullable(),
  status: z.enum(['ok', 'error', 'untested']),
  lastCheckedAt: isoDateTimeSchema.nullable(),
  lastError: z.string().nullable(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type PublishingAccount = z.infer<typeof publishingAccountSchema>;
export const publishingAccountListSchema = z.object({ items: z.array(publishingAccountSchema) });

export const publishingAccountCheckSchema = z.object({
  ok: z.boolean(),
  message: z.string().nullable(),
  account: publishingAccountSchema,
});
export type PublishingAccountCheck = z.infer<typeof publishingAccountCheckSchema>;

// ── Automations ──────────────────────────────────────────────────────────────────────────────

/** `draft` = saved but never started. `stopped` = switched off; waiting approvals were skipped. */
export const automationStatusSchema = z.enum(['draft', 'active', 'paused', 'stopped']);
export type AutomationStatus = z.infer<typeof automationStatusSchema>;

export const automationContentSchema = z.object({
  /** What every post is about. Saved once and reused at every run. */
  source: z.string().trim().min(1, 'Describe what the posts are about').max(5_000),
  category: z.string().trim().max(80).default(''),
  language: z.string().trim().min(1, 'Choose a language').max(40).default('English'),
  tone: z.string().trim().max(80).default(''),
  audience: z.string().trim().max(200).default(''),
  /** Extra rules for the writer, e.g. "always end with a question". */
  instructions: z.string().trim().max(2_000).default(''),
  hashtagCount: z.number().int().min(0).max(15).default(5),
});
export type AutomationContent = z.infer<typeof automationContentSchema>;

const httpsUrl = z
  .string()
  .trim()
  .max(2_000)
  .refine((value) => /^https:\/\/[^\s]+$/i.test(value) && URL.canParse(value), 'Enter an https:// link');

/**
 * `none` publishes text only. `image_urls` attaches one of your own hosted images (for example
 * designs exported from Canva), taking the next one at every post.
 */
export const automationDesignSchema = z
  .object({
    mode: z.enum(['none', 'image_urls']),
    imageUrls: z.array(httpsUrl).max(50).default([]),
  })
  .refine((design) => design.mode === 'none' || design.imageUrls.length > 0, {
    path: ['imageUrls'],
    message: 'Add at least one image link',
  });
export type AutomationDesign = z.infer<typeof automationDesignSchema>;

/** A Facebook group for the manual sharing checklist (groups are never posted to automatically). */
export const automationGroupSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(100),
  url: httpsUrl,
});
export type AutomationGroup = z.infer<typeof automationGroupSchema>;

export const automationScheduleSchema = z.object({
  timezone: z.string().trim().min(1, 'Choose a timezone').max(64),
  slots: z.array(weeklySlotSchema).min(1, 'Add at least one day and time').max(50),
  /**
   * A post missed while the worker was down: `fire_once` publishes one late post and skips older
   * ones; `skip` drops them all and waits for the next slot.
   */
  misfirePolicy: misfirePolicySchema.exclude(['catch_up']).default('fire_once'),
});
export type AutomationSchedule = z.infer<typeof automationScheduleSchema>;

export const automationInputSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(100),
  content: automationContentSchema,
  ai: z.object({
    connectionId: idSchema,
    /** null uses the connection's default model. */
    model: z.string().trim().max(200).nullable().default(null),
  }),
  platform: socialPlatformSchema.default('facebook_page'),
  accountId: idSchema,
  design: automationDesignSchema.default({ mode: 'none', imageUrls: [] }),
  /** Each post waits for a person to approve it before it is published. */
  approvalRequired: z.boolean().default(false),
  groups: z.array(automationGroupSchema).max(50).default([]),
  schedule: automationScheduleSchema,
  /** On create: start right away instead of saving a draft. Ignored on update. */
  activate: z.boolean().default(false),
});
export type AutomationInput = z.input<typeof automationInputSchema>;

export const automationActionSchema = z.object({ action: z.enum(['start', 'pause', 'stop', 'resume']) });
export type AutomationAction = z.infer<typeof automationActionSchema>['action'];

// ── Executions (one per scheduled occurrence) ────────────────────────────────────────────────

/**
 * Where one occurrence stands. The next occurrence that has not started yet is shown as
 * "Scheduled" from the trigger's next fire time and has no record of its own.
 */
export const socialPostStateSchema = z.enum([
  'pending',
  'generating_content',
  'generating_design',
  'awaiting_approval',
  'publishing',
  'published',
  'failed',
  'needs_verification',
  'skipped',
]);
export type SocialPostState = z.infer<typeof socialPostStateSchema>;

export const socialPostContentSchema = z.object({
  title: z.string(),
  caption: z.string(),
  hashtags: z.array(z.string()),
  /** The text that is published: title, caption and hashtags together. */
  message: z.string(),
});
export type SocialPostContent = z.infer<typeof socialPostContentSchema>;

export const socialPostSchema = z.object({
  /** The execution ID. */
  id: idSchema,
  runId: idSchema,
  automationId: idSchema,
  triggerId: idSchema.nullable(),
  state: socialPostStateSchema,
  /** The schedule slot; null for a manual "Run now". */
  scheduledFor: isoDateTimeSchema.nullable(),
  /** When the worker started on it. */
  startedAt: isoDateTimeSchema.nullable(),
  contentSource: z.string(),
  content: socialPostContentSchema.nullable(),
  design: z.object({ mode: z.enum(['none', 'image_urls']), imageUrl: z.string().nullable() }).nullable(),
  approval: z.object({
    required: z.boolean(),
    decision: z.enum(['approved', 'rejected']).nullable(),
    decidedAt: isoDateTimeSchema.nullable(),
  }),
  postId: z.string().nullable(),
  postUrl: z.string().nullable(),
  publishedAt: isoDateTimeSchema.nullable(),
  error: z.object({ category: z.string(), message: z.string() }).nullable(),
  /** The manual sharing checklist, filled once the post is published. */
  groups: z.array(z.object({ name: z.string(), url: z.string(), sharedAt: isoDateTimeSchema.nullable() })),
  history: z.array(z.object({ at: isoDateTimeSchema, state: socialPostStateSchema, message: z.string() })),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type SocialPost = z.infer<typeof socialPostSchema>;

export const socialPostListSchema = paginatedSchema(socialPostSchema);
export const socialPostListQuerySchema = listQuerySchema.omit({ search: true }).extend({
  state: socialPostStateSchema.optional(),
});
export type SocialPostListQuery = z.infer<typeof socialPostListQuerySchema>;

/** Optional edits made while approving. */
export const approveSocialPostSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  caption: z.string().trim().min(1).max(5_000).optional(),
  hashtags: z.array(z.string().trim().min(1).max(100)).max(30).optional(),
});
export type ApproveSocialPost = z.infer<typeof approveSocialPostSchema>;

export const rejectSocialPostSchema = z.object({ reason: z.string().trim().max(500).default('') });

/**
 * Settle a post whose publication could not be confirmed:
 *  - `check_again`: ask the Page again whether the post exists;
 *  - `published`: you found it on the Page — record its link;
 *  - `not_published`: it is not on the Page — record the failure (nothing is posted);
 *  - `publish_again`: it is not on the Page — post it now.
 */
export const resolveSocialPostSchema = z.discriminatedUnion('outcome', [
  z.object({ outcome: z.literal('check_again') }),
  z.object({ outcome: z.literal('published'), postUrl: httpsUrl }),
  z.object({ outcome: z.literal('not_published') }),
  z.object({ outcome: z.literal('publish_again') }),
]);
export type ResolveSocialPost = z.infer<typeof resolveSocialPostSchema>;

export const shareSocialPostSchema = z.object({ url: z.string().max(2_000), shared: z.boolean() });

// ── Read models ──────────────────────────────────────────────────────────────────────────────

export const automationTotalsSchema = z.object({
  published: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  needsVerification: z.number().int().nonnegative(),
  awaitingApproval: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
});
export type AutomationTotals = z.infer<typeof automationTotalsSchema>;

export const automationSummarySchema = z.object({
  id: idSchema,
  name: z.string(),
  status: automationStatusSchema,
  contentSource: z.string(),
  category: z.string(),
  platform: socialPlatformSchema,
  account: z.object({ id: idSchema, name: z.string(), pageId: z.string() }).nullable(),
  schedule: automationScheduleSchema.extend({
    /** e.g. "Weekdays at 09:00 and 17:00; Sat at 11:00 (Asia/Karachi)". */
    description: z.string(),
  }),
  approvalRequired: z.boolean(),
  triggerId: idSchema,
  nextRunAt: isoDateTimeSchema.nullable(),
  lastRunAt: isoDateTimeSchema.nullable(),
  lastState: socialPostStateSchema.nullable(),
  lastPostUrl: z.string().nullable(),
  totals: automationTotalsSchema,
  updatedAt: isoDateTimeSchema,
});
export type AutomationSummary = z.infer<typeof automationSummarySchema>;

export const automationDetailSchema = automationSummarySchema.extend({
  content: automationContentSchema,
  ai: z.object({
    connectionId: idSchema,
    connectionName: z.string().nullable(),
    model: z.string().nullable(),
  }),
  design: automationDesignSchema,
  groups: z.array(automationGroupSchema),
  /** The next few schedule slots (empty while the automation is not active). */
  upcoming: z.array(isoDateTimeSchema),
  createdAt: isoDateTimeSchema,
});
export type AutomationDetail = z.infer<typeof automationDetailSchema>;

export const automationListSchema = z.object({ items: z.array(automationSummarySchema) });
