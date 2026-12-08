// `pnpm db:backup [folder]`: export the configured database (and the artifacts from the
// configured store: local folder or S3 bucket) into a new folder under .data/backups (or the given
// one). Read-only on the database and the store.
import { cliArgs } from '../migration-policy';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findWorkspaceRoot } from '@aivanta/core';
import { backupDatabase } from '../backup';
import { createDatabase } from '../connection';
import { artifactStoreFromEnv, cliConfigFromEnv, consoleLogger, runCli } from './commands';

const root = findWorkspaceRoot(path.dirname(fileURLToPath(import.meta.url)));

await runCli(async () => {
  const config = cliConfigFromEnv(process.env);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = path.resolve(
    cliArgs(process.argv)[0] ?? path.join(root, '.data', 'backups', `${config.dbName}-${stamp}`),
  );
  const artifacts = artifactStoreFromEnv(process.env, path.join(root, '.data', 'artifacts'));
  const db = createDatabase(config, consoleLogger);
  try {
    await db.connect();
    const manifest = await backupDatabase(db, { dir, artifacts: artifacts.store });
    const docs = manifest.collections.reduce((n, c) => n + c.count, 0);
    console.log(`✔ Backed up ${manifest.collections.length} collections (${docs} documents) to ${dir}`);
    console.log(`  and ${manifest.artifacts.files} artifact files from the ${artifacts.description}.`);
  } finally {
    await db.disconnect();
  }
});
