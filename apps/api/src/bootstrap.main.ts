// `pnpm admin:bootstrap` (P12-04): see ./bootstrap.ts. Reads the same .env as the API.
import { text } from 'node:stream/consumers';
import { EnvValidationError } from '@aivanta/core';
import { createDatabase, createRepositories } from '@aivanta/db';
import { ZodError } from 'zod';
import { bootstrapAdmin } from './bootstrap';
import { configFromEnv } from './config';
import { loadApiEnv } from './env';
import { createPasswordHasher } from './modules/auth/passwords';

const USAGE = [
  'Usage: BOOTSTRAP_ADMIN_EMAIL=<email> BOOTSTRAP_ADMIN_NAME=<name> pnpm admin:bootstrap < password-file',
  'Optional: BOOTSTRAP_WORKSPACE_NAME, BOOTSTRAP_ADMIN_TIMEZONE, BOOTSTRAP_ADMIN_PASSWORD (instead of stdin).',
].join('\n');

async function readPassword(): Promise<string> {
  if (process.env.BOOTSTRAP_ADMIN_PASSWORD) return process.env.BOOTSTRAP_ADMIN_PASSWORD;
  if (process.stdin.isTTY) throw new Error(`Pipe the password on stdin.\n${USAGE}`);
  return (await text(process.stdin)).replace(/\r?\n$/, '');
}

async function main() {
  const env = loadApiEnv(process.env);
  const config = configFromEnv(env);
  const input = {
    email: process.env.BOOTSTRAP_ADMIN_EMAIL ?? '',
    name: process.env.BOOTSTRAP_ADMIN_NAME ?? '',
    password: await readPassword(),
    ...(process.env.BOOTSTRAP_WORKSPACE_NAME ? { workspaceName: process.env.BOOTSTRAP_WORKSPACE_NAME } : {}),
    ...(process.env.BOOTSTRAP_ADMIN_TIMEZONE ? { timezone: process.env.BOOTSTRAP_ADMIN_TIMEZONE } : {}),
  };
  const db = createDatabase({
    uri: env.MONGODB_URI,
    dbName: env.MONGODB_DB_NAME,
    dnsServers: env.MONGODB_DNS_SERVERS,
    appName: 'aivanta-bootstrap',
    connectRetries: env.MONGODB_CONNECT_RETRIES,
    serverSelectionTimeoutMS: env.MONGODB_SERVER_SELECTION_TIMEOUT_MS,
  });
  await db.connect();
  try {
    const result = await bootstrapAdmin(
      createRepositories(db),
      await createPasswordHasher(config.password),
      input,
    );
    console.log(
      result.created
        ? `✔ Created the workspace and its first admin (${result.email}). Sign in with that email and password.`
        : `✔ Nothing to do: ${result.users} user(s) already exist.`,
    );
  } finally {
    await db.disconnect();
  }
}

main().catch((err: unknown) => {
  if (err instanceof EnvValidationError) console.error(err.message);
  else if (err instanceof ZodError)
    console.error(
      `✖ ${err.issues.map((i) => `BOOTSTRAP_ADMIN_${String(i.path[0]).toUpperCase()} ${i.message}`).join('\n✖ ')}\n${USAGE}`,
    );
  else console.error(`✖ ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
