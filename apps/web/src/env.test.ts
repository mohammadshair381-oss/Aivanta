// @vitest-environment node
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { assertHostedBuildEnv, parseWebEnv, webEnvSchema } from './env';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

describe('web build configuration', () => {
  it('defaults to the local API in live mode', () => {
    expect(parseWebEnv({})).toEqual({ VITE_API_URL: 'http://localhost:4000', VITE_API_MODE: 'live' });
  });

  it('requires an explicit https API address for Vercel builds', () => {
    // Local builds keep the defaults.
    expect(() => assertHostedBuildEnv({})).not.toThrow();
    expect(() => assertHostedBuildEnv({ VERCEL: '1' })).toThrow(/VITE_API_URL must be set/);
    expect(() => assertHostedBuildEnv({ VERCEL: '1', VITE_API_URL: 'http://api.example.com' })).toThrow(
      /must use https/,
    );
    expect(() =>
      assertHostedBuildEnv({ VERCEL: '1', VITE_API_URL: 'https://api.example.com' }),
    ).not.toThrow();
    // A mock-mode preview needs no API.
    expect(() => assertHostedBuildEnv({ VERCEL: '1', VITE_API_MODE: 'mock' })).not.toThrow();
  });
});

describe('the root .env.example (shared with the API and worker)', () => {
  const text = readFileSync(path.join(root, '.env.example'), 'utf8');
  const documented = new Set([...text.matchAll(/^#?\s*([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]));

  it('documents exactly the public VITE_* values the web app reads', () => {
    const vite = [...documented].filter((k) => k?.startsWith('VITE_')).sort();
    expect(vite).toEqual(Object.keys(webEnvSchema.shape).sort());
  });

  it('leaves NODE_ENV unset: Vite reads this file and would make `vite build` a development build', () => {
    expect(text).not.toMatch(/^NODE_ENV=/m);
  });
});

describe('.vercelignore', () => {
  it('keeps environment files and deploy/env out of Vercel CLI uploads', () => {
    const rules = readFileSync(path.join(root, '.vercelignore'), 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'));
    for (const rule of ['.env', '.env.*', '*.env', 'deploy/env/', '.data/']) {
      expect(rules, rule).toContain(rule);
    }
    expect(rules.some((rule) => rule.startsWith('!'))).toBe(false);
  });
});
