// Browser automation contracts (Phase 9): tasks and their steps, versions, secrets, session
// profiles, artifacts and run steps.
import { z } from 'zod';
import { idSchema, isoDateTimeSchema, paginatedSchema, tagsSchema } from './common';
import { promptVariableSchema } from './prompts';

// ── Selectors and steps (P9-03, P9-04) ──────────────────────────────────────────────────────

/** CSS (`#id .class`), visible text, or an ARIA role with an optional accessible name. */
export const selectorSchema = z.object({
  by: z.enum(['css', 'text', 'role']),
  value: z.string().trim().min(1, 'Enter a selector').max(500),
  /** Accessible name for role selectors, e.g. role "button" named "Sign in". */
  name: z.string().max(200).nullable().default(null),
});
export type Selector = z.infer<typeof selectorSchema>;

const stepBase = {
  id: z.string().min(1).max(64),
  label: z.string().trim().max(120).default(''),
  /** Per-step timeout; null uses the task default. */
  timeoutMs: z.number().int().min(100).max(120_000).nullable().default(null),
  /** Extra tries when the step fails (e.g. an element that appears late). */
  retries: z.number().int().min(0).max(3).default(0),
};
/** Values may use {{ variable }}, {{ vars.extracted }} and {{ secrets.NAME }}. */
const templated = z.string().max(5_000);
const varName = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'Use letters, digits and _ (not starting with a digit)')
  .max(64);

export const extractFieldSchema = z.object({
  name: varName,
  /** Relative to each element; empty uses the element itself. */
  selector: z.string().max(500).default(''),
  what: z.enum(['text', 'attribute']),
  attribute: z.string().max(100).nullable().default(null),
});

export const browserStepSchema = z.discriminatedUnion('type', [
  z.object({ ...stepBase, type: z.literal('goto'), url: templated.min(1, 'Enter a URL') }),
  z.object({ ...stepBase, type: z.literal('click'), selector: selectorSchema }),
  z.object({ ...stepBase, type: z.literal('fill'), selector: selectorSchema, value: templated }),
  z.object({ ...stepBase, type: z.literal('select'), selector: selectorSchema, value: templated }),
  z.object({
    ...stepBase,
    type: z.literal('check'),
    selector: selectorSchema,
    checked: z.boolean().default(true),
  }),
  z.object({
    ...stepBase,
    type: z.literal('press'),
    selector: selectorSchema.nullable().default(null),
    key: z.string().min(1).max(40),
  }),
  z.object({ ...stepBase, type: z.literal('hover'), selector: selectorSchema }),
  z.object({
    ...stepBase,
    type: z.literal('wait_for'),
    mode: z.enum(['selector', 'url', 'time', 'network_idle']),
    selector: selectorSchema.nullable().default(null),
    url: z.string().max(2_000).nullable().default(null),
    ms: z.number().int().min(0).max(60_000).nullable().default(null),
  }),
  z.object({
    ...stepBase,
    type: z.literal('scroll'),
    to: z.enum(['top', 'bottom', 'element']),
    selector: selectorSchema.nullable().default(null),
  }),
  z.object({
    ...stepBase,
    type: z.literal('extract'),
    selector: selectorSchema,
    what: z.enum(['text', 'attribute', 'html', 'table', 'list']),
    attribute: z.string().max(100).nullable().default(null),
    saveAs: varName,
  }),
  z.object({
    ...stepBase,
    type: z.literal('screenshot'),
    target: z.enum(['page', 'element']),
    selector: selectorSchema.nullable().default(null),
    fullPage: z.boolean().default(false),
  }),
  z.object({
    ...stepBase,
    type: z.literal('assert'),
    condition: z.enum(['visible', 'hidden', 'text_contains', 'url_contains']),
    selector: selectorSchema.nullable().default(null),
    value: templated.default(''),
  }),
  z.object({ ...stepBase, type: z.literal('set_variable'), name: varName, value: templated }),
  z.object({
    ...stepBase,
    type: z.literal('for_each_element'),
    selector: selectorSchema,
    /** Hard upper bound on elements visited. */
    max: z.number().int().min(1).max(500).default(50),
    fields: z.array(extractFieldSchema).min(1).max(20),
    saveAs: varName,
  }),
  z.object({
    ...stepBase,
    type: z.literal('ai_extract'),
    /** A prompt with JSON output; its schema validates the result. */
    promptId: idSchema,
    /** The prompt variable that receives the page content. */
    inputVariable: varName,
    source: z.enum(['page_text', 'selector']),
    selector: selectorSchema.nullable().default(null),
    saveAs: varName,
  }),
]);
export type BrowserStep = z.infer<typeof browserStepSchema>;
export type BrowserStepInput = z.input<typeof browserStepSchema>;
export const BROWSER_STEP_TYPES = browserStepSchema.options.map((o) => o.shape.type.value);
export type BrowserStepType = BrowserStep['type'];

