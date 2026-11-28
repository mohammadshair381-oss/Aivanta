import { InvalidIdError } from '@triggerx/db';
import type { ApiError, ErrorCode } from '@triggerx/shared';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';
import { AppError, NotFoundError } from '../errors';

interface ResolvedError {
  status: number;
  code: ErrorCode;
  message: string;
  details?: unknown;
  expected: boolean;
}

function resolveError(err: unknown, exposeInternals: boolean): ResolvedError {
  if (err instanceof AppError) {
    return { status: err.status, code: err.code, message: err.message, details: err.details, expected: true };
  }
  // A malformed id can never match a resource: answer like any other missing resource.
  if (err instanceof InvalidIdError) {
    return { status: 404, code: 'not_found', message: 'Resource not found', expected: true };
  }
  if (err instanceof ZodError) {
    return {
      status: 400,
      code: 'validation_failed',
      message: 'Request validation failed',
      details: err.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
      expected: true,
    };
  }
  // body-parser errors carry a `type` and an HTTP status.
  const bodyError = err as { type?: string; status?: number };
  if (bodyError.type === 'entity.parse.failed') {
    return { status: 400, code: 'bad_request', message: 'Malformed JSON body', expected: true };
  }
  if (bodyError.type === 'entity.too.large') {
    return { status: 413, code: 'payload_too_large', message: 'Request body is too large', expected: true };
  }
  return {
    status: 500,
    code: 'internal_error',
    message: 'Internal server error',
    details: exposeInternals && err instanceof Error ? { message: err.message } : undefined,
    expected: false,
  };
}

export const notFoundHandler: RequestHandler = (req, _res, next) => {
  next(new NotFoundError(`Route ${req.method} ${req.path} not found`));
};

/** Single error middleware producing the uniform envelope (CLAUDE.md §3.3). */
export function createErrorHandler(options: { exposeInternals: boolean }): ErrorRequestHandler {
  return (err, req, res, next) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const resolved = resolveError(err, options.exposeInternals);
    if (resolved.expected) {
      req.log.info({ code: resolved.code, status: resolved.status }, resolved.message);
    } else {
      req.log.error({ err }, 'unhandled error');
    }
    const body: ApiError = {
      error: {
        code: resolved.code,
        message: resolved.message,
        ...(resolved.details === undefined ? {} : { details: resolved.details }),
        requestId: String(req.id),
      },
    };
    res.status(resolved.status).json(body);
  };
}
