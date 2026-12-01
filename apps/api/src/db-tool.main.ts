// Database steps for deployments (P12-04), compiled into the API image so containers do not need
// the TypeScript sources: `node dist/db-tool.main.js <command>` with the API's environment.
//   ping     check the connection (the URI is never printed)
//   migrate  apply pending migrations (idempotent: applied ones are skipped)
//   indexes  create declared indexes and the job queue's indexes (idempotent; never drops)
//   deploy   migrate, then indexes: safe to run on every deploy
// In a source checkout the same steps are `pnpm db:ping`, `pnpm db:migrate` and `pnpm db:indexes`.
import { EnvValidationError } from '@aivanta/core';
import { createDatabase, ensureIndexes, migrations, runMigrations } from '@aivanta/db';
import { ensureQueueIndexes } from '@aivanta/queue';
import type { Db } from 'mongodb';
import { loadApiEnv } from './env';

const COMMANDS = ['ping', 'migrate', 'indexes', 'deploy'] as const;
type Command = (typeof COMMANDS)[number];

const quiet = {
  debug: () => undefined,
  info: () => undefined,
  warn: (obj: object, msg?: string) => console.warn(`⚠ ${msg ?? ''}`, JSON.stringify(obj)),
  error: (obj: object, msg?: string) => console.error(`✖ ${msg ?? ''}`, JSON.stringify(obj)),
};

async function main() {
  const command = process.argv[2] as Command | undefined;
  if (!command || !COMMANDS.includes(command)) {
    console.error(`Usage: node dist/db-tool.main.js <${COMMANDS.join('|')}>`);
    process.exit(2);
  }
  const env = loadApiEnv(process.env);
  const db = createDatabase(
    {
      uri: env.MONGODB_URI,
      dbName: env.MONGODB_DB_NAME,
      dnsServers: env.MONGODB_DNS_SERVERS,
      appName: 'aivanta-db-tool',
      connectRetries: env.MONGODB_CONNECT_RETRIES,
      serverSelectionTimeoutMS: env.MONGODB_SERVER_SELECTION_TIMEOUT_MS,
    },
    quiet,
  );
  await db.connect();
  try {
    if (command === 'ping') {
      const { latencyMs } = await db.ping();
      console.log(`✔ Connected to ${db.host} / ${db.config.dbName} (${latencyMs} ms)`);
    }
    if (command === 'migrate' || command === 'deploy') {
      const result = await runMigrations(db, migrations, quiet);
      console.log(
        `✔ Migrations: ${result.applied.length} applied, ${result.alreadyApplied.length} already applied`,
      );
    }
    if (command === 'indexes' || command === 'deploy') {
      const reports = await ensureIndexes(db);
      await ensureQueueIndexes(db.connection.db as unknown as Db);
      const created = reports.reduce((n, r) => n + r.created.length, 0);
      const extraneous = reports.flatMap((r) => r.extraneous.map((name) => `${r.collection}.${name}`));
      console.log(`✔ Indexes: ${created} created on ${reports.length} collections, queue indexes in place`);
      if (extraneous.length) console.log(`  Not declared any more (left in place): ${extraneous.join(', ')}`);
    }
  } finally {
    await db.disconnect();
  }
}

main().catch((err: unknown) => {
  console.error(
    err instanceof EnvValidationError ? err.message : `✖ ${err instanceof Error ? err.message : String(err)}`,
  );
  process.exit(1);
});
