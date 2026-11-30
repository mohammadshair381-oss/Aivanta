import { CSRF_HEADER, type ErrorCode, apiErrorSchema } from '@triggerx/shared';
import type { z } from 'zod';
import { config } from '@/config';
import { getCsrfToken } from './session';

/** Error thrown for non-2xx responses, carrying the API's error envelope. */
export class ApiRequestError extends Error {
  readonly status: number;
  readonly code: ErrorCode | 'network_error' | 'invalid_response';
  readonly requestId: string | null;
  readonly details: unknown;

  constructor(
    status: number,
    code: ApiRequestError['code'],
    message: string,
    requestId: string | null = null,
    details?: unknown,
  ) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.details = details;
  }
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
}

export function withQuery(path: string, params: Record<string, string | number | undefined | null>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') search.set(key, String(value));
  }
  const query = search.toString();
  return query ? `${path}?${query}` : path;
}

async function send(path: string, options: RequestOptions): Promise<Response> {
  try {
    return await fetch(new URL(path, config.VITE_API_URL), {
      method: options.method ?? 'GET',
      credentials: 'include',
      signal: options.signal,
      headers: {
        Accept: 'application/json',
        ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
        // Every state-changing request carries the session's CSRF token (synchronizer token pattern).
        ...((options.method ?? 'GET') === 'GET' ? {} : { [CSRF_HEADER]: getCsrfToken() }),
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  } catch (err) {
    if (options.signal?.aborted) throw err;
    throw new ApiRequestError(
      0,
      'network_error',
      'Could not reach the TriggerX API. Check that it is running.',
    );
  }
}

async function raiseForStatus(response: Response): Promise<never> {
  const body: unknown = await response.json().catch(() => null);
  const parsed = apiErrorSchema.safeParse(body);
  if (parsed.success) {
    const { code, message, requestId, details } = parsed.data.error;
    throw new ApiRequestError(response.status, code, message, requestId, details);
  }
  throw new ApiRequestError(
    response.status,
    'invalid_response',
    `Unexpected response (HTTP ${response.status})`,
  );
}

/** Perform a request and validate the JSON response against a shared contract. */
export async function apiRequest<TSchema extends z.ZodType>(
  path: string,
  schema: TSchema,
  options: RequestOptions = {},
): Promise<z.infer<TSchema>> {
  const response = await send(path, options);
  if (!response.ok) return raiseForStatus(response);
  const parsed = schema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) {
    throw new ApiRequestError(
      response.status,
      'invalid_response',
      'The API returned data in an unexpected shape.',
    );
  }
  return parsed.data;
}

/** Request without a response body (e.g. 204 No Content). */
export async function apiRequestVoid(path: string, options: RequestOptions = {}): Promise<void> {
  const response = await send(path, options);
  if (!response.ok) await raiseForStatus(response);
}

/** Download a file the API produces (e.g. a CSV export) with the session cookie. */
export async function apiDownload(path: string, filename: string): Promise<void> {
  const response = await send(path, {});
  if (!response.ok) await raiseForStatus(response);
  saveBlob(await response.blob(), filename);
}

/** Offer a blob as a file download. */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/** Human-readable message for any error thrown by the client or React Query. */
export function describeError(error: unknown): string {
  if (error instanceof ApiRequestError) return error.message;
  if (error instanceof Error) return error.message;
  return 'Something went wrong.';
}
