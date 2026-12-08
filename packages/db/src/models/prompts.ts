// Prompts (Phase 5): the `prompts` document holds the current definition for fast listing; every
// save also writes an immutable `promptVersions` snapshot. Playground runs keep the last 20 tries.
import { Schema, type Types } from 'mongoose';
import { workspaceScoped } from './workspace-scope';

export const OUTPUT_FORMATS = ['text', 'markdown', 'json'] as const;
export const VARIABLE_TYPES = ['string', 'number', 'boolean', 'json', 'enum'] as const;

export interface PromptVariableDoc {
  name: string;
  type: (typeof VARIABLE_TYPES)[number];
  required: boolean;
  defaultValue: string | null;
  description: string;
  options: string[];
}

export interface PromptSettingsDoc {
  connectionId: Types.ObjectId | null;
  model: string | null;
  temperature: number | null;
  maxTokens: number | null;
  topP: number | null;
  outputFormat: (typeof OUTPUT_FORMATS)[number];
  jsonSchema: Record<string, unknown> | null;
}

export interface PromptSnapshotDoc {
  name: string;
  description: string;
  tags: string[];
  systemPrompt: string;
  template: string;
  variables: PromptVariableDoc[];
  settings: PromptSettingsDoc;
}

const variableSchema = new Schema<PromptVariableDoc>(
  {
    name: { type: String, required: true, match: /^[A-Za-z_][A-Za-z0-9_]*$/, maxlength: 64 },
    type: { type: String, enum: VARIABLE_TYPES, required: true },
    required: { type: Boolean, required: true },
    defaultValue: { type: String, default: null, maxlength: 10_000 },
    description: { type: String, default: '', maxlength: 500 },
    options: { type: [{ type: String, maxlength: 200 }], default: [] },
  },
  { _id: false },
);

const settingsSchema = new Schema<PromptSettingsDoc>(
  {
    connectionId: { type: Schema.Types.ObjectId, ref: 'ProviderConnection', default: null },
    model: { type: String, default: null, maxlength: 200 },
    temperature: { type: Number, default: null, min: 0, max: 2 },
    maxTokens: { type: Number, default: null, min: 1, max: 1_000_000 },
    topP: { type: Number, default: null, min: 0, max: 1 },
    outputFormat: { type: String, enum: OUTPUT_FORMATS, required: true, default: 'text' },
    jsonSchema: { type: Schema.Types.Mixed, default: null },
  },
  { _id: false, minimize: false },
);

/** Fields shared by the live prompt and each version snapshot. */
const snapshotFields = {
  name: { type: String, required: true, trim: true, minlength: 1, maxlength: 100 },
  description: { type: String, default: '', maxlength: 500 },
  tags: { type: [{ type: String, maxlength: 40 }], default: [] },
  systemPrompt: { type: String, default: '', maxlength: 50_000 },
  template: { type: String, default: '', maxlength: 50_000 },
  variables: { type: [variableSchema], default: [] },
  settings: { type: settingsSchema, required: true },
};

