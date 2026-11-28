import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { EnvValidationError, envHelpers, parseEnv } from './env';

const schema = z.object({
  NODE_ENV: envHelpers.nodeEnv(),
  PORT: envHelpers.port(4000),
  DEBUG: envHelpers.boolean(false),
  MONGODB_URI: envHelpers.mongoUri(),
  MONGODB_DB_NAME: envHelpers.mongoDbName('triggerx_dev'),
  WEB_ORIGINS: envHelpers.csvUrls('http://localhost:5173'),
});

describe('parseEnv', () => {
  it('applies defaults and coerces types', () => {
    const env = parseEnv('api', schema, { MONGODB_URI: 'mongodb://localhost:27017' });
    expect(env).toEqual({
      NODE_ENV: 'development',
      PORT: 4000,
      DEBUG: false,
      MONGODB_URI: 'mongodb://localhost:27017',
      MONGODB_DB_NAME: 'triggerx_dev',
      WEB_ORIGINS: ['http://localhost:5173'],
    });
  });

  it('parses provided values', () => {
    const env = parseEnv('api', schema, {
      NODE_ENV: 'production',
      PORT: '8080',
      DEBUG: 'true',
      MONGODB_URI: 'mongodb+srv://u:p@cluster0.example.mongodb.net',
      WEB_ORIGINS: 'https://a.example.com, https://b.example.com',
    });
    expect(env.PORT).toBe(8080);
    expect(env.DEBUG).toBe(true);
    expect(env.WEB_ORIGINS).toEqual(['https://a.example.com', 'https://b.example.com']);
  });

  it('reports every bad key in one readable error', () => {
    let error: unknown;
    try {
      parseEnv('api', schema, { PORT: 'not-a-port', MONGODB_DB_NAME: 'bad name!', NODE_ENV: 'staging' });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(EnvValidationError);
    const envError = error as EnvValidationError;
    expect(envError.issues.map((issue) => issue.key).sort()).toEqual([
      'MONGODB_DB_NAME',
      'MONGODB_URI',
      'NODE_ENV',
      'PORT',
    ]);
    expect(envError.message).toContain('Invalid environment configuration for api (4 problems)');
    expect(envError.message).toContain('MONGODB_URI: is required but not set');
    expect(envError.message).toContain('.env.example');
  });

  it('treats empty strings as unset', () => {
    expect(() => parseEnv('worker', schema, { MONGODB_URI: '   ' })).toThrowError(/MONGODB_URI: is required/);
  });

  it('rejects non-mongodb URIs', () => {
    expect(() => parseEnv('api', schema, { MONGODB_URI: 'postgres://localhost/db' })).toThrowError(
      /must start with mongodb/,
    );
  });
});
