// Browser automation (Phase 9): tasks with immutable versions, the secrets vault, session
// profiles, artifacts and per-step run records.
import { Schema, type Types } from 'mongoose';
import { ImmutableDocumentError } from './prompts';
import { workspaceScoped } from './workspace-scope';

/** Everything that defines what a task does (validated by the API contract). */
export interface BrowserTaskContentDoc {
  startUrl: string;
  steps: Array<Record<string, unknown>>;
  variables: Array<Record<string, unknown>>;
  viewport: { width: number; height: number };
  timeoutSeconds: number;
  stepTimeoutMs: number;
  allowedDomains: string[];
  sessionProfileId: Types.ObjectId | null;
  captureHtml: boolean;
}

export interface BrowserTaskSnapshotDoc extends BrowserTaskContentDoc {
  name: string;
  description: string;
  tags: string[];
}

export interface BrowserTaskDoc extends BrowserTaskSnapshotDoc {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  nameKey: string;
  latestVersion: number;
  lastRunStatus: string | null;
  archivedAt: Date | null;
  createdBy: Types.ObjectId | null;
  updatedBy: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

const contentFields = {
  startUrl: { type: String, required: true, maxlength: 2_000 },
  steps: { type: Schema.Types.Mixed, default: () => [] },
  variables: { type: Schema.Types.Mixed, default: () => [] },
  viewport: {
    type: new Schema(
      {
        width: { type: Number, required: true, min: 320, max: 3_840 },
        height: { type: Number, required: true, min: 240, max: 2_160 },
      },
      { _id: false },
    ),
    required: true,
  },
  timeoutSeconds: { type: Number, required: true, min: 10, max: 1_800 },
  stepTimeoutMs: { type: Number, required: true, min: 100, max: 120_000 },
  allowedDomains: { type: [{ type: String, maxlength: 253 }], default: [] },
  sessionProfileId: { type: Schema.Types.ObjectId, ref: 'BrowserSession', default: null },
  captureHtml: { type: Boolean, required: true, default: false },
};

export const browserTaskSchema = new Schema<BrowserTaskDoc>(
  {
    name: { type: String, required: true, trim: true, maxlength: 100 },
    nameKey: { type: String, required: true, maxlength: 100 },
    description: { type: String, default: '', maxlength: 500 },
    tags: { type: [{ type: String, maxlength: 40 }], default: [] },
    ...contentFields,
    latestVersion: { type: Number, required: true, min: 1 },
    lastRunStatus: { type: String, default: null },
    archivedAt: { type: Date, default: null },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { collection: 'browserTasks', timestamps: true, minimize: false },
);
browserTaskSchema.plugin(workspaceScoped);
browserTaskSchema.index({ workspaceId: 1, nameKey: 1 }, { unique: true });
browserTaskSchema.index({ workspaceId: 1, archivedAt: 1, updatedAt: -1 });

export interface BrowserTaskVersionDoc {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  taskId: Types.ObjectId;
  version: number;
  snapshot: BrowserTaskSnapshotDoc;
  note: string;
  authorId: Types.ObjectId | null;
  authorName: string;
  createdAt: Date;
}

export const browserTaskVersionSchema = new Schema<BrowserTaskVersionDoc>(
  {
    taskId: { type: Schema.Types.ObjectId, ref: 'BrowserTask', required: true, immutable: true },
    version: { type: Number, required: true, min: 1, immutable: true },
    snapshot: { type: Schema.Types.Mixed, required: true, immutable: true },
    note: { type: String, default: '', maxlength: 200, immutable: true },
    authorId: { type: Schema.Types.ObjectId, ref: 'User', default: null, immutable: true },
    authorName: { type: String, required: true, maxlength: 100, immutable: true },
  },
  { collection: 'browserTaskVersions', timestamps: { createdAt: true, updatedAt: false }, minimize: false },
);
browserTaskVersionSchema.plugin(workspaceScoped);
browserTaskVersionSchema.index({ workspaceId: 1, taskId: 1, version: -1 }, { unique: true });
for (const operation of [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'replaceOne',
  'findOneAndReplace',
] as const) {
  browserTaskVersionSchema.pre(operation, function rejectUpdate() {
    throw new ImmutableDocumentError('BrowserTaskVersion');
  });
}
browserTaskVersionSchema.pre('save', function rejectResave() {
  if (!this.isNew) throw new ImmutableDocumentError('BrowserTaskVersion');
});

/** A named secret (P9-08): only the AES-256-GCM payload is stored. */
export interface SecretDoc {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  name: string;
  description: string;
  encryptedValue: string;
  /** e.g. "12 characters": never any part of the value. */
  preview: string;
  createdBy: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

export const secretSchema = new Schema<SecretDoc>(
  {
    name: { type: String, required: true, match: /^[A-Z][A-Z0-9_]{1,63}$/ },
    description: { type: String, default: '', maxlength: 200 },
    encryptedValue: { type: String, required: true, maxlength: 20_000, select: false },
    preview: { type: String, required: true, maxlength: 40 },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { collection: 'secrets', timestamps: true },
);
secretSchema.plugin(workspaceScoped);
secretSchema.index({ workspaceId: 1, name: 1 }, { unique: true });

/** Saved browser state (cookies, localStorage), encrypted (P9-07). */
export interface BrowserSessionDoc {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  name: string;
  nameKey: string;
  description: string;
  encryptedState: string;
  domains: string[];
  cookieCount: number;
  source: 'import' | 'capture';
  createdBy: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

export const browserSessionSchema = new Schema<BrowserSessionDoc>(
  {
    name: { type: String, required: true, trim: true, maxlength: 80 },
    nameKey: { type: String, required: true, maxlength: 80 },
    description: { type: String, default: '', maxlength: 200 },
    encryptedState: { type: String, required: true, select: false },
    domains: { type: [{ type: String, maxlength: 253 }], default: [] },
    cookieCount: { type: Number, required: true, min: 0 },
    source: { type: String, enum: ['import', 'capture'], required: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { collection: 'browserSessions', timestamps: true },
);
browserSessionSchema.plugin(workspaceScoped);
browserSessionSchema.index({ workspaceId: 1, nameKey: 1 }, { unique: true });

/** A stored file of a run (P9-06); the bytes live in the artifact store under `storageKey`. */
export interface ArtifactDoc {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  runId: Types.ObjectId;
  attempt: number;
  kind: 'screenshot' | 'html' | 'data';
  name: string;
  contentType: string;
  sizeBytes: number;
  storageKey: string;
  stepIndex: number | null;
  /** Retention deletes the file and this document after this time. */
  expiresAt: Date;
  createdAt: Date;
}

export const artifactSchema = new Schema<ArtifactDoc>(
  {
    runId: { type: Schema.Types.ObjectId, ref: 'Run', required: true },
    attempt: { type: Number, required: true, min: 1 },
    kind: { type: String, enum: ['screenshot', 'html', 'data'], required: true },
    name: { type: String, required: true, maxlength: 200 },
    contentType: { type: String, required: true, maxlength: 100 },
    sizeBytes: { type: Number, required: true, min: 0 },
    storageKey: { type: String, required: true, maxlength: 300 },
    stepIndex: { type: Number, default: null, min: 1 },
    expiresAt: { type: Date, required: true },
  },
  { collection: 'artifacts', timestamps: { createdAt: true, updatedAt: false } },
);
artifactSchema.plugin(workspaceScoped);
artifactSchema.index({ workspaceId: 1, runId: 1, createdAt: 1 });
// Retention scans expired artifacts across workspaces (files must be deleted before documents).
artifactSchema.index({ expiresAt: 1 });

/**
 * One executed step of a run: a browser step (P9-04, P9-10; numbered by `index` per attempt) or a
 * workflow node (P10-05; keyed by `key`, e.g. "classify" or "each#2/enrich", rewritten in place as
 * the node runs, waits, finishes or is skipped).
 */
export interface RunStepDoc {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  runId: Types.ObjectId;
  kind: 'browser' | 'workflow';
  attempt: number;
  index: number | null;
  key: string | null;
  nodeId: string | null;
  type: string;
  label: string;
  status: 'running' | 'waiting' | 'succeeded' | 'failed' | 'skipped';
  /** Workflow nodes: the exit taken (`next`, `true`, `case:x`, `error`, …). */
  exit: string | null;
  startedAt: Date | null;
  finishedAt: Date | null;
  durationMs: number;
  /** Workflow delays: when the parked run continues. */
  resumeAt: Date | null;
  detail: string | null;
  error: string | null;
  selector: string | null;
  screenshotId: Types.ObjectId | null;
  /** Workflow nodes: resolved settings and result (secret values masked). */
  input: unknown;
  output: unknown;
  usage: { inputTokens: number; outputTokens: number; costMicroUsd: number } | null;
  expiresAt: Date;
}

export const runStepSchema = new Schema<RunStepDoc>(
  {
    runId: { type: Schema.Types.ObjectId, ref: 'Run', required: true },
    kind: { type: String, enum: ['browser', 'workflow'], required: true, default: 'browser' },
    attempt: { type: Number, required: true, min: 0 },
    index: { type: Number, default: null, min: 1 },
    key: { type: String, default: null, maxlength: 400 },
    nodeId: { type: String, default: null, maxlength: 40 },
    type: { type: String, required: true, maxlength: 40 },
    label: { type: String, default: '', maxlength: 120 },
    status: { type: String, enum: ['running', 'waiting', 'succeeded', 'failed', 'skipped'], required: true },
    exit: { type: String, default: null, maxlength: 120 },
    startedAt: { type: Date, default: null },
    finishedAt: { type: Date, default: null },
    durationMs: { type: Number, default: 0, min: 0 },
    resumeAt: { type: Date, default: null },
    detail: { type: String, default: null, maxlength: 2_000 },
    error: { type: String, default: null, maxlength: 2_000 },
    selector: { type: String, default: null, maxlength: 600 },
    screenshotId: { type: Schema.Types.ObjectId, ref: 'Artifact', default: null },
    input: { type: Schema.Types.Mixed, default: null },
    output: { type: Schema.Types.Mixed, default: null },
    usage: {
      type: new Schema(
        {
          inputTokens: { type: Number, min: 0, required: true },
          outputTokens: { type: Number, min: 0, required: true },
          costMicroUsd: { type: Number, min: 0, required: true },
        },
        { _id: false },
      ),
      default: null,
    },
    expiresAt: { type: Date, required: true },
  },
  { collection: 'runSteps', versionKey: false, minimize: false },
);
runStepSchema.plugin(workspaceScoped);
runStepSchema.index(
  { workspaceId: 1, runId: 1, attempt: 1, index: 1 },
  { unique: true, name: 'browser_steps', partialFilterExpression: { kind: 'browser' } },
);
runStepSchema.index(
  { workspaceId: 1, runId: 1, key: 1 },
  { unique: true, name: 'workflow_steps', partialFilterExpression: { kind: 'workflow' } },
);
runStepSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