export interface PromptDoc extends PromptSnapshotDoc {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  /** Lower-cased name: names are unique per workspace, ignoring case. */
  nameKey: string;
  latestVersion: number;
  archivedAt: Date | null;
  /**
   * The task that owns this prompt (an `answer` task, ADR-044): it is written only by that task,
   * and hidden from prompt lists. Missing on prompts written before (read as null).
   */
  managedBy?: Types.ObjectId | null;
  createdBy: Types.ObjectId | null;
  updatedBy: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

export const promptSchema = new Schema<PromptDoc>(
  {
    ...snapshotFields,
    nameKey: { type: String, required: true, maxlength: 100 },
    latestVersion: { type: Number, required: true, min: 1 },
    archivedAt: { type: Date, default: null },
    managedBy: { type: Schema.Types.ObjectId, ref: 'Automation', default: null },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { collection: 'prompts', timestamps: true, minimize: false },
);
promptSchema.plugin(workspaceScoped);
promptSchema.index({ workspaceId: 1, nameKey: 1 }, { unique: true });
promptSchema.index({ workspaceId: 1, archivedAt: 1, updatedAt: -1 });
promptSchema.index({ workspaceId: 1, archivedAt: 1, nameKey: 1 });
promptSchema.index({ workspaceId: 1, tags: 1, updatedAt: -1 });

export interface PromptVersionDoc {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  promptId: Types.ObjectId;
  version: number;
  snapshot: PromptSnapshotDoc;
  note: string;
  authorId: Types.ObjectId | null;
  /** Kept so history stays readable if the user is renamed or removed. */
  authorName: string;
  restoredFrom: number | null;
  createdAt: Date;
}

export class ImmutableDocumentError extends Error {
  constructor(model: string) {
    super(`${model} documents are immutable`);
    this.name = 'ImmutableDocumentError';
  }
}

export const promptVersionSchema = new Schema<PromptVersionDoc>(
  {
    promptId: { type: Schema.Types.ObjectId, ref: 'Prompt', required: true, immutable: true },
    version: { type: Number, required: true, min: 1, immutable: true },
    snapshot: {
      type: new Schema<PromptSnapshotDoc>(snapshotFields, { _id: false, minimize: false }),
      required: true,
      immutable: true,
    },
    note: { type: String, default: '', maxlength: 500, immutable: true },
    authorId: { type: Schema.Types.ObjectId, ref: 'User', default: null, immutable: true },
    authorName: { type: String, required: true, maxlength: 100, immutable: true },
    restoredFrom: { type: Number, default: null, immutable: true },
  },
  { collection: 'promptVersions', timestamps: { createdAt: true, updatedAt: false }, minimize: false },
);
promptVersionSchema.plugin(workspaceScoped);
promptVersionSchema.index({ workspaceId: 1, promptId: 1, version: -1 }, { unique: true });
// Versions are written once and never changed (P5-05).
for (const operation of [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'replaceOne',
  'findOneAndReplace',
] as const) {
  promptVersionSchema.pre(operation, function rejectUpdate() {
    throw new ImmutableDocumentError('PromptVersion');
  });
}
promptVersionSchema.pre('save', function rejectResave() {
  if (!this.isNew) throw new ImmutableDocumentError('PromptVersion');
});

export interface PlaygroundRunDoc {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  promptId: Types.ObjectId;
  baseVersion: number | null;
  userId: Types.ObjectId | null;
  authorName: string;
  connection: { id: Types.ObjectId; name: string; type: string } | null;
  model: string;
  values: Record<string, unknown>;
  renderedSystem: string;
  renderedUser: string;
  output: string;
  finishReason: string | null;
  usage: { inputTokens: number | null; outputTokens: number | null };
  costMicroUsd: number | null;
  latencyMs: number | null;
  jsonValidation: { valid: boolean; errors: Array<{ path: string; message: string }> } | null;
  error: { category: string; message: string; retryable: boolean } | null;
  createdAt: Date;
}

export const playgroundRunSchema = new Schema<PlaygroundRunDoc>(
  {
    promptId: { type: Schema.Types.ObjectId, ref: 'Prompt', required: true },
    baseVersion: { type: Number, default: null },
    userId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    authorName: { type: String, required: true, maxlength: 100 },
    connection: {
      type: new Schema(
        { id: { type: Schema.Types.ObjectId, required: true }, name: String, type: String },
        { _id: false },
      ),
      default: null,
    },
    model: { type: String, required: true, maxlength: 200 },
    values: { type: Schema.Types.Mixed, default: {} },
    renderedSystem: { type: String, default: '' },
    renderedUser: { type: String, default: '' },
    output: { type: String, default: '' },
    finishReason: { type: String, default: null },
    usage: {
      inputTokens: { type: Number, default: null },
      outputTokens: { type: Number, default: null },
    },
    costMicroUsd: { type: Number, default: null },
    latencyMs: { type: Number, default: null },
    jsonValidation: { type: Schema.Types.Mixed, default: null },
    error: { type: Schema.Types.Mixed, default: null },
  },
  { collection: 'playgroundRuns', timestamps: { createdAt: true, updatedAt: false }, minimize: false },
);
playgroundRunSchema.plugin(workspaceScoped);
playgroundRunSchema.index({ workspaceId: 1, promptId: 1, createdAt: -1 });
