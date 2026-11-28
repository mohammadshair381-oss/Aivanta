// Error envelopes shared by every mock handler module.
import type { ApiError, ErrorCode } from '@triggerx/shared';
import { HttpResponse } from 'msw';
import type { z } from 'zod';

let requestCounter = 0;
const requestId = () => `mock-${(requestCounter += 1)}`;

export function errorResponse(status: number, code: ErrorCode, message: string, details?: unknown) {
  const body: ApiError = {
    error: { code, message, requestId: requestId(), ...(details ? { details } : {}) },
  };
  return HttpResponse.json(body, { status });
}

export function validationError(error: z.ZodError) {
  return errorResponse(
    400,
    'validation_failed',
    'Request validation failed',
    error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
  );
}
