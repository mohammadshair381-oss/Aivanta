// @vitest-environment node
// apps/web/vercel.json must give Vercel deployments the same protection as serve.mjs and nginx.
// The CSP is split: the build's <meta> policy carries the API-dependent directives (the API origin
// is compiled in), the header carries the rest plus frame-ancestors (ignored in <meta>). Browsers
// enforce both, so the effective policy must equal contentSecurityPolicyHeader(api).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { contentSecurityPolicy, contentSecurityPolicyHeader, securityHeaders } from './csp';

interface VercelConfig {
  outputDirectory: string;
  rewrites: Array<{ source: string; destination: string }>;
  headers: Array<{ source: string; headers: Array<{ key: string; value: string }> }>;
}

const webDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse(readFileSync(path.join(webDir, 'vercel.json'), 'utf8')) as VercelConfig;
const API = 'https://api.example.com';

const directives = (policy: string) =>
  new Map(
    policy
      .split(';')
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const [name = '', ...values] = part.split(/\s+/);
        return [name, values.join(' ')] as const;
      }),
  );
const headersFor = (url: string) =>
  Object.fromEntries(
    config.headers
      .filter((rule) => new RegExp(`^${rule.source}$`).test(url))
      .flatMap((rule) => rule.headers.map((h) => [h.key, h.value])),
  );
const rewriteFor = (url: string) =>
  config.rewrites.find((rule) => new RegExp(`^${rule.source}$`).test(url))?.destination ?? null;

describe('Vercel configuration', () => {
  it('serves index.html for app routes, but never for missing build assets', () => {
    expect(config.outputDirectory).toBe('dist');
    for (const route of ['/', '/runs/665f1c2a9b1e8a0012345678', '/settings/security', '/login']) {
      expect(rewriteFor(route), route).toBe('/index.html');
    }
    expect(rewriteFor('/assets/index-abc123.js')).toBeNull();
  });

  it('proxies the API through the dashboard origin, so the session cookie is first-party', () => {
    const api = 'https://aivanta-67tr.onrender.com';
    const proxied = (url: string) => {
      const rule = config.rewrites.find((r) => new RegExp(`^${r.source}$`).test(url));
      return rule ? url.replace(new RegExp(`^${rule.source}$`), rule.destination) : null;
    };
    expect(proxied('/api/auth/login')).toBe(`${api}/api/auth/login`);
    expect(proxied('/api/runs/665f1c2a9b1e8a0012345678/events')).toBe(
      `${api}/api/runs/665f1c2a9b1e8a0012345678/events`,
    );
    expect(proxied('/ready')).toBe(`${api}/ready`);
    // Only these paths leave the dashboard; app routes that merely start alike do not.
    expect(rewriteFor('/api-keys')).toBe('/index.html');
    expect(rewriteFor('/ready-made')).toBe('/index.html');
  });

  it('sends every security header the self-hosted servers send', () => {
    const sent = headersFor('/runs/abc');
    const expected = securityHeaders(API);
    for (const [key, value] of Object.entries(expected)) {
      if (key !== 'Content-Security-Policy') expect(sent[key], key).toBe(value);
    }
    expect(headersFor('/assets/index-abc123.js')['X-Content-Type-Options']).toBe('nosniff');
  });

  it('adds up, with the build-time <meta> policy, to exactly the full policy', () => {
    const header = directives(headersFor('/')['Content-Security-Policy'] ?? '');
    const meta = directives(contentSecurityPolicy(API));
    const full = directives(contentSecurityPolicyHeader(API));
    // The header never names the API (it varies per deployment) and has no default-src, which
    // would otherwise block the API for connect-src and img-src.
    for (const name of ['default-src', 'connect-src', 'img-src']) expect(header.has(name), name).toBe(false);
    expect(header.get('frame-ancestors')).toBe("'none'");
    for (const [name, value] of full) {
      const enforced = header.get(name) ?? meta.get(name);
      expect(enforced, name).toBe(value);
      if (header.has(name) && meta.has(name)) expect(header.get(name), name).toBe(meta.get(name));
    }
    for (const name of header.keys()) expect(full.has(name), name).toBe(true);
  });
});