// ── Tasks and versions (P9-02) ──────────────────────────────────────────────────────────────

export const browserTaskContentSchema = z.object({
  startUrl: z
    .string()
    .trim()
    .max(2_000)
    .refine((v) => /^https?:\/\//i.test(v), 'Enter an http(s) URL'),
  steps: z.array(browserStepSchema).max(100, 'At most 100 steps'),
  variables: z
    .array(promptVariableSchema.extend({ options: z.array(z.string().min(1).max(200)).max(100) }))
    .max(50),
  viewport: z.object({
    width: z.number().int().min(320).max(3_840),
    height: z.number().int().min(240).max(2_160),
  }),
  /** Whole task; the browser context is killed after this. */
  timeoutSeconds: z.number().int().min(10).max(1_800),
  /** Default per-step timeout. */
  stepTimeoutMs: z.number().int().min(100).max(120_000),
  /** Hosts the task may load (navigation and requests); subdomains included. Empty = start URL host only. */
  allowedDomains: z.array(z.string().trim().toLowerCase().max(253)).max(50),
  sessionProfileId: idSchema.nullable(),
  /** Also save each page's HTML at screenshot steps and on failure. */
  captureHtml: z.boolean(),
});
export type BrowserTaskContent = z.infer<typeof browserTaskContentSchema>;

export const saveBrowserTaskSchema = browserTaskContentSchema.extend({
  name: z.string().trim().min(1, 'Name is required').max(100),
  description: z.string().trim().max(500).default(''),
  tags: tagsSchema.default([]),
  /** Version the editor started from; a newer saved version means someone else saved first (409). */
  baseVersion: z.number().int().min(0),
  note: z.string().trim().max(200).default(''),
});
export type SaveBrowserTask = z.input<typeof saveBrowserTaskSchema>;

export const browserTaskVersionSummarySchema = z.object({
  version: z.number().int().min(1),
  author: z.string(),
  note: z.string(),
  createdAt: isoDateTimeSchema,
});

export const browserTaskSummarySchema = z.object({
  id: idSchema,
  name: z.string(),
  description: z.string(),
  tags: tagsSchema,
  startUrl: z.string(),
  stepCount: z.number().int().nonnegative(),
  latestVersion: z.number().int().min(1),
  lastRunStatus: z.string().nullable(),
  archived: z.boolean(),
  updatedAt: isoDateTimeSchema,
});
export type BrowserTaskSummary = z.infer<typeof browserTaskSummarySchema>;

export const browserTaskDetailSchema = browserTaskSummarySchema.extend({
  ...browserTaskContentSchema.shape,
  sessionProfileName: z.string().nullable(),
  versions: z.array(browserTaskVersionSummarySchema),
  createdAt: isoDateTimeSchema,
});
export type BrowserTaskDetail = z.infer<typeof browserTaskDetailSchema>;
export const browserTaskListSchema = paginatedSchema(browserTaskSummarySchema);

/** P9-10: run the saved task now (optionally only up to step N), with input values. */
export const browserTestRunSchema = z.object({
  input: z.record(z.string(), z.unknown()).default({}),
  /** 1-based; null runs every step. */
  upToStep: z.number().int().min(1).max(100).nullable().default(null),
});

// ── Secrets (P9-08) ─────────────────────────────────────────────────────────────────────────

const secretName = z
  .string()
  .regex(/^[A-Z][A-Z0-9_]{1,63}$/, 'Use UPPER_CASE letters, digits and _ (e.g. SHOP_PASSWORD)');

export const secretSummarySchema = z.object({
  id: idSchema,
  name: z.string(),
  description: z.string(),
  /** Never the value: only that one is stored and how long it is. */
  preview: z.string(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type SecretSummary = z.infer<typeof secretSummarySchema>;
export const secretListSchema = z.object({ items: z.array(secretSummarySchema) });
export const createSecretSchema = z.object({
  name: secretName,
  value: z.string().min(1, 'Enter the value').max(10_000),
  description: z.string().trim().max(200).default(''),
});
export const updateSecretSchema = z.object({
  value: z.string().min(1).max(10_000).optional(),
  description: z.string().trim().max(200).optional(),
});

// ── Session profiles (P9-07) ────────────────────────────────────────────────────────────────

/** Playwright storage state: cookies plus localStorage per origin. */
export const storageStateSchema = z.object({
  cookies: z
    .array(
      z
        .object({
          name: z.string(),
          value: z.string(),
          domain: z.string(),
          path: z.string(),
          expires: z.number(),
          httpOnly: z.boolean(),
          secure: z.boolean(),
          sameSite: z.enum(['Strict', 'Lax', 'None']),
        })
        .passthrough(),
    )
    .max(1_000),
  origins: z
    .array(
      z.object({
        origin: z.string(),
        localStorage: z.array(z.object({ name: z.string(), value: z.string() })),
      }),
    )
    .max(200),
});
export type StorageState = z.infer<typeof storageStateSchema>;

export const sessionProfileSchema = z.object({
  id: idSchema,
  name: z.string(),
  description: z.string(),
  /** Cookie domains in the stored state (the values are never returned). */
  domains: z.array(z.string()),
  cookieCount: z.number().int().nonnegative(),
  source: z.enum(['import', 'capture']),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type SessionProfile = z.infer<typeof sessionProfileSchema>;
export const sessionProfileListSchema = z.object({ items: z.array(sessionProfileSchema) });
export const importSessionProfileSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(80),
  description: z.string().trim().max(200).default(''),
  storageState: storageStateSchema,
});

// ── Artifacts and run steps (P9-06, P9-10) ──────────────────────────────────────────────────

export const artifactSchema = z.object({
  id: idSchema,
  kind: z.enum(['screenshot', 'html', 'data']),
  name: z.string(),
  contentType: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  /** 1-based step that produced it; null for run-level artifacts. */
  stepIndex: z.number().int().min(1).nullable(),
  createdAt: isoDateTimeSchema,
});
export type Artifact = z.infer<typeof artifactSchema>;

export const runStepSchema = z.object({
  index: z.number().int().min(1),
  attempt: z.number().int().min(1),
  type: z.string(),
  label: z.string(),
  status: z.enum(['succeeded', 'failed', 'skipped']),
  startedAt: isoDateTimeSchema,
  durationMs: z.number().int().nonnegative(),
  /** Short, secret-masked summary of what the step did or found. */
  detail: z.string().nullable(),
  error: z.string().nullable(),
  selector: z.string().nullable(),
  screenshotId: idSchema.nullable(),
});
export type RunStep = z.infer<typeof runStepSchema>;

/** Admin setting (P9-09): private hosts browser tasks may open, e.g. an intranet or a test site. */
export const browserNetworkSettingsSchema = z.object({
  allowedPrivateHosts: z.array(z.string().trim().toLowerCase().min(1).max(253)).max(50),
});
export type BrowserNetworkSettings = z.infer<typeof browserNetworkSettingsSchema>;
/** Settings key of the network allowlist (browser tasks and workflow HTTP/webhook nodes). */
export const BROWSER_NETWORK_SETTING = 'browserNetwork';
