// `pnpm db:backup [folder]`: export the configured database (and the artifacts folder) into a new
// folder under .data/backups (or the given one). Read-only on the database.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findWorkspaceRoot } from '@triggerx/core';
import { backupDatabase } from '../backup';
import { createDatabase } from '../connection';
import { cliConfigFromEnv, consoleLogger, runCli } from './commands';

const root = findWorkspaceRoot(path.dirname(fileURLToPath(import.meta.url)));

await runCli(async () => {
  const config = cliConfigFromEnv(process.env);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = path.resolve(
    process.argv[2] ?? path.join(root, '.data', 'backups', `${config.dbName}-${stamp}`),
  );
  const artifactsDir = process.env.ARTIFACTS_DIR ?? path.join(root, '.data', 'artifacts');
  const db = createDatabase(config, consoleLogger);
  try {
    await db.connect();
    const manifest = await backupDatabase(db, { dir, artifactsDir });
    const docs = manifest.collections.reduce((n, c) => n + c.count, 0);
    console.log(`✔ Backed up ${manifest.collections.length} collections (${docs} documents) to ${dir}`);
    console.log(
      manifest.artifacts.included
        ? `  and ${manifest.artifacts.files} artifact files.`
        : '  (no artifacts folder found).',
    );
  } finally {
    await db.disconnect();
  }
});
