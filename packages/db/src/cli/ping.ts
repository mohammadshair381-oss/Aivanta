import { cliConfigFromEnv, runCli, runPing } from './commands';

await runCli(async () => {
  const result = await runPing(cliConfigFromEnv(process.env));
  console.log(
    `✔ Connected to ${result.host} (database "${result.dbName}") — ping ${result.latencyMs} ms, ` +
      `MongoDB ${result.serverVersion ?? 'version unknown'}`,
  );
});
