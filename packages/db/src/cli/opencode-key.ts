// Used only by `pnpm opencode:start` (scripts/opencode/native.mjs, ADR-041): decrypts the key of
// the Aivanta provider connection that OpenCode should use and sends it to the parent over the IPC
// channel. The key is never written to stdout, stderr, a file or a log; run by hand (no IPC
// channel) this refuses. Arguments: <provider type> [connection name].
import { createDatabase } from '../connection';
import { PROVIDER_TYPES, type ProviderTypeName } from '../models';
import { shareProviderKey } from '../provider-key';
import { createRepositories } from '../repositories';
import { cliConfigFromEnv, keyringFromEnv } from './commands';

type Reply =
  | { ok: true; connectionName: string; defaultModel: string | null; apiKey: string }
  | { ok: false; error: string };

const send = (reply: Reply) =>
  new Promise<void>((resolve) => {
    process.send!(reply, undefined, {}, () => resolve());
  });

if (!process.send) {
  console.error('✖ This is used by `pnpm opencode:start`; it does not print keys.');
  process.exitCode = 1;
} else {
  const [type, name] = process.argv.slice(2);
  try {
    if (!PROVIDER_TYPES.includes(type as ProviderTypeName))
      throw new Error(`Unknown provider type "${type}".`);
    const keyring = keyringFromEnv(process.env);
    const db = createDatabase(cliConfigFromEnv(process.env));
    await db.connect();
    try {
      const shared = await shareProviderKey(createRepositories(db), keyring, {
        type: type as ProviderTypeName,
        name: name || undefined,
        purpose: 'opencode',
      });
      await send({
        ok: true,
        connectionName: shared.connectionName,
        defaultModel: shared.defaultModel,
        apiKey: shared.apiKey,
      });
    } finally {
      await db.disconnect();
    }
  } catch (err) {
    await send({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
  process.disconnect();
}
