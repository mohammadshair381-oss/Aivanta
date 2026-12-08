// The website-task proxy (ADR-046, R-4): requests are checked by host and address, and a real
// Chromium sent through it cannot reach other sites, follow redirects away, or call this PC.
import '../playwright-path';
import { createServer, request as httpRequest, type Server } from 'node:http';
import { connect as netConnect } from 'node:net';
import type { AddressInfo } from 'node:net';
import { chromium } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type SiteProxy, startSiteProxy } from './site-proxy';

const hits = { a: 0, b: 0, local: 0 };
let siteA: Server;
let siteB: Server;
let local: Server;
let portA = 0;
let portB = 0;
let portLocal = 0;
let proxy: SiteProxy;

/** Fixture hostnames exist only here; they all live on this PC. */
const resolve = async (host: string) => {
  if (host.endsWith('aivanta.test')) return ['127.0.0.1'];
  if (host === 'metadata.aivanta.example') return ['169.254.169.254'];
  throw new Error(`no such host ${host}`);
};
const A = () => `http://site-a.aivanta.test:${portA}`;
const B = () => `http://site-b.aivanta.test:${portB}`;

function listen(handler: Parameters<typeof createServer>[1]): Promise<[Server, number]> {
  const server = createServer(handler);
  return new Promise((done) =>
    server.listen(0, '127.0.0.1', () => done([server, (server.address() as AddressInfo).port])),
  );
}

