// The deployment command-line tools (P12-04) as real processes: `db-tool deploy` is idempotent and
// leaves the schema ready, and `admin:bootstrap` creates the first admin once from stdin.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDatabase, createReadinessCheck, isReady } from '@aivanta/db';
import { childProcessEnv, testDbName } from '@aivanta/db/testing';
import { afterAll, describe, expect, inject, it } from 'vitest';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dbName = testDbName('api_cli');

const run = (entry: string, args: string[], env: Record<string, string> = {}, input?: string) =>
  spawnSync(process.execPath, ['--import', 'tsx', path.join(appDir, 'src', entry), ...args], {
    cwd: appDir,
    encoding: 'utf8',
    input,
    timeout: 120_000,
    env: childProcessEnv({ MONGODB_URI: inject('mongoUri'), MONGODB_DB_NAME: dbName, ...env }),
  });

afterAll(async () => {
  const db = createDatabase({ uri: inject('mongoUri'), dbName });
  await db.connect();
  await db.connection.dropDatabase();
  await db.disconnect();
});

// Each test starts several fresh Node processes (tsx compiles the CLI every time). Alone they take
// about 6 s; while the whole repository's tests run in parallel they have taken over 30 s, so the
// budget matches the work rather than the 30 s default.
const SPAWNING_TEST_MS = 180_000;

describe('deployment tools (P12-04)', () => {
  it(
    'db-tool deploy applies migrations and indexes, and is safe to run again',
    async () => {
      const first = run('db-tool.main.ts', ['deploy']);
      expect(first.status, first.stderr).toBe(0);
      expect(first.stdout).toMatch(/Migrations: \d+ applied, 0 already applied/);
      const second = run('db-tool.main.ts', ['deploy']);
      expect(second.status, second.stderr).toBe(0);
      expect(second.stdout).toMatch(/Migrations: 0 applied, \d+ already applied/);
      expect(second.stdout).toContain('Indexes: 0 created');
      expect(`${first.stdout}${first.stderr}`).not.toContain(inject('mongoUri'));

      const db = createDatabase({ uri: inject('mongoUri'), dbName });
      await db.connect();
      try {
        expect(isReady(await createReadinessCheck(db)())).toBe(true);
      } finally {
        await db.disconnect();
      }
      expect(run('db-tool.main.ts', ['drop-everything']).status).toBe(2);
    },
    SPAWNING_TEST_MS,
  );

  it(
    'admin:bootstrap reads the password from stdin, creates the admin once, then does nothing',
    () => {
      const env = { BOOTSTRAP_ADMIN_EMAIL: 'root@example.com', BOOTSTRAP_ADMIN_NAME: 'Root' };
      const short = run('bootstrap.main.ts', [], env, 'short\n');
      expect(short.status).toBe(1);
      expect(short.stderr).toContain('BOOTSTRAP_ADMIN_PASSWORD must be at least 12 characters');

      const created = run('bootstrap.main.ts', [], env, 'a sufficiently long password\n');
      expect(created.status, created.stderr).toBe(0);
      expect(created.stdout).toContain('Created the workspace and its first admin (root@example.com)');
      const again = run('bootstrap.main.ts', [], env, 'a sufficiently long password\n');
      expect(again.status).toBe(0);
      expect(again.stdout).toContain('Nothing to do: 1 user(s) already exist');
    },
    SPAWNING_TEST_MS,
  );
});
