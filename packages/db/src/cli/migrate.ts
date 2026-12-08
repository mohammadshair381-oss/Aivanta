// `pnpm db:migrate` shows what pending migrations would change (a dry run; writes nothing).
// `pnpm db:migrate -- --apply` applies them: only after the owner has seen the backup, the dry run
// and the risks, and approved (owner decision 2026-12-05). The API never migrates a real database.
import { migrateCommandMode } from '../migration-policy';
import { cliConfigFromEnv, runCli, runMigrate, runMigrateDryRun } from './commands';

await runCli(async () => {
  if (migrateCommandMode(process.argv) === 'dry-run') {
    const entries = await runMigrateDryRun(cliConfigFromEnv(process.env));
    if (entries.length === 0) console.log('✔ No pending migrations.');
    for (const entry of entries) {
      console.log(`\n• ${entry.id} (${entry.status}): ${entry.description}`);
      console.log(entry.report === null ? '  (no dry run available)' : JSON.stringify(entry.report, null, 2));
    }
    console.log('\nDry run only: nothing was written.');
    if (entries.length) console.log('To apply after review and approval: pnpm db:migrate -- --apply');
    return;
  }
  const result = await runMigrate(cliConfigFromEnv(process.env));
  for (const id of result.applied) console.log(`• applied ${id}`);
  console.log(
    `✔ Migrations complete: ${result.applied.length} applied, ${result.alreadyApplied.length} already applied.`,
  );
});
