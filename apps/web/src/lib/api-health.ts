import { type ApiHealth, apiHealthSchema } from '@triggerx/shared';

export type ApiHealthState =
  | { kind: 'loading' }
  | { kind: 'ok'; health: ApiHealth }
  | { kind: 'degraded'; health: ApiHealth }
  | { kind: 'unreachable'; reason: string };

/** Fetch and validate `GET /health`. A 503 still carries a valid (degraded) health body. */
export async function fetchApiHealth(apiUrl: string, signal?: AbortSignal): Promise<ApiHealthState> {
  let response: Response;
  try {
    response = await fetch(new URL('/health', apiUrl), { signal, headers: { Accept: 'application/json' } });
  } catch (err) {
    if (signal?.aborted) throw err;
    return { kind: 'unreachable', reason: 'The API did not respond. Is it running?' };
  }
  const parsed = apiHealthSchema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) {
    return { kind: 'unreachable', reason: `Unexpected response from the API (HTTP ${response.status}).` };
  }
  return parsed.data.status === 'ok'
    ? { kind: 'ok', health: parsed.data }
    : { kind: 'degraded', health: parsed.data };
}
