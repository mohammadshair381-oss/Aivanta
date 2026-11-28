import { EnvValidationError } from '@triggerx/core';
import { describe, expect, it } from 'vitest';
import { loadApiEnv } from './env';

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
