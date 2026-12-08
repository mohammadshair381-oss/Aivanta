// `pnpm db:worker-block` shows whether the unrecognized-worker block is on the database (read only).
// `pnpm db:worker-block -- --apply` adds it; `-- --remove` takes it off again. Both need a user
// allowed to change collection rules (collMod); the app's readWrite user is not (worker-block.ts).
import { createDatabase } from '../connection';
import { cliArgs } from '../migration-policy';
import {
  type WorkerBlockStatus,
  applyWorkerBlock,
  readWorkerBlock,
  removeWorkerBlock,
} from '../worker-block';
import { cliConfigFromEnv, consoleLogger, runCli } from './commands';

function show(status: WorkerBlockStatus) {
  console.log(`Blocked worker IDs: ${status.pattern}`);
  for (const c of status.collections) {
    const label = { absent: 'no block', applied: 'BLOCKED', other: 'OTHER RULES (left alone)' }[c.state];
    console.log(`  ${c.name.padEnd(7)} ${label}${c.exists ? '' : ' (collection not created yet)'}`);
  }
}

await runCli(async () => {
  const args = cliArgs(process.argv);
  const mode = args.includes('--remove') ? 'remove' : args.includes('--apply') ? 'apply' : 'status';
  const db = createDatabase(cliConfigFromEnv(process.env), consoleLogger);
  try {
    await db.connect();
    const native = db.connection.db;
    if (!native) throw new Error('Database is not connected');
    console.log(`Database: ${db.config.dbName} on ${db.host}`);
    if (mode === 'status') {
      show(await readWorkerBlock(native));
      console.log('\nRead only: nothing was changed. Add the block with: pnpm db:worker-block -- --apply');
      return;
    }
    const result = mode === 'apply' ? await applyWorkerBlock(native) : await removeWorkerBlock(native);
    show(result.status);
    console.log(
      result.changed.length
        ? `\n✔ ${mode === 'apply' ? 'Block added to' : 'Block removed from'}: ${result.changed.join(', ')}`
        : `\n✔ Nothing to change: the block is already ${mode === 'apply' ? 'in place' : 'off'}.`,
    );
  } finally {
    await db.disconnect();
  }
});
