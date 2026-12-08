// Reuse an Aivanta provider connection's key for OpenCode agent tasks (ADR-041). The key stays
// encrypted in MongoDB; this decrypts it once, for `pnpm opencode:start`, which hands it to the
// local OpenCode process as an environment variable. Every handover is audited (never the key).
import type { Keyring } from '@aivanta/core';
import type { ProviderTypeName } from './models';
import { type Repositories, providerKeyAad } from './repositories';

export class ProviderKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProviderKeyError';
  }
}

export interface SharedProviderKey {
  connectionId: string;
  connectionName: string;
  defaultModel: string | null;
  apiKey: string;
}

/**
 * The decrypted key of the default workspace's enabled connection of `type`: the one named `name`
 * when given, otherwise the only one (several without a name is an error, so the choice is explicit).
 */
export async function shareProviderKey(
  repos: Repositories,
  keyring: Keyring,
  input: { type: ProviderTypeName; name?: string | undefined; purpose: string },
): Promise<SharedProviderKey> {
  const workspace = await repos.identity.getDefaultWorkspace();
  if (!workspace) throw new ProviderKeyError('Aivanta has no workspace yet: sign in once to create it.');
  const ctx = { workspaceId: workspace._id.toString() };
  const candidates = (await repos.providers.list(ctx)).filter((c) => c.type === input.type && c.enabled);
  const wanted = input.name?.trim().toLowerCase();
  const matches = wanted ? candidates.filter((c) => c.nameKey === wanted) : candidates;
  if (matches.length === 0) {
    throw new ProviderKeyError(
      wanted
        ? `No enabled ${input.type} connection named "${input.name}" in Aivanta (Providers page).`
        : `Aivanta has no enabled ${input.type} connection: add one on the Providers page.`,
    );
  }
  if (matches.length > 1) {
    throw new ProviderKeyError(
      `Aivanta has several enabled ${input.type} connections (${matches.map((c) => `"${c.name}"`).join(', ')}): name one in OPENCODE_PROVIDER_CONNECTION.`,
    );
  }
  const connection = matches[0]!;
  const withSecret = await repos.providers.getWithSecret(ctx, connection._id.toString());
  if (!withSecret?.encryptedApiKey) {
    throw new ProviderKeyError(`The connection "${connection.name}" has no API key stored.`);
  }
  const apiKey = keyring.decrypt(withSecret.encryptedApiKey, providerKeyAad(ctx.workspaceId, connection._id));
  await repos.audit.record(ctx, {
    actorUserId: null,
    action: 'provider.key_shared',
    outcome: 'success',
    targetType: 'providerConnection',
    targetId: connection._id.toString(),
    metadata: { purpose: input.purpose },
  });
  return {
    connectionId: connection._id.toString(),
    connectionName: connection.name,
    defaultModel: connection.defaultModel,
    apiKey,
  };
}
