import { cliConfigFromEnv, runCli, runMigrate } from './commands';

await runCli(async () => {
  const result = await runMigrate(cliConfigFromEnv(process.env));
  for (const id of result.applied) console.log(`• applied ${id}`);
  console.log(
    `✔ Migrations complete: ${result.applied.length} applied, ${result.alreadyApplied.length} already applied.`,
  );
});
