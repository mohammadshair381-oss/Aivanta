import { z } from 'zod';

/** Stable, machine-readable error codes returned by the API. */
export const errorCodeSchema = z.enum([
  'bad_request',
  'validation_failed',
  'unauthorized',
  'forbidden',
  /** The workspace requires two-factor sign-in and this account has not set it up yet. */
  'two_factor_required',
  'not_found',
  'conflict',
  'payload_too_large',
  'rate_limited',
  'internal_error',
  'service_unavailable',
  /** The AI connection assigned to tasks could not produce a valid plan (no fallback is tried). */
  'planning_failed',
]);
export type ErrorCode = z.infer<typeof errorCodeSchema>;

/** Uniform API error envelope: `{ error: { code, message, details?, requestId } }`. */
export const apiErrorSchema = z.object({
  error: z.object({
    code: errorCodeSchema,
    message: z.string(),
    details: z.unknown().optional(),
    requestId: z.string(),
  }),
});
export type ApiError = z.infer<typeof apiErrorSchema>;
