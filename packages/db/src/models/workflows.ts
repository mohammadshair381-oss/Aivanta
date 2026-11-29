// Workflows (Phase 10, P10-01): a graph of nodes and edges with immutable versions. Runs of a
// workflow are ordinary `runs`; each node execution is a `runSteps` document (kind "workflow").
import { Schema, type Types } from 'mongoose';
import { ImmutableDocumentError } from './prompts';
import { workspaceScoped } from './workspace-scope';

/** Everything that defines what a workflow does (validated by the API contract and graph rules). */
export interface WorkflowContentDoc {
  nodes: Array<Record<string, unknown>>;
  edges: Array<Record<string, unknown>>;
  variables: Array<Record<string, unknown>>;
  timeoutSeconds: number;
}

export interface WorkflowSnapshotDoc extends WorkflowContentDoc {
  name: string;
  description: string;
  tags: string[];
}

export interface WorkflowDoc extends WorkflowSnapshotDoc {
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

export const workflowSchema = new Schema<WorkflowDoc>(
  {
    name: { type: String, required: true, trim: true, maxlength: 100 },
    nameKey: { type: String, required: true, maxlength: 100 },
    description: { type: String, default: '', maxlength: 500 },
    tags: { type: [{ type: String, maxlength: 40 }], default: [] },
    nodes: { type: Schema.Types.Mixed, default: () => [] },
    edges: { type: Schema.Types.Mixed, default: () => [] },
    variables: { type: Schema.Types.Mixed, default: () => [] },
    timeoutSeconds: { type: Number, required: true, min: 10, max: 86_400 },
    latestVersion: { type: Number, required: true, min: 1 },
    lastRunStatus: { type: String, default: null },
    archivedAt: { type: Date, default: null },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { collection: 'workflows', timestamps: true, minimize: false },
);
workflowSchema.plugin(workspaceScoped);
workflowSchema.index({ workspaceId: 1, nameKey: 1 }, { unique: true });
workflowSchema.index({ workspaceId: 1, archivedAt: 1, updatedAt: -1 });

export interface WorkflowVersionDoc {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  workflowId: Types.ObjectId;
  version: number;
  snapshot: WorkflowSnapshotDoc;
  note: string;
  authorId: Types.ObjectId | null;
  authorName: string;
  createdAt: Date;
}

export const workflowVersionSchema = new Schema<WorkflowVersionDoc>(
  {
    workflowId: { type: Schema.Types.ObjectId, ref: 'Workflow', required: true, immutable: true },
    version: { type: Number, required: true, min: 1, immutable: true },
    snapshot: { type: Schema.Types.Mixed, required: true, immutable: true },
    note: { type: String, default: '', maxlength: 200, immutable: true },
    authorId: { type: Schema.Types.ObjectId, ref: 'User', default: null, immutable: true },
    authorName: { type: String, required: true, maxlength: 100, immutable: true },
  },
  { collection: 'workflowVersions', timestamps: { createdAt: true, updatedAt: false }, minimize: false },
);
workflowVersionSchema.plugin(workspaceScoped);
workflowVersionSchema.index({ workspaceId: 1, workflowId: 1, version: -1 }, { unique: true });
for (const operation of [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'replaceOne',
  'findOneAndReplace',
] as const) {
  workflowVersionSchema.pre(operation, function rejectUpdate() {
    throw new ImmutableDocumentError('WorkflowVersion');
  });
}
workflowVersionSchema.pre('save', function rejectResave() {
  if (!this.isNew) throw new ImmutableDocumentError('WorkflowVersion');
});
