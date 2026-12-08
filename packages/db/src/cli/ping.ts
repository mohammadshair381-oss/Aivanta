import { cliConfigFromEnv, runCli, runPing } from './commands';

await runCli(async () => {
  const result = await runPing(cliConfigFromEnv(process.env));
  console.log(
    `✔ Connected to ${result.host} (database "${result.dbName}") — ping ${result.latencyMs} ms, ` +
      `MongoDB ${result.serverVersion ?? 'version unknown'}`,
  );
  const { access } = result;
  if (!access.authenticated) {
    console.log('  Database user: none (this server does not require sign-in)');
  } else if (access.leastPrivilege) {
    console.log(`✔ Database user "${access.user}": readWrite on "${result.dbName}" only (least privilege)`);
  } else {
    console.warn(
      `⚠ Database user "${access.user}" has more access than the app needs: ${access.extra.join(', ')}.` +
        `\n  Use a user with only readWrite on "${result.dbName}" (docs/SECURITY.md).`,
    );
  }
});
