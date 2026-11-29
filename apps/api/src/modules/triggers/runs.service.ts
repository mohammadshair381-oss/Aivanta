// Run records (read-only until the execution engine in Phase 8 updates them).
import { isObjectId, type Repositories } from '@triggerx/db';
import type { RunDetail, RunListQuery, RunSummary, TriggerType } from '@triggerx/shared';
import { NotFoundError } from '../../errors';
import type { AuthContext } from '../../http/auth-context';
import { toRunDetail, toRunSummary } from './mapping';

export function createRunsService({ repos }: { repos: Repositories }) {
  const ctx = (auth: AuthContext) => ({ workspaceId: auth.workspaceId });

  async function triggerLookup(auth: AuthContext) {
    const all = await repos.triggers.all(ctx(auth));
    return {
      triggers: new Map(all.map((t) => [t._id.toString(), { name: t.name, type: t.type as TriggerType }])),
    };
  }

  return {
    async list(auth: AuthContext, query: RunListQuery): Promise<{ items: RunSummary[]; total: number }> {
      if (query.triggerId && !isObjectId(query.triggerId)) return { items: [], total: 0 };
      const result = await repos.runs.list(ctx(auth), {
        status: query.status,
        triggerId: query.triggerId,
        page: query.page,
        pageSize: query.pageSize,
      });
      const lookups = await triggerLookup(auth);
      return { items: result.items.map((run) => toRunSummary(run, lookups)), total: result.total };
    },

    async get(auth: AuthContext, id: string): Promise<RunDetail> {
      const run = isObjectId(id) ? await repos.runs.get(ctx(auth), id) : null;
      if (!run) throw new NotFoundError('Run not found');
      return toRunDetail(run, await triggerLookup(auth));
    },
  };
}

export type RunsService = ReturnType<typeof createRunsService>;
