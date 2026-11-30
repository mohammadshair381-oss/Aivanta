// Dashboard overview. The monitoring dashboard contract lives in ./security.ts (Phase 11).
import { z } from 'zod';
import { idSchema, isoDateTimeSchema } from './common';
import { runSummarySchema } from './runs';

export const dashboardSummarySchema = z.object({
  stats: z.object({
    runs24h: z.number().int().nonnegative(),
    failedRuns24h: z.number().int().nonnegative(),
    /** 0..1, null when there were no finished runs. */
    successRate24h: z.number().min(0).max(1).nullable(),
    activeTriggers: z.number().int().nonnegative(),
    costTodayMicroUsd: z.number().int().nonnegative().nullable(),
  }),
  runsByHour: z.array(
    z.object({
      hour: isoDateTimeSchema,
      succeeded: z.number().int().nonnegative(),
      failed: z.number().int().nonnegative(),
    }),
  ),
  recentRuns: z.array(runSummarySchema),
  upcomingFires: z.array(
    z.object({ triggerId: idSchema, triggerName: z.string(), fireAt: isoDateTimeSchema }),
  ),
});
export type DashboardSummary = z.infer<typeof dashboardSummarySchema>;
