import { cliConfigFromEnv, runCli, runEnsureIndexes } from './commands';

const prune = process.argv.includes('--prune');

await runCli(async () => {
  const reports = await runEnsureIndexes(cliConfigFromEnv(process.env), { prune });
  for (const report of reports) {
    const parts = [
      report.created.length ? `created ${report.created.join(', ')}` : 'up to date',
      report.extraneous.length ? `extraneous (not dropped): ${report.extraneous.join(', ')}` : '',
      report.dropped.length ? `dropped ${report.dropped.join(', ')}` : '',
    ].filter(Boolean);
    console.log(`• ${report.model} (${report.collection}): ${parts.join('; ')}`);
  }
  console.log(`✔ Indexes synced for ${reports.length} model(s).`);
  if (reports.some((r) => r.extraneous.length > 0)) {
    console.log(
      'ℹ Extraneous indexes were left in place. Re-run with --prune to drop them (approval required on Atlas).',
    );
  }
});
