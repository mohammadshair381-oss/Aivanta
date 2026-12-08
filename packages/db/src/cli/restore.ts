// `pnpm db:restore <folder>`: restore a backup into the configured database. The database must be
// empty (restore never overwrites or drops data); every collection's checksum is verified.
import { cliArgs } from '../migration-policy';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findWorkspaceRoot } from '@aivanta/core';
import { restoreDatabase } from '../backup';
import { createDatabase } from '../connection';
import { artifactStoreFromEnv, cliConfigFromEnv, consoleLogger, runCli } from './commands';

const root = findWorkspaceRoot(path.dirname(fileURLToPath(import.meta.url)));

await runCli(async () => {
  const folder = cliArgs(process.argv)[0];
  if (!folder) throw new Error('Usage: pnpm db:restore <backup folder>');
  const config = cliConfigFromEnv(process.env);
  const db = createDatabase(config, consoleLogger);
  try {
    await db.connect();
    const report = await restoreDatabase(db, {
      dir: path.resolve(folder),
      artifacts: artifactStoreFromEnv(process.env, path.join(root, '.data', 'artifacts')).store,
    });
    const bad = report.collections.filter((c) => !c.verified);
    for (const c of report.collections) console.log(`${c.verified ? '•' : '✖'} ${c.name}: ${c.count}`);
    if (bad.length) throw new Error(`Checksums did not match for ${bad.map((c) => c.name).join(', ')}`);
    console.log(
      `✔ Restored ${report.collections.length} collections into ${config.dbName} (${report.artifacts} artifact files).`,
    );
  } finally {
    await db.disconnect();
  }
});
