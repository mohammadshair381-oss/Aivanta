import { describe, expect, inject, it } from 'vitest';
import { createDatabase } from '../connection';
import { MONGODB_TEST_VERSION, testDbName } from '../testing';
import { migrations } from '../migrations';
import { MISSING_URI_HELP, cliConfigFromEnv, runEnsureIndexes, runMigrate, runPing } from './commands';

describe('cliConfigFromEnv', () => {
  it('explains how to configure Atlas when MONGODB_URI is missing', () => {
    expect(() => cliConfigFromEnv({})).toThrow(MISSING_URI_HELP);
    // Database commands read the one local .env in the repository root.
    expect(() => cliConfigFromEnv({ MONGODB_URI: '  ' })).toThrow(/Copy \.env\.example to \.env/);
  });

  it('validates and maps env to connection config', () => {
    expect(() => cliConfigFromEnv({ MONGODB_URI: 'http://nope' })).toThrow(/mongodb/);
    expect(
      cliConfigFromEnv({
        MONGODB_URI: 'mongodb+srv://u:p@cluster0.example.mongodb.net',
        MONGODB_DB_NAME: 'tx',
      }),
    ).toMatchObject({ dbName: 'tx', connectRetries: 1, appName: 'aivanta-cli' });
    expect(
      cliConfigFromEnv({
        MONGODB_URI: 'mongodb+srv://u:p@cluster0.example.mongodb.net',
        MONGODB_DNS_SERVERS: '8.8.8.8,1.1.1.1',
      }).dnsServers,
    ).toEqual(['8.8.8.8', '1.1.1.1']);
    expect(cliConfigFromEnv({ MONGODB_URI: 'mongodb://127.0.0.1:1' }).dnsServers).toBeUndefined();
  });
});

describe('database commands against a live server', () => {
  const quiet = { debug() {}, info() {}, warn() {}, error() {} };

  it('db:ping reports host, latency and version', async () => {
    const result = await runPing({ uri: inject('mongoUri'), dbName: testDbName('ping') }, quiet);
    expect(result.serverVersion).toBe(MONGODB_TEST_VERSION);
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
    expect(result.host).toMatch(/^127\.0\.0\.1:\d+$/);
    // The in-memory server has no authentication; Atlas reports the user's roles.
    expect(result.access).toMatchObject({ authenticated: false, leastPrivilege: false, roles: [] });
  });

  it('db:migrate and db:indexes run end to end', async () => {
    const config = { uri: inject('mongoUri'), dbName: testDbName('cli') };
    expect((await runMigrate(config, quiet)).applied).toEqual(migrations.map((m) => m.id));
    expect((await runMigrate(config, quiet)).applied).toEqual([]);
    const reports = await runEnsureIndexes(config, {}, quiet);
    expect(reports.map((r) => r.model)).toContain('SystemInfo');

    const db = createDatabase({ ...config, connectRetries: 1 });
    await db.connect();
    await db.connection.dropDatabase();
    await db.disconnect();
  });
});
