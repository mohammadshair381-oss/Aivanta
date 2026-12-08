// The real Playwright MCP and Chromium for website tasks (ADR-046), started exactly as a run starts
// them (the clean-environment launcher and the run's proxy), driven over MCP's HTTP transport:
// the target loads; another site, a redirect away, this PC's own services and local files do not.
import '../playwright-path';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { browserEnvironment } from './mcp-env.mjs';
import { type SiteProxy, startSiteProxy } from './site-proxy';

const here = path.dirname(fileURLToPath(import.meta.url));
const hits = { a: 0, b: 0, local: 0 };
let servers: Server[] = [];
let portA = 0;
let portB = 0;
let portLocal = 0;
let proxy: SiteProxy;
let launcher: ChildProcess;
let runDir: string;
let base = '';
let sessionId: string | null = null;
let nextId = 1;

const listen = (handler: Parameters<typeof createServer>[1]) =>
  new Promise<number>((done) => {
    const server = createServer(handler);
    servers.push(server);
    server.listen(0, '127.0.0.1', () => done((server.address() as AddressInfo).port));
  });
const freePort = () =>
  new Promise<number>((done) => {
    const probe = createNetServer();
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => done(port));
    });
  });

/** One JSON-RPC call over MCP's streamable HTTP transport (answers may come as SSE). */
async function rpc(method: string, params: Record<string, unknown> = {}, notify = false) {
  const res = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
    },
    body: JSON.stringify(
      notify ? { jsonrpc: '2.0', method, params } : { jsonrpc: '2.0', id: nextId++, method, params },
    ),
  });
  sessionId = res.headers.get('mcp-session-id') ?? sessionId;
  const text = await res.text();
  if (notify) return null;
  const payload = text.trim().startsWith('{')
    ? text
    : text
        .split(/\r?\n/)
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trim())
        .at(-1)!;
  return JSON.parse(payload) as { result?: Record<string, unknown>; error?: { message: string } };
}

async function callTool(name: string, args: Record<string, unknown>) {
  const answer = await rpc('tools/call', { name, arguments: args });
  const result = (answer?.result ?? {}) as {
    content?: Array<{ type: string; text?: string }>;
    isError?: boolean;
  };
  return {
    isError: Boolean(result.isError) || Boolean(answer?.error),
    text: (result.content ?? []).map((c) => c.text ?? '').join('\n') + (answer?.error?.message ?? ''),
  };
}

beforeAll(async () => {
  portA = await listen((req, res) => {
    hits.a += 1;
    res.setHeader('content-type', 'text/html; charset=utf-8');
    if (req.url === '/redirect-to-b') {
      res.writeHead(302, { location: `http://site-b.aivanta.test:${portB}/` }).end();
      return;
    }
    res.end('<title>Fixture A</title><h1>Fixture site A</h1>');
  });
  portB = await listen((_req, res) => {
    hits.b += 1;
    res.end('SITE B MUST NOT LOAD');
  });
  portLocal = await listen((_req, res) => {
    hits.local += 1;
    res.end('a local service');
  });
  proxy = await startSiteProxy({
    targetUrl: `http://site-a.aivanta.test:${portA}/`,
    allowedPrivateHosts: ['site-a.aivanta.test'],
    resolve: async (host) => {
      if (host.endsWith('aivanta.test')) return ['127.0.0.1'];
      throw new Error('no such host');
    },
  });
  runDir = await mkdtemp(path.join(os.tmpdir(), 'aivanta-mcp-'));
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  launcher = spawn(
    process.execPath,
    [
      path.join(here, 'mcp-launcher.mjs'),
      runDir,
      '--headless',
      '--isolated',
      '--sandbox',
      '--no-webmcp',
      '--block-service-workers',
      '--executable-path',
      chromium.executablePath(),
      '--proxy-server',
      proxy.url,
      '--output-dir',
      path.join(runDir, 'output'),
      '--port',
      String(port),
      '--host',
      '127.0.0.1',
    ],
    { stdio: 'ignore', env: { ...process.env, OPENCODE_SERVER_PASSWORD: 'must-not-reach-the-browser' } },
  );
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      const init = await rpc('initialize', {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'aivanta-test', version: '1' },
      });
      if (init?.result) break;
    } catch {
      // Not listening yet.
    }
    if (Date.now() > deadline) throw new Error('Playwright MCP did not start');
    await new Promise((r) => setTimeout(r, 500));
  }
  await rpc('notifications/initialized', {}, true);
}, 60_000);

afterAll(async () => {
  if (launcher?.pid) {
    try {
      execFileSync('taskkill', ['/pid', String(launcher.pid), '/T', '/F'], { stdio: 'ignore' });
    } catch {
      launcher.kill();
    }
  }
  await proxy?.stop();
  for (const s of servers) await new Promise((d) => s.close(d));
  servers = [];
  await rm(runDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() => undefined);
});

describe('the real website browser (Playwright MCP behind the run proxy)', () => {
  it('offers the browser tools, and loads the target website through the proxy', async () => {
    const list = await rpc('tools/list');
    const names = ((list?.result?.tools ?? []) as Array<{ name: string }>).map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['browser_navigate', 'browser_snapshot', 'browser_click']));
    const page = await callTool('browser_navigate', { url: `http://site-a.aivanta.test:${portA}/` });
    expect(page.isError).toBe(false);
    expect(page.text).toContain('Page Title: Fixture A');
    // Pages are read with browser_snapshot: it returns the page inline (navigation only links it).
    const snapshot = await callTool('browser_snapshot', {});
    expect(snapshot.text).toContain('heading "Fixture site A"');
  }, 60_000);

  it('cannot reach another website, follow a redirect away, call this PC, or open local files', async () => {
    await callTool('browser_navigate', { url: `http://site-b.aivanta.test:${portB}/` });
    await callTool('browser_navigate', { url: `http://site-a.aivanta.test:${portA}/redirect-to-b` });
    await callTool('browser_navigate', { url: `http://127.0.0.1:${portLocal}/` });
    await callTool('browser_navigate', { url: `http://localhost:${portLocal}/` });
    const file = await callTool('browser_navigate', { url: 'file:///C:/Windows/win.ini' });
    expect(file.text).toMatch(/file.{0,20}(protocol )?is blocked/i);
    expect(hits.b).toBe(0);
    expect(hits.local).toBe(0);
    const refused = proxy.decisions().filter((d) => !d.allowed);
    expect(refused.some((d) => d.target.includes('site-b.aivanta.test'))).toBe(true);
  }, 60_000);

  it('gives the browser only what Chromium needs from the environment', () => {
    const env = browserEnvironment(
      {
        PATH: 'C:\\Windows',
        SystemRoot: 'C:\\Windows',
        OPENCODE_SERVER_PASSWORD: 'secret',
        AIVANTA_KEY_6b111d46376f250b8e2996f9: 'secret',
        TRIGGERX_MASTER_KEY: 'secret',
        MONGODB_URI: 'secret',
      },
      'D:\\run\\tmp',
    );
    expect(Object.keys(env).sort()).toEqual(
      [
        'APPDATA',
        'HOME',
        'LOCALAPPDATA',
        'PATH',
        'SystemRoot',
        'TEMP',
        'TMP',
        'TMPDIR',
        'USERPROFILE',
      ].sort(),
    );
    expect(Object.values(env)).not.toContain('secret');
  });
});
