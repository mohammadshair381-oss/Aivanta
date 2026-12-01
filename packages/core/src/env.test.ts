import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { EnvValidationError, envHelpers, isDnsServerAddress, parseEnv } from './env';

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

describe('MONGODB_DNS_SERVERS parsing', () => {
  const dnsSchema = z.object({ MONGODB_DNS_SERVERS: envHelpers.dnsServers() });
  const parse = (value?: string) =>
    parseEnv('test', dnsSchema, value === undefined ? {} : { MONGODB_DNS_SERVERS: value })
      .MONGODB_DNS_SERVERS;

  it('accepts IPv4 and IPv6 addresses, with or without a port', () => {
    for (const ok of [
      '8.8.8.8',
      '1.1.1.1:53',
      '2001:4860:4860::8888',
      '[2606:4700:4700::1111]:53',
      '[::1]',
    ]) {
      expect(isDnsServerAddress(ok), ok).toBe(true);
    }
    expect(parse(' 8.8.8.8 , 1.1.1.1:53 ,')).toEqual(['8.8.8.8', '1.1.1.1:53']);
  });

  it('is unset (system DNS) when absent or empty', () => {
    expect(parse()).toBeUndefined();
    expect(parse('')).toBeUndefined();
    expect(parse('  ')).toBeUndefined();
  });

  it('refuses host names, bad ports and malformed lists', () => {
    for (const bad of [
      'dns.google',
      '8.8.8',
      '8.8.8.8:0',
      '8.8.8.8:70000',
      '[::1]:x',
      '2001:db8::1:53x',
      'localhost:53',
    ]) {
      expect(isDnsServerAddress(bad), bad).toBe(false);
    }
    expect(() => parse('8.8.8.8,dns.google')).toThrow(EnvValidationError);
    expect(() => parse(',')).toThrow(/MONGODB_DNS_SERVERS/);
  });
});
