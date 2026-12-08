// Configuration (P12-01): every setting is documented in the root .env.example and the Compose/PM2
// template, Render supplies every required value, and production refuses to start without the
// master key.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EnvValidationError } from '@aivanta/core';
import { describe, expect, it } from 'vitest';
import { loadWorkerEnv, workerEnvSchema } from './env';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const documented = (file: string) =>
  new Set([...readFileSync(file, 'utf8').matchAll(/^#?\s*([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]));
const root = path.join(appDir, '../..');

describe('worker configuration (P12-01)', () => {
  it('documents every setting in the root .env.example and the Compose/PM2 template', () => {
    const keys = Object.keys(workerEnvSchema.shape);
    for (const file of [path.join(root, '.env.example'), path.join(root, 'deploy/env/worker.env.example')]) {
      const listed = documented(file);
      expect(
        keys.filter((k) => !listed.has(k)),
        path.basename(file),
      ).toEqual([]);
    }
  });

  it('fails fast in production without the master key', () => {
    const base = { MONGODB_URI: 'mongodb://127.0.0.1:27017', NODE_ENV: 'production' };
    expect(() => loadWorkerEnv(base)).toThrow(EnvValidationError);
    expect(() => loadWorkerEnv(base)).toThrow(/TRIGGERX_MASTER_KEY/);
    expect(loadWorkerEnv({ ...base, NODE_ENV: 'development' }).NODE_ENV).toBe('development');
  });

  it('gets every required value on Render from the shared group and render.yaml', () => {
    const file = path.join(root, 'deploy/env/render-api.env.example');
    const group = new Map(
      [...readFileSync(file, 'utf8').matchAll(/^([A-Z][A-Z0-9_]+)=(.*)$/gm)].map(
        (m) => [m[1] ?? '', m[2] ?? ''] as const,
      ),
    );
    const blueprint = readFileSync(path.join(root, 'render.yaml'), 'utf8');
    const section = blueprint.slice(blueprint.indexOf('name: aivanta-worker'));
    expect(section).toMatch(/- fromGroup: aivanta-shared\b/);
    const own = [...section.matchAll(/- key: ([A-Z0-9_]+)/g)].map((m) => m[1] ?? '');
    const supplied = new Set([...group.keys(), ...own]);
    for (const key of [
      'APP',
      'NODE_ENV',
      'WORKER_HEALTH_HOST',
      'MONGODB_URI',
      'MONGODB_DB_NAME',
      'TRIGGERX_MASTER_KEY',
      'ARTIFACTS_STORE',
      'ARTIFACTS_S3_BUCKET',
      'ARTIFACTS_S3_REGION',
      'ARTIFACTS_S3_ENDPOINT',
      'ARTIFACTS_S3_ACCESS_KEY_ID',
      'ARTIFACTS_S3_SECRET_ACCESS_KEY',
    ]) {
      expect(supplied.has(key), key).toBe(true);
    }
    expect(own).toContain('APP');
    // Optional settings the API and worker must share live in the group, so both always get them.
    const listed = documented(file);
    for (const key of [
      'TRIGGERX_MASTER_KEY_PREVIOUS',
      'ARTIFACTS_S3_PREFIX',
      'ARTIFACTS_S3_FORCE_PATH_STYLE',
    ]) {
      expect(listed.has(key), key).toBe(true);
      expect(own, key).not.toContain(key);
    }
    // The group also feeds the API: its keys are worker settings or API-only ones.
    const known = new Set([
      ...Object.keys(workerEnvSchema.shape),
      'WEB_ORIGINS',
      'PUBLIC_API_URL',
      'METRICS_TOKEN',
      'DB_AUTO_MIGRATE',
    ]);
    expect([...listed].filter((k) => k && !known.has(k))).toEqual([]);
  });

  it('runs Chromium headless unless BROWSER_HEADLESS is "false"', () => {
    const base = { MONGODB_URI: 'mongodb://127.0.0.1:27017' };
    expect(loadWorkerEnv(base).BROWSER_HEADLESS).toBe(true);
    expect(loadWorkerEnv({ ...base, BROWSER_HEADLESS: 'false' }).BROWSER_HEADLESS).toBe(false);
    expect(loadWorkerEnv({ ...base, BROWSER_HEADLESS: 'true' }).BROWSER_HEADLESS).toBe(true);
    expect(() => loadWorkerEnv({ ...base, BROWSER_HEADLESS: 'sometimes' })).toThrow(/BROWSER_HEADLESS/);
  });

  it('turns agent tasks on only with a complete, local OpenCode setting (ADR-039)', () => {
    const base = { MONGODB_URI: 'mongodb://127.0.0.1:27017' };
    expect(loadWorkerEnv(base).OPENCODE_URL).toBeUndefined();
    const on = {
      ...base,
      OPENCODE_URL: 'http://127.0.0.1:4096/',
      OPENCODE_SERVER_PASSWORD: 'a-long-enough-password',
      OPENCODE_WORKSPACE_DIR: 'D:\\Aivanta-OpenCode-Test',
    };
    expect(loadWorkerEnv(on)).toMatchObject({
      OPENCODE_URL: 'http://127.0.0.1:4096',
      OPENCODE_CONTAINER_WORKSPACE: '/workspace',
    });
    expect(() => loadWorkerEnv({ ...on, OPENCODE_SERVER_PASSWORD: undefined })).toThrow(
      /OPENCODE_SERVER_PASSWORD/,
    );
    expect(() => loadWorkerEnv({ ...on, OPENCODE_WORKSPACE_DIR: undefined })).toThrow(
      /OPENCODE_WORKSPACE_DIR/,
    );
    expect(() => loadWorkerEnv({ ...on, OPENCODE_SERVER_PASSWORD: 'short' })).toThrow(/at least 16/);
    expect(loadWorkerEnv({ ...on, OPENCODE_MODEL: 'google/gemini-3.5-flash-lite' }).OPENCODE_MODEL).toBe(
      'google/gemini-3.5-flash-lite',
    );
    expect(() => loadWorkerEnv({ ...on, OPENCODE_MODEL: 'gemini-3.5-flash-lite' })).toThrow(
      /<provider>\/<model>/,
    );
    // The password travels in plain HTTP only on this machine.
    expect(() => loadWorkerEnv({ ...on, OPENCODE_URL: 'http://agents.example.com:4096' })).toThrow(
      /OPENCODE_URL/,
    );
    expect(loadWorkerEnv({ ...on, OPENCODE_URL: 'https://agents.example.com' }).OPENCODE_URL).toBe(
      'https://agents.example.com',
    );
  });

  it('stores artifacts locally by default and validates the S3 settings', () => {
    const base = { MONGODB_URI: 'mongodb://127.0.0.1:27017' };
    expect(loadWorkerEnv(base).ARTIFACTS_STORE).toBe('local');
    expect(() => loadWorkerEnv({ ...base, ARTIFACTS_STORE: 's3' })).toThrow(/ARTIFACTS_S3_BUCKET/);
    const s3 = loadWorkerEnv({
      ...base,
      ARTIFACTS_STORE: 's3',
      ARTIFACTS_S3_BUCKET: 'aivanta-artifacts',
      ARTIFACTS_S3_REGION: 'auto',
      ARTIFACTS_S3_ENDPOINT: 'https://example-account.r2.cloudflarestorage.com',
      ARTIFACTS_S3_ACCESS_KEY_ID: 'test-access-key-id',
      ARTIFACTS_S3_SECRET_ACCESS_KEY: 'test-secret-value',
    });
    expect(s3).toMatchObject({ ARTIFACTS_STORE: 's3', ARTIFACTS_S3_FORCE_PATH_STYLE: false });
  });
});
