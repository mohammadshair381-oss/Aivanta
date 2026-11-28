// Normalized error taxonomy (P4-03). Every adapter maps provider failures onto these categories,
// each with a `retryable` flag that the execution engine (Phase 8) uses to decide on retries.

export const PROVIDER_ERROR_CATEGORIES = [
  'auth',
  'permission',
  'rate_limited',
  'quota_exceeded',
  'invalid_request',
  'content_filtered',
  'timeout',
  'provider_unavailable',
  'network',
  'unknown',
] as const;
export type ProviderErrorCategory = (typeof PROVIDER_ERROR_CATEGORIES)[number];

const RETRYABLE: ReadonlySet<ProviderErrorCategory> = new Set([
  'rate_limited',
  'timeout',
  'provider_unavailable',
  'network',
]);

export class ProviderError extends Error {
  readonly category: ProviderErrorCategory;
  readonly retryable: boolean;
  /** Suggested wait before retrying (from Retry-After), when the provider sends one. */
  readonly retryAfterMs: number | null;
  readonly status: number | null;

  constructor(
    category: ProviderErrorCategory,
    message: string,
    options: { status?: number | null; retryAfterMs?: number | null; cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = 'ProviderError';
    this.category = category;
    this.retryable = RETRYABLE.has(category);
    this.retryAfterMs = options.retryAfterMs ?? null;
    this.status = options.status ?? null;
  }
}

const CATEGORY_MESSAGES: Record<ProviderErrorCategory, string> = {
  auth: 'The provider rejected the API key.',
  permission: 'The API key is not allowed to use this resource or model.',
  rate_limited: 'The provider is rate-limiting requests.',
  quota_exceeded: 'The provider account has run out of quota or credits.',
  invalid_request: 'The provider rejected the request.',
  content_filtered: 'The provider blocked the content.',
  timeout: 'The provider did not respond in time.',
  provider_unavailable: 'The provider is temporarily unavailable.',
  network: 'Could not reach the provider.',
  unknown: 'The provider returned an unexpected error.',
};

/** Parse Retry-After (seconds or HTTP date) and retry-after-ms headers. */
export function parseRetryAfter(
  headers: { get(name: string): string | null } | undefined,
  now = Date.now(),
): number | null {
  if (!headers) return null;
  const ms = headers.get('retry-after-ms');
  if (ms && Number.isFinite(Number(ms))) return Math.max(0, Number(ms));
  const value = headers.get('retry-after');
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - now) : null;
}

const QUOTA_HINTS = /insufficient_quota|quota|billing|credit balance|exceeded your current/i;
const FILTER_HINTS = /content[_ ]?(policy|filter)|safety|moderation/i;

/** Map an HTTP status (plus the provider's message) to a category. */
export function categoryForStatus(status: number, message = ''): ProviderErrorCategory {
  if (status === 401) return 'auth';
  if (status === 402) return 'quota_exceeded';
  if (status === 403) return QUOTA_HINTS.test(message) ? 'quota_exceeded' : 'permission';
  if (status === 408) return 'timeout';
  if (status === 429) return QUOTA_HINTS.test(message) ? 'quota_exceeded' : 'rate_limited';
  if (status === 400 || status === 404 || status === 409 || status === 413 || status === 422) {
    return FILTER_HINTS.test(message) ? 'content_filtered' : 'invalid_request';
  }
  if (status >= 500) return 'provider_unavailable';
  return 'unknown';
}

/** Messages from providers can echo request data; keep them short and free of key-like strings. */
export function sanitizeProviderMessage(message: string): string {
  return message
    .replace(/\b(sk|pk|rk|sess)-[A-Za-z0-9_-]{6,}/g, '$1-***')
    .replace(/\bAIza[0-9A-Za-z_-]{10,}/g, 'AIza***')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
}

interface HttpLikeError {
  status?: unknown;
  headers?: { get(name: string): string | null };
  message?: unknown;
  name?: unknown;
  code?: unknown;
  cause?: unknown;
}

const isAbortError = (err: HttpLikeError) =>
  err.name === 'AbortError' ||
  err.name === 'APIUserAbortError' ||
  (err as { constructor?: { name?: string } }).constructor?.name === 'APIUserAbortError';

const isTimeoutError = (err: HttpLikeError) =>
  err.name === 'TimeoutError' ||
  /timed? ?out/i.test(String(err.name)) ||
  (err as { constructor?: { name?: string } }).constructor?.name === 'APIConnectionTimeoutError';

/** Some SDKs (Gemini) put the raw JSON error body in `message`; prefer its human-readable part. */
function unwrapJsonMessage(message: string): string {
  if (!message.startsWith('{')) return message;
  try {
    const body = JSON.parse(message) as { error?: { message?: unknown } };
    return typeof body.error?.message === 'string' ? body.error.message : message;
  } catch {
    return message;
  }
}

/** Gemini reports the wait in a RetryInfo detail (`"retryDelay": "17s"`) instead of a header. */
export function parseRetryDelay(message: string): number | null {
  const match = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(message);
  return match?.[1] ? Math.round(Number(match[1]) * 1000) : null;
}

const NETWORK_CODES =
  /ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|UND_ERR/;

/**
 * Convert anything thrown by an SDK into a ProviderError. A caller-initiated abort is rethrown
 * unchanged (it is a cancellation, not a provider failure).
 */
export function toProviderError(
  error: unknown,
  context: { timedOut?: boolean; callerAborted?: boolean } = {},
): Error {
  if (error instanceof ProviderError) return error;
  const err = (error ?? {}) as HttpLikeError;
  const rawMessage = typeof err.message === 'string' ? err.message : String(error);
  const message = sanitizeProviderMessage(unwrapJsonMessage(rawMessage));

  if (context.callerAborted)
    return error instanceof Error ? error : new DOMException('Aborted', 'AbortError');
  if (context.timedOut || isTimeoutError(err)) {
    return new ProviderError('timeout', CATEGORY_MESSAGES.timeout, { cause: error });
  }
  if (isAbortError(err)) return new ProviderError('timeout', CATEGORY_MESSAGES.timeout, { cause: error });

  if (typeof err.status === 'number' && err.status > 0) {
    const category = categoryForStatus(err.status, message);
    return new ProviderError(category, `${CATEGORY_MESSAGES[category]} (HTTP ${err.status}: ${message})`, {
      status: err.status,
      retryAfterMs:
        category === 'rate_limited' ? (parseRetryAfter(err.headers) ?? parseRetryDelay(rawMessage)) : null,
      cause: error,
    });
  }

  const causeCode = String((err.cause as { code?: unknown } | undefined)?.code ?? err.code ?? '');
  if (NETWORK_CODES.test(causeCode) || /fetch failed|network|connection error|socket/i.test(message)) {
    return new ProviderError('network', `${CATEGORY_MESSAGES.network} (${message})`, { cause: error });
  }
  return new ProviderError('unknown', `${CATEGORY_MESSAGES.unknown} (${message})`, { cause: error });
}

export { CATEGORY_MESSAGES };
