// Publishing to a Facebook Page through Meta's Graph API (the official route; needs a Page access
// token with `pages_manage_posts` and `pages_read_engagement`). Groups are not supported by the
// Graph API and are never posted to.
//
// Every call answers with what is *known*: `ok`, `rejected` (Meta refused, nothing was posted),
// `not_sent` (the request never left) or `unknown` (it may or may not have been posted — a time-out
// or a server error). Callers must never repeat a write whose outcome is `unknown` without first
// checking the Page, or the same post could appear twice.

export interface FacebookPageAuth {
  pageId: string;
  accessToken: string;
  /** e.g. "v24.0"; null uses the Meta app's default version. */
  graphApiVersion: string | null;
}

export type GraphFailure =
  | {
      kind: 'rejected';
      status: number;
      code: number | null;
      message: string;
      /** A rate limit: the same request can be sent again later. */
      retryable: boolean;
      /** The token is invalid, expired or lacks a permission. */
      auth: boolean;
    }
  | { kind: 'not_sent'; message: string }
  | { kind: 'unknown'; message: string };

export type GraphResult<T> = { kind: 'ok'; value: T } | GraphFailure;

export interface FacebookPost {
  postId: string;
  url: string;
  createdAt: string | null;
}

export interface FacebookPageClient {
  /** Read the Page's name: proves the token works for this Page. */
  checkPage(auth: FacebookPageAuth, signal?: AbortSignal): Promise<GraphResult<{ id: string; name: string }>>;
  /** Publish a text post, or a photo post when `imageUrl` is given. */
  publishPost(
    auth: FacebookPageAuth,
    post: { message: string; imageUrl: string | null },
    signal?: AbortSignal,
  ): Promise<GraphResult<{ postId: string }>>;
  /** Confirm that a post exists and read its link. */
  getPost(auth: FacebookPageAuth, postId: string, signal?: AbortSignal): Promise<GraphResult<FacebookPost>>;
  /** Look for a post with this exact text among the Page's posts since `since`. */
  findPost(
    auth: FacebookPageAuth,
    query: { message: string; since: Date },
    signal?: AbortSignal,
  ): Promise<GraphResult<FacebookPost | null>>;
}

export const FACEBOOK_GRAPH_URL = 'https://graph.facebook.com';
const DEFAULT_TIMEOUT_MS = 30_000;
/** Graph error codes that mean "slow down": application, user, Page and custom rate limits. */
const RATE_LIMIT_CODES = new Set([4, 17, 32, 613, 80001]);
/** Codes that mean the service had a problem, so a write may or may not have happened. */
const TRANSIENT_CODES = new Set([1, 2]);
/** Failures that happen before a request is sent (DNS, refused connection, blocked address). */
const NOT_SENT_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH']);

interface GraphErrorBody {
  error?: { message?: unknown; code?: unknown; is_transient?: unknown };
}

const collapse = (text: string) => text.replace(/\s+/g, ' ').trim();

