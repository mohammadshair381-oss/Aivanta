// Outbound HTTP that cannot be pointed at internal networks by DNS tricks (P11-08). The URL guard
// checks what a name resolves to before a request; this fetch checks again at connect time, on
// the exact addresses the socket uses, so a name that answers differently the second time (DNS
// rebinding) is refused. Used for webhooks, workflow HTTP nodes, alert channels and custom
// provider endpoints.
import { isIP } from 'node:net';
import { Agent, fetch as undiciFetch } from 'undici';
import { type ResolveHost, UnsafeUrlError, classifyAddress, resolveHost } from './net-guard';

export interface GuardedFetchOptions {
  /** Whether `host` may resolve to a private or loopback address (admin allowlists). */
  allowPrivate: (host: string) => boolean;
  resolve?: ResolveHost;
}

type LookupCallback = (
  err: Error | null,
  address: string | Array<{ address: string; family: number }>,
  family?: number,
) => void;

/** A `net.connect` lookup that only hands out addresses the guard allows. */
export function guardedLookup(options: GuardedFetchOptions) {
  const resolve = options.resolve ?? resolveHost;
  return (hostname: string, lookupOptions: { all?: boolean } | undefined, callback: LookupCallback) => {
    const host = hostname.replace(/^\[(.*)\]$/, '$1');
    const check = async () => {
      const list = isIP(host) ? [host] : await resolve(host);
      if (list.length === 0) throw new UnsafeUrlError('unresolvable', `Could not resolve host "${host}"`);
      for (const address of list) {
        const kind = classifyAddress(address);
        if (kind === 'blocked') {
          throw new UnsafeUrlError(
            'blocked_address',
            `"${host}" resolves to a reserved address that is never allowed`,
          );
        }
        if (kind === 'private' && !options.allowPrivate(host)) {
          throw new UnsafeUrlError('private_address', `"${host}" resolves to a private or loopback address`);
        }
      }
      return list;
    };
    check().then(
      (list) => {
        if (lookupOptions?.all)
          callback(
            null,
            list.map((address) => ({ address, family: isIP(address) })),
          );
        else callback(null, list[0] as string, isIP(list[0] as string));
      },
      (err: unknown) => callback(err instanceof Error ? err : new Error(String(err)), ''),
    );
  };
}

/** A fetch whose every connection goes through the guarded lookup. */
export function createGuardedFetch(options: GuardedFetchOptions): typeof fetch {
  const dispatcher = new Agent({ connect: { lookup: guardedLookup(options) as never } });
  return ((input: Parameters<typeof fetch>[0], init?: RequestInit) =>
    undiciFetch(input as never, { ...(init as object), dispatcher } as never)) as unknown as typeof fetch;
}

/** The guard's refusal behind a failed guarded fetch, if that is why it failed. */
export function unsafeUrlCause(err: unknown): UnsafeUrlError | null {
  for (let e: unknown = err; e; e = (e as { cause?: unknown }).cause) {
    if (e instanceof UnsafeUrlError) return e;
  }
  return null;
}
