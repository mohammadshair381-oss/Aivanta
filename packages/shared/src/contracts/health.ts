import { z } from 'zod';

/** Overall service status reported by health endpoints. */
export const serviceStatusSchema = z.enum(['ok', 'degraded']);
export type ServiceStatus = z.infer<typeof serviceStatusSchema>;

/** State of a dependency such as the database. */
export const dependencyStatusSchema = z.enum(['up', 'down']);
export type DependencyStatus = z.infer<typeof dependencyStatusSchema>;

/** `GET /health` on the API. */
export const apiHealthSchema = z.object({
  service: z.literal('api'),
  status: serviceStatusSchema,
  version: z.string().min(1),
  db: dependencyStatusSchema,
  uptimeSeconds: z.number().nonnegative(),
  timestamp: z.iso.datetime(),
});
export type ApiHealth = z.infer<typeof apiHealthSchema>;

/** `GET /health` on the worker (local only). */
export const workerHealthSchema = z.object({
  service: z.literal('worker'),
  status: serviceStatusSchema,
  version: z.string().min(1),
  workerId: z.string().min(1),
  db: dependencyStatusSchema,
  uptimeSeconds: z.number().nonnegative(),
  lastHeartbeatAt: z.iso.datetime().nullable(),
  timestamp: z.iso.datetime(),
});
export type WorkerHealth = z.infer<typeof workerHealthSchema>;
