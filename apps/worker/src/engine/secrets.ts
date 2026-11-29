// Decrypting stored secrets on the worker (browser tasks, Phase 9; workflows, Phase 10). Values
// are bound to their workspace and name by the encryption's associated data.
import type { Keyring } from '@triggerx/core';
import { type Repositories, secretAad } from '@triggerx/db';
import { ExecutionError } from './executor';

/** `{{ secrets.NAME }}` references in any text or JSON. */
export const SECRET_REF = /secrets\.([A-Z][A-Z0-9_]*)/g;

export function createSecretLoader(deps: { repos: Pick<Repositories, 'secrets'>; keyring: Keyring | null }) {
  function decrypt(value: string, aad: string, what: string): string {
    if (!deps.keyring)
      throw new ExecutionError(
        'auth',
        `TRIGGERX_MASTER_KEY is not configured on the worker (needed for ${what})`,
        false,
      );
    try {
      return deps.keyring.decrypt(value, aad);
    } catch {
      throw new ExecutionError('auth', `The stored ${what} could not be decrypted`, false);
    }
  }

  return {
    decrypt,
    /** The named secrets' values; a missing name fails the run (it cannot do what it was built for). */
    async load(ctx: { workspaceId: string }, names: Iterable<string>): Promise<Record<string, string>> {
      const wanted = [...new Set(names)];
      if (wanted.length === 0) return {};
      const docs = await deps.repos.secrets.withValues(ctx, wanted);
      const missing = wanted.filter((n) => !docs.some((d) => d.name === n));
      if (missing.length)
        throw new ExecutionError(
          'validation',
          `Unknown secret${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}`,
          false,
        );
      return Object.fromEntries(
        docs.map((d) => [
          d.name,
          decrypt(d.encryptedValue, secretAad(ctx.workspaceId, d.name), `secret ${d.name}`),
        ]),
      );
    },
    /** Every secret name referenced in `value` (serialized). */
    referencedIn: (value: unknown) =>
      Array.from(JSON.stringify(value).matchAll(SECRET_REF), (m) => m[1] as string),
  };
}

export type SecretLoader = ReturnType<typeof createSecretLoader>;
