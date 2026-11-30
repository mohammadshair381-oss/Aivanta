import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EnvValidationError } from '@triggerx/core';
import { describe, expect, it } from 'vitest';
import { apiEnvSchema, loadApiEnv } from './env';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const documented = (file: string) =>
  new Set([...readFileSync(file, 'utf8').matchAll(/^#?\s*([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]));

describe('API configuration templates (P12-01)', () => {
  it('documents every setting in .env.example and the production template', () => {
    const keys = Object.keys(apiEnvSchema.shape);
    for (const file of [
      path.join(appDir, '.env.example'),
      path.join(appDir, '../../deploy/env/api.env.example'),
    ]) {
      const listed = documented(file);
      expect(
        keys.filter((k) => !listed.has(k)),
        path.basename(file),
      ).toEqual([]);
    }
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
