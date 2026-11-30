// Run statistics (Phase 11): the dashboard, the monitoring page (P11-01) and the alert evaluator
// (P11-03). Every pipeline starts with a workspace-scoped `$match` on an indexed time field.
import type { PipelineStage, Types } from 'mongoose';
import type { Database } from '../connection';
import type { RunStatusName } from '../models';
import { RUN_STATUSES } from '../models';
import { type WorkspaceContext, toObjectId } from './ids';

const FAILED: RunStatusName[] = ['failed', 'timed_out'];
const FINISHED: RunStatusName[] = ['succeeded', 'failed', 'timed_out', 'cancelled'];

export interface CostRow {
  key: string;
  label: string;
  runs: number;
  inputTokens: number;
  outputTokens: number;
  costMicroUsd: number;
}

export interface RunOverview {
  totals: {
    runs: number;
    succeeded: number;
    failed: number;
    finished: number;
    p50DurationMs: number | null;
    p95DurationMs: number | null;
    inputTokens: number;
    outputTokens: number;
    costMicroUsd: number;
  };
  series: Array<{ at: Date; counts: Record<RunStatusName, number> }>;
  costByProvider: Array<CostRow & { type: string | null }>;
  costByModel: CostRow[];
  costByTrigger: CostRow[];
  topFailingTriggers: Array<{ triggerId: Types.ObjectId; name: string; failed: number; total: number }>;
}

export interface Bucket {
  unit: 'minute' | 'hour' | 'day';
  binSize: number;
}

const sumOf = (field: string) => ({ $sum: { $ifNull: [field, 0] } });
const costGroup = (key: unknown, label: unknown, extra: Record<string, unknown> = {}) =>
  [
    {
      $group: {
        _id: key,
        label: { $last: label },
        runs: { $sum: 1 },
        inputTokens: sumOf('$inputTokens'),
        outputTokens: sumOf('$outputTokens'),
        costMicroUsd: sumOf('$costMicroUsd'),
        ...extra,
      },
    },
    { $sort: { costMicroUsd: -1, runs: -1 } },
    { $limit: 10 },
  ] as PipelineStage.FacetPipelineStage[];

interface CostFacetRow {
  _id: unknown;
  label: string | null;
  runs: number;
  inputTokens: number;
  outputTokens: number;
  costMicroUsd: number;
  type?: string | null;
}

const toCostRow = (row: CostFacetRow, fallback: string): CostRow => ({
  key: row._id === null || row._id === undefined ? 'none' : String(row._id),
  label: row.label ?? fallback,
  runs: row.runs,
  inputTokens: row.inputTokens,
  outputTokens: row.outputTokens,
  costMicroUsd: Math.round(row.costMicroUsd),
});

