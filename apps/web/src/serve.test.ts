// @vitest-environment node
// The production web server (serve.mjs) and the nginx template send the app's security headers.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startWebServer } from '../serve.mjs';
import { server as mockApi } from './test/server';
import { contentSecurityPolicyHeader, securityHeaders } from './csp';

const webDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(webDir, '..', '..', '.cache', 'test-serve-dist');
let server: Awaited<ReturnType<typeof startWebServer>>;
let base = '';

beforeAll(async () => {
  // These tests talk to a real local server: the API mock must not intercept them.
  mockApi.close();
  rmSync(dist, { recursive: true, force: true });
  mkdirSync(path.join(dist, 'assets'), { recursive: true });
  writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>TriggerX</title>');
  writeFileSync(path.join(dist, 'assets', 'index-abc123.js'), 'console.log(1)');
  writeFileSync(
    path.join(dist, 'security-headers.json'),
    JSON.stringify(securityHeaders('https://api.example.com')),
  );
  writeFileSync(path.join(webDir, '..', '..', '.cache', 'outside.txt'), 'secret');
  server = await startWebServer({ dist, port: 0 });
  base = `http://127.0.0.1:${server.port}`;
});
afterAll(async () => {
  await server.close();
  rmSync(dist, { recursive: true, force: true });
  // Hand the API mock back to the shared setup, which closes it after the file.
  mockApi.listen({ onUnhandledFrame: 'error' });
});

describe('serve.mjs (P12-01)', () => {
  it('serves app routes with index.html and every security header', async () => {
    const res = await fetch(`${base}/runs/abc?tab=logs`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('<title>TriggerX</title>');
    expect(res.headers.get('content-security-policy')).toBe(
      contentSecurityPolicyHeader('https://api.example.com'),
    );
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toBe('no-cache');
  });

  it('caches hashed assets, 404s missing ones and never leaves dist', async () => {
    const asset = await fetch(`${base}/assets/index-abc123.js`);
    expect(asset.headers.get('content-type')).toMatch(/text\/javascript/);
    expect(asset.headers.get('cache-control')).toContain('immutable');
    expect((await fetch(`${base}/assets/missing.js`)).status).toBe(404);
    const traversal = await fetch(`${base}/..%2F..%2F.cache%2Foutside.txt`);
    expect(await traversal.text()).not.toContain('secret');
    expect((await fetch(`${base}/`, { method: 'POST' })).status).toBe(405);
  });
});

describe('nginx template (P12-02)', () => {
  it('sends the same Content-Security-Policy as the app', () => {
    const template = readFileSync(
      path.join(webDir, '..', '..', 'deploy', 'docker', 'nginx.conf.template'),
      'utf8',
    );
    const csp = /add_header Content-Security-Policy "([^"]+)"/.exec(template)?.[1];
    expect(csp?.replaceAll('${API_ORIGIN}', 'https://api.example.com')).toBe(
      contentSecurityPolicyHeader('https://api.example.com'),
    );
    for (const [name, value] of Object.entries(securityHeaders('https://api.example.com'))) {
      if (name !== 'Content-Security-Policy')
        expect(template).toContain(`add_header ${name} "${value}" always;`);
    }
  });
});