export function createFacebookPageClient(options: {
  fetch: typeof fetch;
  baseUrl?: string;
  timeoutMs?: number;
}): FacebookPageClient {
  const base = (options.baseUrl ?? FACEBOOK_GRAPH_URL).replace(/\/+$/, '');
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const path = (auth: FacebookPageAuth, rest: string) =>
    `${base}${auth.graphApiVersion ? `/${auth.graphApiVersion}` : ''}/${rest}`;

  async function call(
    auth: FacebookPageAuth,
    url: string,
    init: { method: 'GET' | 'POST'; form?: Record<string, string> },
    signal?: AbortSignal,
  ): Promise<GraphResult<Record<string, unknown>>> {
    // The token travels in a header, never in the URL, and is removed from any error text.
    const clean = (text: string) => collapse(text.split(auth.accessToken).join('[token]')).slice(0, 500);
    const timeout = AbortSignal.timeout(timeoutMs);
    let response: Response;
    try {
      response = await options.fetch(url, {
        method: init.method,
        headers: {
          authorization: `Bearer ${auth.accessToken}`,
          accept: 'application/json',
          ...(init.form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
        },
        ...(init.form ? { body: new URLSearchParams(init.form).toString() } : {}),
        redirect: 'error',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (err) {
      if (signal?.aborted) throw signal.reason ?? err;
      const error = err as { name?: string; code?: string; cause?: { code?: string }; message?: string };
      const message = clean(error.message ?? String(err));
      const code = error.code ?? error.cause?.code ?? '';
      if (error.name === 'UnsafeUrlError' || NOT_SENT_CODES.has(code)) {
        return { kind: 'not_sent', message: `Could not reach Facebook: ${message}` };
      }
      return {
        kind: 'unknown',
        message: timeout.aborted
          ? `Facebook did not answer within ${Math.round(timeoutMs / 1000)} s`
          : `The connection to Facebook failed: ${message}`,
      };
    }
    // An answer that is not JSON (a proxy's error page) is read as "no body".
    const body: unknown = await response.json().catch(() => null);
    if (response.ok && body && typeof body === 'object') {
      return { kind: 'ok', value: body as Record<string, unknown> };
    }
    const error = (body as GraphErrorBody | null)?.error;
    const code = typeof error?.code === 'number' ? error.code : null;
    const message = clean(
      typeof error?.message === 'string' ? error.message : `Facebook answered with HTTP ${response.status}`,
    );
    const transient = error?.is_transient === true || (code !== null && TRANSIENT_CODES.has(code));
    if (response.ok || response.status >= 500 || transient) return { kind: 'unknown', message };
    return {
      kind: 'rejected',
      status: response.status,
      code,
      message,
      retryable: response.status === 429 || (code !== null && RATE_LIMIT_CODES.has(code)),
      auth:
        response.status === 401 ||
        code === 190 ||
        code === 10 ||
        (code !== null && code >= 200 && code <= 299),
    };
  }

  const toPost = (value: Record<string, unknown>): FacebookPost | null => {
    const postId = typeof value.id === 'string' ? value.id : null;
    if (!postId) return null;
    return {
      postId,
      url:
        typeof value.permalink_url === 'string' && value.permalink_url
          ? value.permalink_url
          : `https://www.facebook.com/${postId}`,
      createdAt: typeof value.created_time === 'string' ? value.created_time : null,
    };
  };

  return {
    async checkPage(auth, signal) {
      const result = await call(
        auth,
        path(auth, `${encodeURIComponent(auth.pageId)}?fields=id,name`),
        { method: 'GET' },
        signal,
      );
      if (result.kind !== 'ok') return result;
      const { id, name } = result.value;
      if (typeof id !== 'string') return { kind: 'unknown', message: 'Facebook answered without a Page ID' };
      return { kind: 'ok', value: { id, name: typeof name === 'string' ? name : '' } };
    },

    async publishPost(auth, post, signal) {
      const page = encodeURIComponent(auth.pageId);
      const result = post.imageUrl
        ? await call(
            auth,
            path(auth, `${page}/photos`),
            { method: 'POST', form: { url: post.imageUrl, caption: post.message } },
            signal,
          )
        : await call(
            auth,
            path(auth, `${page}/feed`),
            { method: 'POST', form: { message: post.message } },
            signal,
          );
      if (result.kind !== 'ok') return result;
      // A photo answers with the photo's `id` and the feed story's `post_id`.
      const postId = result.value.post_id ?? result.value.id;
      if (typeof postId !== 'string' || !postId) {
        return { kind: 'unknown', message: 'Facebook accepted the request but returned no post ID' };
      }
      return { kind: 'ok', value: { postId } };
    },

    async getPost(auth, postId, signal) {
      const result = await call(
        auth,
        path(auth, `${encodeURIComponent(postId)}?fields=id,permalink_url,created_time`),
        { method: 'GET' },
        signal,
      );
      if (result.kind !== 'ok') return result;
      const post = toPost(result.value);
      return post ? { kind: 'ok', value: post } : { kind: 'unknown', message: 'Facebook returned no post' };
    },

    async findPost(auth, query, signal) {
      const since = Math.floor(query.since.getTime() / 1000);
      const result = await call(
        auth,
        path(
          auth,
          `${encodeURIComponent(auth.pageId)}/posts?fields=id,message,permalink_url,created_time&limit=25&since=${since}`,
        ),
        { method: 'GET' },
        signal,
      );
      if (result.kind !== 'ok') return result;
      const wanted = collapse(query.message);
      const items = Array.isArray(result.value.data)
        ? (result.value.data as Array<Record<string, unknown>>)
        : [];
      const match = items.find(
        (item) => typeof item.message === 'string' && collapse(item.message) === wanted,
      );
      return { kind: 'ok', value: match ? toPost(match) : null };
    },
  };
}
