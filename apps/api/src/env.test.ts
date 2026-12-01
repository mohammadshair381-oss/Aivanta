import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EnvValidationError } from '@aivanta/core';
import { describe, expect, it } from 'vitest';
import { apiEnvSchema, loadApiEnv } from './env';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const documented = (file: string) =>
  new Set([...readFileSync(file, 'utf8').matchAll(/^#?\s*([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]));

const root = path.join(appDir, '../..');
/** KEY=value lines that are set (not commented out). */
const setValues = (file: string) =>
  new Map(
    [...readFileSync(file, 'utf8').matchAll(/^([A-Z][A-Z0-9_]+)=(.*)$/gm)].map(
      (m) => [m[1] ?? '', m[2] ?? ''] as const,
    ),
  );
/** Keys render.yaml sets on one service, and whether the service uses the shared group. */
function blueprintService(name: string) {
  const text = readFileSync(path.join(root, 'render.yaml'), 'utf8');
  const start = text.indexOf(`name: ${name}`);
  const next = text.indexOf('\n  - type:', start);
  const section = text.slice(start, next === -1 ? undefined : next);
  return {
    keys: [...section.matchAll(/- key: ([A-Z0-9_]+)/g)].map((m) => m[1] ?? ''),
    usesSharedGroup: /- fromGroup: aivanta-shared\b/.test(section),
  };
}

describe('API configuration templates (P12-01)', () => {
  it('documents every setting in the root .env.example and the Compose/PM2 template', () => {
    const keys = Object.keys(apiEnvSchema.shape);
    for (const file of [path.join(root, '.env.example'), path.join(root, 'deploy/env/api.env.example')]) {
      const listed = documented(file);
      expect(
        keys.filter((k) => !listed.has(k)),
        path.basename(file),
      ).toEqual([]);
    }
  });
});

describe('Render: render.yaml and the shared group file (deploy/env/render-api.env.example)', () => {
  const file = path.join(root, 'deploy/env/render-api.env.example');
  const group = setValues(file);
  const api = blueprintService('aivanta-api');
  const SECRETS = [
    'MONGODB_URI',
    'TRIGGERX_MASTER_KEY',
    'ARTIFACTS_S3_ACCESS_KEY_ID',
    'ARTIFACTS_S3_SECRET_ACCESS_KEY',
  ];

  it('gives the API every required value through the group and its own fixed values', () => {
    expect(api.usesSharedGroup).toBe(true);
    const supplied = new Set([...group.keys(), ...api.keys]);
    for (const key of [
      'NODE_ENV',
      'API_HOST',
      'TRUST_PROXY_HOPS',
      'MONGODB_URI',
      'MONGODB_DB_NAME',
      'WEB_ORIGINS',
      'PUBLIC_API_URL',
      ...SECRETS,
      'ARTIFACTS_STORE',
      'ARTIFACTS_S3_BUCKET',
      'ARTIFACTS_S3_REGION',
      'ARTIFACTS_S3_ENDPOINT',
    ]) {
      expect(supplied.has(key), key).toBe(true);
    }
    expect(group.get('MONGODB_DB_NAME')).toBe('aivanta');
    expect(group.get('MONGODB_URI')).toMatch(/^mongodb\+srv:\/\/</);
    // Render sets PORT; an API_PORT would override it.
    expect(supplied.has('API_PORT') || documented(file).has('API_PORT')).toBe(false);
  });

  it('names only real settings, never repeats a render.yaml value, and holds no real secrets', () => {
    // The group also feeds the worker: its keys are API settings or the worker's own metrics token.
    const known = new Set([...Object.keys(apiEnvSchema.shape), 'WORKER_METRICS_TOKEN']);
    expect([...documented(file)].filter((k) => k && !known.has(k))).toEqual([]);
    const fixed = [...api.keys, ...blueprintService('aivanta-worker').keys];
    expect(fixed.filter((k) => documented(file).has(k))).toEqual([]);
    for (const key of SECRETS) expect(group.get(key), key).toMatch(/<[^>]+>/);
    // Text after a value would be imported as part of it.
    for (const [key, value] of group) expect(value, key).not.toMatch(/\s#/);
  });
});

describe('loadApiEnv', () => {
  it('applies defaults', () => {
    const env = loadApiEnv({ MONGODB_URI: 'mongodb+srv://u:p@cluster0.example.mongodb.net' });
    expect(env).toMatchObject({
      NODE_ENV: 'development',
      API_HOST: '127.0.0.1',
      API_PORT: 4000,
      MONGODB_DB_NAME: 'triggerx_dev',
      WEB_ORIGINS: ['http://localhost:5173'],
      LOG_PRETTY: false,
    });
  });

  it("listens on the platform's PORT unless API_PORT is set", () => {
    const uri = 'mongodb+srv://u:p@cluster0.example.mongodb.net';
    expect(loadApiEnv({ MONGODB_URI: uri, PORT: '10000' }).API_PORT).toBe(10_000);
    expect(loadApiEnv({ MONGODB_URI: uri, PORT: '10000', API_PORT: '4001' }).API_PORT).toBe(4001);
    expect(loadApiEnv({ MONGODB_URI: uri, PORT: '', API_PORT: '' }).API_PORT).toBe(4000);
    expect(() => loadApiEnv({ MONGODB_URI: uri, PORT: 'eighty' })).toThrow(/PORT/);
  });

  it('needs the bucket settings when artifacts are stored in S3', () => {
    const uri = 'mongodb+srv://u:p@cluster0.example.mongodb.net';
    try {
      loadApiEnv({ MONGODB_URI: uri, ARTIFACTS_STORE: 's3', ARTIFACTS_S3_BUCKET: 'aivanta-artifacts' });
      expect.unreachable();
    } catch (err) {
      expect((err as EnvValidationError).issues.map((i) => i.key).sort()).toEqual([
        'ARTIFACTS_S3_ACCESS_KEY_ID',
        'ARTIFACTS_S3_REGION',
        'ARTIFACTS_S3_SECRET_ACCESS_KEY',
      ]);
    }
  });

  it('lists all invalid keys', () => {
    try {
      loadApiEnv({ API_PORT: '99999', WEB_ORIGINS: 'not a url' });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(EnvValidationError);
      expect((err as EnvValidationError).issues.map((i) => i.key).sort()).toEqual([
        'API_PORT',
        'MONGODB_URI',
        'WEB_ORIGINS',
      ]);
    }
  });
});