/** One request through the proxy, as a browser sends it (absolute URL). */
function viaProxy(target: string): Promise<{ status: number; body: string }> {
  const proxyUrl = new URL(proxy.url);
  return new Promise((done, fail) => {
    const req = httpRequest(
      {
        host: proxyUrl.hostname,
        port: Number(proxyUrl.port),
        path: target,
        headers: { host: new URL(target).host },
      },
      (res) => {
        let body = '';
        res.on('data', (c) => (body += String(c)));
        res.on('end', () => done({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on('error', fail);
    req.end();
  });
}

function connectThrough(hostPort: string): Promise<string> {
  const proxyUrl = new URL(proxy.url);
  return new Promise((done, fail) => {
    const socket = netConnect(Number(proxyUrl.port), proxyUrl.hostname, () => {
      socket.write(`CONNECT ${hostPort} HTTP/1.1\r\nHost: ${hostPort}\r\n\r\n`);
    });
    let data = '';
    socket.on('data', (c) => {
      data += String(c);
      if (data.includes('\r\n\r\n')) {
        socket.destroy();
        done(data.split('\r\n')[0]!);
      }
    });
    socket.on('error', fail);
  });
}

beforeAll(async () => {
  [siteA, portA] = await listen((req, res) => {
    hits.a += 1;
    res.setHeader('content-type', 'text/html; charset=utf-8');
    if (req.url === '/redirect-to-b') {
      res.writeHead(302, { location: `${B()}/` }).end();
      return;
    }
    if (req.url === '/calls-out') {
      // An image from this PC's own services and a request to another site.
      res.end(
        `<title>A</title><img src="http://127.0.0.1:${portLocal}/secret"><img src="http://localhost:${portLocal}/secret2"><script>fetch('${B()}/x').catch(()=>{})</script><p id="ok">calls out</p>`,
      );
      return;
    }
    res.end('<title>Fixture A</title><h1>Fixture site A</h1>');
  });
  [siteB, portB] = await listen((_req, res) => {
    hits.b += 1;
    res.end('SITE B MUST NOT LOAD');
  });
  [local, portLocal] = await listen((_req, res) => {
    hits.local += 1;
    res.end('a local service on this PC');
  });
});
afterAll(async () => {
  for (const s of [siteA, siteB, local]) await new Promise((d) => s.close(d));
});
beforeEach(async () => {
  hits.a = hits.b = hits.local = 0;
  proxy = await startSiteProxy({
    targetUrl: `${A()}/`,
    allowedPrivateHosts: ['site-a.aivanta.test'],
    resolve,
  });
  return () => proxy.stop();
});

describe('the website-task proxy (R-4)', () => {
  it('passes the target website and refuses everything else, before any request leaves', async () => {
    expect(await viaProxy(`${A()}/`)).toMatchObject({
      status: 200,
      body: expect.stringContaining('Fixture site A'),
    });
    expect((await viaProxy(`${B()}/`)).status).toBe(403);
    expect((await viaProxy(`http://127.0.0.1:${portLocal}/`)).status).toBe(403);
    expect((await viaProxy(`http://localhost:${portLocal}/`)).status).toBe(403);
    // The right host on a port the target does not use.
    expect((await viaProxy(`http://site-a.aivanta.test:${portLocal}/`)).status).toBe(403);
    expect(hits).toEqual({ a: 1, b: 0, local: 0 });
    const refused = proxy
      .decisions()
      .filter((d) => !d.allowed)
      .map((d) => d.reason);
    expect(refused).toContain(`site-b.aivanta.test is outside this task's website`);
    expect(refused.some((r) => r?.startsWith('port '))).toBe(true);
  });

  it('applies the address rules: private hosts need an admin allowance, metadata never', async () => {
    const strict = await startSiteProxy({ targetUrl: `${A()}/`, resolve });
    const { status, body } = await new Promise<{ status: number; body: string }>((done) => {
      const url = new URL(strict.url);
      httpRequest({ host: url.hostname, port: Number(url.port), path: `${A()}/` }, (res) => {
        let text = '';
        res.on('data', (c) => (text += String(c)));
        res.on('end', () => done({ status: res.statusCode ?? 0, body: text }));
      }).end();
    });
    await strict.stop();
    expect(status).toBe(403);
    expect(body).toContain('private or loopback');
    const meta = await startSiteProxy({
      targetUrl: 'http://metadata.aivanta.example/',
      allowedPrivateHosts: ['metadata.aivanta.example'],
      resolve,
    });
    const verdict = await new Promise<number>((done) => {
      const url = new URL(meta.url);
      httpRequest(
        { host: url.hostname, port: Number(url.port), path: 'http://metadata.aivanta.example/latest' },
        (res) => done(res.statusCode ?? 0),
      ).end();
    });
    await meta.stop();
    expect(verdict).toBe(403);
    expect(hits.a).toBe(0);
  });

  it('tunnels HTTPS only to the target website', async () => {
    expect(await connectThrough(`site-b.aivanta.test:443`)).toBe('HTTP/1.1 403 Forbidden');
    expect(await connectThrough(`127.0.0.1:${portLocal}`)).toBe('HTTP/1.1 403 Forbidden');
    expect(await connectThrough(`site-a.aivanta.test:${portA}`)).toBe('HTTP/1.1 200 Connection Established');
    expect(hits.local).toBe(0);
  });

  it('keeps a real Chromium on the website: no redirect away, no calls to this PC or other sites', async () => {
    const browser = await chromium.launch({ headless: true, proxy: { server: proxy.url } });
    try {
      const page = await browser.newPage();
      await page.goto(`${A()}/`);
      expect(await page.title()).toBe('Fixture A');
      // A redirect to another site: the redirect is passed on, the next request is refused.
      const redirected = await page.goto(`${A()}/redirect-to-b`).catch(() => null);
      expect(redirected === null || redirected.status() === 403).toBe(true);
      // The page tries to load this PC's own service and to call another site.
      await page.goto(`${A()}/calls-out`);
      await page.waitForTimeout(1_000);
      expect(await page.textContent('#ok')).toBe('calls out');
      // Typed by hand (as an agent might): refused too.
      const direct = await page.goto(`http://127.0.0.1:${portLocal}/`).catch(() => null);
      expect(direct === null || direct.status() === 403).toBe(true);
    } finally {
      await browser.close();
    }
    expect(hits.b).toBe(0);
    expect(hits.local).toBe(0);
    const refused = proxy
      .decisions()
      .filter((d) => !d.allowed)
      .map((d) => d.target);
    expect(refused.some((t) => t.includes('site-b.aivanta.test'))).toBe(true);
    expect(refused.some((t) => t.includes(`127.0.0.1:${portLocal}`))).toBe(true);
  });
});
