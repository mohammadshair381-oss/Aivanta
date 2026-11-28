import { cliConfigFromEnv, keyringFromEnv, runCli, runRotateSecrets } from './commands';

await runCli(async () => {
  const keyring = keyringFromEnv(process.env);
  const report = await runRotateSecrets(cliConfigFromEnv(process.env), keyring);
  console.log(
    `✔ Secrets scanned: ${report.scanned}; re-encrypted with key "${keyring.current.id}": ${report.rotated}; ` +
      `already current: ${report.alreadyCurrent}; changed concurrently: ${report.conflicts}.`,
  );
  if (report.conflicts > 0)
    console.log('ℹ Re-run the command to rotate records that changed during this run.');
  if (report.failed.length > 0) {
    console.error(
      `✖ ${report.failed.length} record(s) could not be decrypted with the configured keys: ${report.failed.join(', ')}`,
    );
    process.exitCode = 1;
  } else if (report.alreadyCurrent + report.rotated === report.scanned) {
    console.log(
      'ℹ Every secret now uses the current key; old keys can be removed from TRIGGERX_MASTER_KEY_PREVIOUS.',
    );
  }
});
