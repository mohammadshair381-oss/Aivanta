// The per-run forward proxy for website tasks (ADR-046, design §7.2, R-4). The task's browser
// reaches the network only through this proxy, so it is the security boundary, not Playwright's
// own origin list:
//  - only the task's website (its host and subdomains) and the hosts of the saved sign-in;
//  - the shared address rules: private and loopback addresses only for hosts an admin allowed
//    (Settings → Network), link-local and cloud-metadata addresses never;
//  - each host is resolved once and the proxy connects to that checked address, so a second DNS
//    answer cannot redirect it (DNS rebinding);
//  - redirects are not followed here: the browser's next request comes back and is checked again;
//  - HTTPS (CONNECT) only to allowed hosts on 443 or the target's own port; everything else,
//    including Chromium's background traffic, is refused.
import { createServer, request as httpRequest, type IncomingMessage, type Server } from 'node:http';
import { connect as netConnect, isIP, type Socket } from 'node:net';
import { type ResolveHost, classifyAddress, resolveHost as systemResolve } from '@aivanta/core';
import { hostMatches } from '../browser/network-guard';

export interface SiteProxyPolicy {
  /** The task's website, e.g. https://shop.example.com/orders. */
  targetUrl: string;
  /** Extra hosts the browser may reach (the saved sign-in's domains, e.g. an SSO host). */
  extraDomains?: readonly string[];
  /** Admin setting: private hosts that may be opened (Settings → Network). */
  allowedPrivateHosts?: readonly string[];
  resolve?: ResolveHost;
}

export interface ProxyDecision {
  allowed: boolean;
  method: string;
  /** Scheme, host and path (never the query string, which may carry tokens). */
  target: string;
  reason?: string;
}

export interface SiteProxy {
  /** e.g. http://127.0.0.1:53111, for Chromium's --proxy-server. */
  url: string;
  decisions(): ProxyDecision[];
  stop(): Promise<void>;
}

const MAX_DECISIONS = 500;
const IDLE_MS = 60_000;
const HOP_BY_HOP = new Set([
  'proxy-connection',
  'proxy-authorization',
  'connection',
  'keep-alive',
  'transfer-encoding',
  'upgrade',
  'te',
  'trailer',
]);

type Verdict = { ok: true; address: string } | { ok: false; reason: string };

