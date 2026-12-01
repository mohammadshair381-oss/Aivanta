// Entry point of `pnpm browser:capture-session` (see src/browser/capture-session.ts).
// Must come first: Playwright reads its browser location when it is first imported.
import './playwright-path';
import { Keyring } from '@aivanta/core';
import { createDatabase, createRepositories } from '@aivanta/db';
import {
  captureState,
  parseCaptureArgs,
  saveSessionProfile,
  summarizeState,
} from './browser/capture-session';
import { loadWorkerEnv } from './env';

const args = parseCaptureArgs(process.argv.slice(2).filter((a) => a !== '--'));
const env = loadWorkerEnv(process.env);
if (!env.TRIGGERX_MASTER_KEY) {
  console.error('Set TRIGGERX_MASTER_KEY in .env (repository root) first.');
  process.exit(1);
}
const keyring = Keyring.fromStrings(env.TRIGGERX_MASTER_KEY, env.TRIGGERX_MASTER_KEY_PREVIOUS);
const db = createDatabase({
  uri: env.MONGODB_URI,
  dbName: env.MONGODB_DB_NAME,
  dnsServers: env.MONGODB_DNS_SERVERS,
});
await db.connect();
try {
  const workspace = await db.models.Workspace.findOne({}).sort({ createdAt: 1 }).lean();
  if (!workspace) throw new Error('No workspace yet: register the first account in the dashboard first.');
  console.log(`Opening ${args.url}. Sign in, then close the window to save the session "${args.name}".`);
  const state = await captureState(args.url, { headless: args.headless, autoCloseMs: args.autoCloseMs });
  const summary = summarizeState(state);
  await saveSessionProfile(
    createRepositories(db),
    keyring,
    { workspaceId: workspace._id.toString() },
    {
      name: args.name,
      description: args.description,
      state,
      source: 'capture',
      by: null,
    },
  );
  console.log(
    `Saved "${args.name}": ${summary.cookieCount} cookies for ${summary.domains.join(', ') || 'no domains'}.`,
  );
} finally {
  await db.disconnect();
}