export function createInsightsRepository(db: Database) {
  const { Run, RunAttempt } = db.models;
  const ws = (ctx: WorkspaceContext) => toObjectId(ctx.workspaceId);

  return {
    /** Everything the monitoring page shows about runs created in [from, to). */
    async runOverview(ctx: WorkspaceContext, from: Date, to: Date, bucket: Bucket): Promise<RunOverview> {
      const [facets] = await Run.aggregate<{
        totals: Array<
          Omit<RunOverview['totals'], 'p50DurationMs' | 'p95DurationMs'> & { p: Array<number | null> }
        >;
        series: Array<{ _id: { at: Date; status: RunStatusName }; n: number }>;
        provider: CostFacetRow[];
        model: CostFacetRow[];
        trigger: CostFacetRow[];
        failing: Array<{ _id: Types.ObjectId; name: string | null; failed: number; total: number }>;
      }>([
        { $match: { workspaceId: ws(ctx), createdAt: { $gte: from, $lt: to } } },
        {
          $facet: {
            totals: [
              {
                $group: {
                  _id: null,
                  runs: { $sum: 1 },
                  succeeded: { $sum: { $cond: [{ $eq: ['$status', 'succeeded'] }, 1, 0] } },
                  failed: { $sum: { $cond: [{ $in: ['$status', FAILED] }, 1, 0] } },
                  finished: { $sum: { $cond: [{ $in: ['$status', FINISHED] }, 1, 0] } },
                  inputTokens: sumOf('$inputTokens'),
                  outputTokens: sumOf('$outputTokens'),
                  costMicroUsd: sumOf('$costMicroUsd'),
                  p: { $percentile: { input: '$durationMs', p: [0.5, 0.95], method: 'approximate' } },
                },
              },
            ],
            series: [
              {
                $group: {
                  _id: {
                    at: { $dateTrunc: { date: '$createdAt', unit: bucket.unit, binSize: bucket.binSize } },
                    status: '$status',
                  },
                  n: { $sum: 1 },
                },
              },
            ],
            provider: costGroup({ $ifNull: ['$provider.connectionId', null] }, '$provider.name', {
              type: { $last: '$provider.type' },
            }),
            model: costGroup({ $ifNull: ['$model', null] }, '$model'),
            trigger: costGroup({ $ifNull: ['$triggerId', null] }, '$triggerName'),
            failing: [
              { $match: { triggerId: { $ne: null } } },
              {
                $group: {
                  _id: '$triggerId',
                  name: { $last: '$triggerName' },
                  failed: { $sum: { $cond: [{ $in: ['$status', FAILED] }, 1, 0] } },
                  total: { $sum: 1 },
                },
              },
              { $match: { failed: { $gt: 0 } } },
              { $sort: { failed: -1, total: -1 } },
              { $limit: 5 },
            ],
          },
        },
      ]);
      const t = facets?.totals[0];
      const empty = () =>
        Object.fromEntries(RUN_STATUSES.map((s) => [s, 0])) as Record<RunStatusName, number>;
      const byAt = new Map<number, Record<RunStatusName, number>>();
      for (const row of facets?.series ?? []) {
        const key = row._id.at.getTime();
        const counts = byAt.get(key) ?? empty();
        counts[row._id.status] = row.n;
        byAt.set(key, counts);
      }
      return {
        totals: {
          runs: t?.runs ?? 0,
          succeeded: t?.succeeded ?? 0,
          failed: t?.failed ?? 0,
          finished: t?.finished ?? 0,
          p50DurationMs: t?.p[0] ?? null,
          p95DurationMs: t?.p[1] ?? null,
          inputTokens: t?.inputTokens ?? 0,
          outputTokens: t?.outputTokens ?? 0,
          costMicroUsd: Math.round(t?.costMicroUsd ?? 0),
        },
        series: [...byAt.entries()]
          .sort(([a], [b]) => a - b)
          .map(([at, counts]) => ({ at: new Date(at), counts })),
        costByProvider: (facets?.provider ?? []).map((r) => ({
          ...toCostRow(r, 'No provider'),
          type: r.type ?? null,
        })),
        costByModel: (facets?.model ?? []).map((r) => toCostRow(r, 'No model')),
        costByTrigger: (facets?.trigger ?? []).map((r) => toCostRow(r, 'Run without a trigger')),
        topFailingTriggers: (facets?.failing ?? []).map((r) => ({
          triggerId: r._id,
          name: r.name ?? 'Deleted trigger',
          failed: r.failed,
          total: r.total,
        })),
      };
    },

    /** Attempts that re-ran a run after its worker was lost (at-least-once re-executions). */
    reExecutions: (ctx: WorkspaceContext, from: Date, to: Date) =>
      RunAttempt.countDocuments({
        workspaceId: ws(ctx),
        recovered: true,
        startedAt: db.mongoose.trusted({ $gte: from, $lt: to }),
      }),

    /** Finished and failed runs created since `from` (failure-rate alerts). */
    async finishedSince(ctx: WorkspaceContext, from: Date) {
      const [row] = await Run.aggregate<{ finished: number; failed: number }>([
        { $match: { workspaceId: ws(ctx), createdAt: { $gte: from } } },
        {
          $group: {
            _id: null,
            finished: { $sum: { $cond: [{ $in: ['$status', FINISHED] }, 1, 0] } },
            failed: { $sum: { $cond: [{ $in: ['$status', FAILED] }, 1, 0] } },
          },
        },
      ]);
      return { finished: row?.finished ?? 0, failed: row?.failed ?? 0 };
    },

    /**
     * Triggers whose last `count` finished runs (created since `since`) all failed: the
     * consecutive-failures alert. Limited to one trigger when `triggerId` is set.
     */
    async failingStreaks(
      ctx: WorkspaceContext,
      count: number,
      since: Date,
      triggerId: string | null,
    ): Promise<Array<{ triggerId: Types.ObjectId; name: string }>> {
      const rows = await Run.aggregate<{ _id: Types.ObjectId; name: string | null; last: RunStatusName[] }>([
        {
          $match: {
            workspaceId: ws(ctx),
            createdAt: { $gte: since },
            status: { $in: FINISHED },
            triggerId: triggerId ? toObjectId(triggerId) : { $ne: null },
          },
        },
        { $sort: { createdAt: -1 } },
        {
          $group: {
            _id: '$triggerId',
            name: { $first: '$triggerName' },
            last: { $firstN: { input: '$status', n: count } },
          },
        },
      ]);
      return rows
        .filter((r) => r.last.length === count && r.last.every((s) => FAILED.includes(s)))
        .map((r) => ({ triggerId: r._id, name: r.name ?? 'Deleted trigger' }));
    },

    /** Runs that ended dead-lettered since `from`. */
    deadLetteredSince: (ctx: WorkspaceContext, from: Date) =>
      Run.countDocuments({
        workspaceId: ws(ctx),
        deadLettered: true,
        updatedAt: db.mongoose.trusted({ $gte: from }),
      }),

    /** Runs that failed with a provider authentication or permission error since `from`. */
    providerAuthErrorsSince: (ctx: WorkspaceContext, from: Date) =>
      Run.countDocuments({
        workspaceId: ws(ctx),
        updatedAt: db.mongoose.trusted({ $gte: from }),
        'error.category': db.mongoose.trusted({ $in: ['auth', 'permission'] }),
      }),

    /** Total cost of runs created in [from, to). */
    async costBetween(ctx: WorkspaceContext, from: Date, to: Date): Promise<number> {
      const [row] = await Run.aggregate<{ cost: number }>([
        { $match: { workspaceId: ws(ctx), createdAt: { $gte: from, $lt: to } } },
        { $group: { _id: null, cost: sumOf('$costMicroUsd') } },
      ]);
      return Math.round(row?.cost ?? 0);
    },
  };
}

export type InsightsRepository = ReturnType<typeof createInsightsRepository>;
