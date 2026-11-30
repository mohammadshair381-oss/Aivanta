// Configuration (P12-01): every setting is documented in .env.example and the production template,
// and production refuses to start without the master key.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EnvValidationError } from '@triggerx/core';
import { describe, expect, it } from 'vitest';
import { loadWorkerEnv, workerEnvSchema } from './env';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const documented = (file: string) =>
  new Set([...readFileSync(file, 'utf8').matchAll(/^#?\s*([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]));

describe('worker configuration (P12-01)', () => {
  it('documents every setting in .env.example and the production template', () => {
    const keys = Object.keys(workerEnvSchema.shape);
    for (const file of [
      path.join(appDir, '.env.example'),
      path.join(appDir, '../../deploy/env/worker.env.example'),
    ]) {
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
});
