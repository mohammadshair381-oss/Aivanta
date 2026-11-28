// Dashboard overview and system monitoring.
import { z } from 'zod';
import { idSchema, isoDateTimeSchema } from './common';
import { providerTypeSchema } from './enums';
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

export const monitoringOverviewSchema = z.object({
  workers: z.array(
    z.object({
      id: z.string(),
      status: z.enum(['online', 'stale', 'offline']),
      version: z.string(),
      lastHeartbeatAt: isoDateTimeSchema,
      runsInFlight: z.number().int().nonnegative(),
    }),
  ),
  queue: z.object({
    depth: z.number().int().nonnegative(),
    oldestAgeSeconds: z.number().nonnegative().nullable(),
    deadLettered: z.number().int().nonnegative(),
  }),
  scheduler: z.object({
    leaderId: z.string().nullable(),
    lastTickAt: isoDateTimeSchema.nullable(),
    lagMs: z.number().nonnegative().nullable(),
  }),
  providers: z.array(
    z.object({
      connectionId: idSchema,
      name: z.string(),
      type: providerTypeSchema,
      requests24h: z.number().int().nonnegative(),
      errorRate24h: z.number().min(0).max(1),
      p95LatencyMs: z.number().nonnegative().nullable(),
    }),
  ),
});
export type MonitoringOverview = z.infer<typeof monitoringOverviewSchema>;
