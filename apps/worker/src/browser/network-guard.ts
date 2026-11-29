// Network safety for browser runs (P9-09). Every request the page makes (navigations, scripts,
// images, XHR) is checked before it leaves the machine:
//  - only http(s) (plus data:/blob:/about: which never touch the network);
//  - only hosts in the task's allowed domains (the start URL's host when none are listed),
//    subdomains included;
//  - the shared SSRF guard: private and loopback addresses are refused unless an admin allowlisted
//    that exact host; link-local and cloud-metadata addresses are always refused;
//  - redirects: the browser never follows a redirect on its own. Each request is fetched without
//    following redirects and every `Location` is checked before the browser may go there
//    (Playwright's interception does not see redirect hops).
import { type ResolveHost, UnsafeUrlError, assertSafeUrl } from '@triggerx/core';
import type { Route } from 'playwright';

export interface NetworkPolicy {
  startUrl: string;
  allowedDomains: readonly string[];
  /** Admin setting: private hosts browser tasks may open (e.g. an intranet app or the test site). */
  allowedPrivateHosts: readonly string[];
  resolve?: ResolveHost;
}

export type GuardVerdict = { ok: true } | { ok: false; reason: string };

const LOCAL_SCHEMES = new Set(['data:', 'blob:', 'about:']);

export function hostMatches(host: string, domain: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  const d = domain.toLowerCase().replace(/^\*\./, '').replace(/\.$/, '');
  return h === d || h.endsWith(`.${d}`);
}

export function createNetworkGuard(policy: NetworkPolicy) {
  const domains = policy.allowedDomains.length ? policy.allowedDomains : [new URL(policy.startUrl).hostname];
  const privateHosts = new Set(policy.allowedPrivateHosts.map((h) => h.toLowerCase()));
  const verdicts = new Map<string, Promise<GuardVerdict>>();
  const blocked: Array<{ url: string; reason: string }> = [];

  async function checkHost(url: URL): Promise<GuardVerdict> {
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (!domains.some((d) => hostMatches(host, d))) {
      return { ok: false, reason: `${host} is not in the task's allowed domains` };
    }
    try {
      // An allowlisted host may be private or loopback; link-local and cloud-metadata addresses
      // stay blocked no matter what.
      await assertSafeUrl(url.href, {
        allowPrivate: privateHosts.has(host.toLowerCase()),
        resolve: policy.resolve,
      });
      return { ok: true };
    } catch (err) {
      if (err instanceof UnsafeUrlError) {
        return {
          ok: false,
          reason:
            err.reason === 'private_address'
              ? `${host} is a private or loopback address (an admin can allow it under Settings → Network)`
              : `${host}: ${err.message}`,
        };
      }
      return { ok: false, reason: `${host} could not be checked` };
    }
  }

  return {
    /** Whether the page may load `raw`. Results are cached per origin for the run. */
    async check(raw: string): Promise<GuardVerdict> {
      let url: URL;
      try {
        url = new URL(raw);
      } catch {
        return { ok: false, reason: 'invalid URL' };
      }
      if (LOCAL_SCHEMES.has(url.protocol)) return { ok: true };
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        return { ok: false, reason: `${url.protocol} URLs are not allowed` };
      }
      const key = `${url.protocol}//${url.host}`;
      let verdict = verdicts.get(key);
      if (!verdict) {
        verdict = checkHost(url);
        verdicts.set(key, verdict);
      }
      const result = await verdict;
      if (!result.ok) blocked.push({ url: `${url.origin}${url.pathname}`, reason: result.reason });
      return result;
    },
    /** Requests refused so far (shown in the run's logs). */
    blocked: () => [...blocked],
  };
}

export type NetworkGuard = ReturnType<typeof createNetworkGuard>;

/** Route handler for a browser context: guard the request, then each redirect it answers with. */
export async function guardRoute(route: Route, guard: NetworkGuard): Promise<void> {
  const request = route.request();
  if (!(await guard.check(request.url())).ok) return route.abort('blockedbyclient');
  if (!/^https?:/i.test(request.url())) return route.continue();
  let response;
  try {
    response = await route.fetch({ maxRedirects: 0 });
  } catch {
    return route.abort('failed');
  }
  const location =
    response.status() >= 300 && response.status() < 400 ? response.headers().location : undefined;
  if (location) {
    let target: string;
    try {
      target = new URL(location, request.url()).href;
    } catch {
      return route.abort('failed');
    }
    // The browser follows the fulfilled redirect with a new request, which comes back here.
    if (!(await guard.check(target)).ok) return route.abort('blockedbyclient');
  }
  return route.fulfill({ response });
}