export async function startSiteProxy(policy: SiteProxyPolicy): Promise<SiteProxy> {
  const target = new URL(policy.targetUrl);
  const domains = [target.hostname, ...(policy.extraDomains ?? [])];
  const privateHosts = new Set((policy.allowedPrivateHosts ?? []).map((h) => h.toLowerCase()));
  const resolve = policy.resolve ?? systemResolve;
  const httpsPorts = new Set([443, target.protocol === 'https:' ? Number(target.port || 443) : 443]);
  const httpPorts = new Set([80, target.protocol === 'http:' ? Number(target.port || 80) : 80]);
  const verdicts = new Map<string, Promise<Verdict>>();
  const log: ProxyDecision[] = [];
  const sockets = new Set<Socket>();

  const record = (decision: ProxyDecision) => {
    if (log.length < MAX_DECISIONS) log.push(decision);
  };

  async function vet(hostname: string): Promise<Verdict> {
    const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (!domains.some((d) => hostMatches(host, d))) {
      return { ok: false, reason: `${host} is outside this task's website` };
    }
    let addresses: string[];
    try {
      addresses = isIP(host) ? [host] : await resolve(host);
    } catch {
      return { ok: false, reason: `${host} could not be resolved` };
    }
    if (!addresses.length) return { ok: false, reason: `${host} could not be resolved` };
    for (const address of addresses) {
      const kind = classifyAddress(address);
      if (kind === 'blocked') return { ok: false, reason: `${host} resolves to a blocked address` };
      if (kind === 'private' && !privateHosts.has(host)) {
        return {
          ok: false,
          reason: `${host} is a private or loopback address (an admin can allow it under Settings → Network)`,
        };
      }
    }
    return { ok: true, address: addresses[0]! };
  }

  const verdictFor = (hostname: string) => {
    const key = hostname.toLowerCase();
    let verdict = verdicts.get(key);
    if (!verdict) {
      verdict = vet(hostname);
      verdicts.set(key, verdict);
    }
    return verdict;
  };

  const track = (socket: Socket) => {
    sockets.add(socket);
    socket.setTimeout(IDLE_MS, () => socket.destroy());
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
  };

  const server: Server = createServer(async (req, res) => {
    let url: URL;
    try {
      url = new URL(req.url ?? '');
    } catch {
      record({
        allowed: false,
        method: req.method ?? '?',
        target: String(req.url).slice(0, 200),
        reason: 'not a proxy request',
      });
      res.writeHead(400).end();
      return;
    }
    const shown = `${url.protocol}//${url.host}${url.pathname}`.slice(0, 300);
    const port = Number(url.port || 80);
    // The host decides first (the clearest reason), then the port.
    let verdict: Verdict =
      url.protocol !== 'http:'
        ? { ok: false, reason: `${url.protocol} is not allowed` }
        : await verdictFor(url.hostname);
    if (verdict.ok && !httpPorts.has(port)) verdict = { ok: false, reason: `port ${port} is not allowed` };
    if (!verdict.ok) {
      record({ allowed: false, method: req.method ?? '?', target: shown, reason: verdict.reason });
      res
        .writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
        .end(`Blocked by Aivanta: ${verdict.reason}.`);
      return;
    }
    record({ allowed: true, method: req.method ?? '?', target: shown });
    const headers: Record<string, string | string[]> = {};
    for (const [name, value] of Object.entries(req.headers)) {
      if (value !== undefined && !HOP_BY_HOP.has(name.toLowerCase())) headers[name] = value;
    }
    headers.host = url.host;
    const upstream = httpRequest(
      {
        host: verdict.address,
        port,
        method: req.method,
        path: `${url.pathname}${url.search}`,
        headers,
        timeout: IDLE_MS,
      },
      (response: IncomingMessage) => {
        res.writeHead(response.statusCode ?? 502, response.headers);
        response.pipe(res);
      },
    );
    upstream.on('timeout', () => upstream.destroy());
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' });
      res.end();
    });
    req.on('error', () => upstream.destroy());
    req.pipe(upstream);
  });

  server.on('connection', track);
  server.on('clientError', (_err, socket) => socket.destroy());
  // WebSockets over plain HTTP arrive as an upgrade; Chromium tunnels them with CONNECT anyway.
  server.on('upgrade', (req, socket) => {
    record({
      allowed: false,
      method: 'UPGRADE',
      target: String(req.url).slice(0, 200),
      reason: 'upgrades are not allowed',
    });
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
  });
  server.on('connect', async (req: IncomingMessage, client: Socket, head: Buffer) => {
    const [host = '', portText = ''] = String(req.url).split(/:(?=\d+$)/);
    const port = Number(portText);
    const shown = `connect ${host}:${portText}`.slice(0, 300);
    let verdict: Verdict = host ? await verdictFor(host) : { ok: false, reason: 'no host' };
    if (verdict.ok && !(httpsPorts.has(port) || httpPorts.has(port))) {
      verdict = { ok: false, reason: `port ${portText || '?'} is not allowed` };
    }
    if (!verdict.ok) {
      record({ allowed: false, method: 'CONNECT', target: shown, reason: verdict.reason });
      client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    record({ allowed: true, method: 'CONNECT', target: shown });
    const upstream = netConnect({ host: verdict.address, port }, () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    track(upstream);
    upstream.on('error', () => client.destroy());
    client.on('error', () => upstream.destroy());
    client.on('close', () => upstream.destroy());
  });

  await new Promise<void>((ready, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => ready());
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('The site proxy did not start');

  return {
    url: `http://127.0.0.1:${address.port}`,
    decisions: () => [...log],
    async stop() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
}
