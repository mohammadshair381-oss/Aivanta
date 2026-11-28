// Workspace isolation (CLAUDE.md §2.5, P3-15). Every workspace-owned model uses this plugin:
//  - `workspaceId` is required and indexed, and leads every compound/unique index we declare;
//  - every query must filter on `workspaceId`, otherwise it throws WorkspaceScopeError;
//  - a deliberate cross-workspace query must opt in with `.setOptions({ crossWorkspace: true })`.
import { type Schema, Types } from 'mongoose';

export class WorkspaceScopeError extends Error {
  constructor(operation: string, model: string) {
    super(
      `${model}.${operation} must filter on workspaceId (pass { crossWorkspace: true } in query options for a deliberate cross-workspace query)`,
    );
    this.name = 'WorkspaceScopeError';
  }
}

const QUERY_OPERATIONS = [
  'countDocuments',
  'deleteMany',
  'deleteOne',
  'distinct',
  'find',
  'findOne',
  'findOneAndDelete',
  'findOneAndReplace',
  'findOneAndUpdate',
  'replaceOne',
  'updateMany',
  'updateOne',
] as const;

function hasWorkspaceFilter(filter: Record<string, unknown> | undefined): boolean {
  if (!filter) return false;
  if (filter.workspaceId !== undefined && filter.workspaceId !== null) return true;
  // { $and: [{ workspaceId }, ...] } also counts.
  const and = filter.$and;
  return Array.isArray(and) && and.some((part) => hasWorkspaceFilter(part as Record<string, unknown>));
}

export function workspaceScoped(schema: Schema): void {
  schema.add({ workspaceId: { type: Types.ObjectId, ref: 'Workspace', required: true, index: true } });

  for (const operation of QUERY_OPERATIONS) {
    schema.pre(operation, function enforceWorkspaceScope() {
      if (this.getOptions().crossWorkspace === true) return;
      if (!hasWorkspaceFilter(this.getFilter() as Record<string, unknown>)) {
        throw new WorkspaceScopeError(operation, this.model.modelName);
      }
    });
  }

  schema.pre('aggregate', function enforceWorkspaceScopeInAggregate() {
    if ((this.options as { crossWorkspace?: boolean }).crossWorkspace === true) return;
    const first = this.pipeline()[0] as { $match?: Record<string, unknown> } | undefined;
    if (!hasWorkspaceFilter(first?.$match)) {
      throw new WorkspaceScopeError('aggregate', this.model().modelName);
    }
  });
}
