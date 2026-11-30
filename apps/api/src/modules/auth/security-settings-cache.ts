// The workspace's "require two-factor sign-in" setting, read on every authenticated request. It
// changes rarely, so each API instance keeps it for a few seconds instead of reading it from
// MongoDB per request (P12-10). A change made through this instance clears it at once; other
// instances pick it up within the TTL.
import type { Repositories } from '@triggerx/db';
import { SECURITY_SETTINGS_KEY, type SecuritySettings } from '@triggerx/shared';

export const SECURITY_SETTINGS_TTL_MS = 5_000;

export function createSecuritySettingsCache(
  repos: Pick<Repositories, 'settings'>,
  { ttlMs = SECURITY_SETTINGS_TTL_MS, now = () => Date.now() }: { ttlMs?: number; now?: () => number } = {},
) {
  const entries = new Map<string, { at: number; value: Promise<boolean> }>();
  return {
    /** Whether the workspace requires two-factor sign-in. */
    requires2fa(workspaceId: string): Promise<boolean> {
      const hit = entries.get(workspaceId);
      if (hit && now() - hit.at < ttlMs) return hit.value;
      const value = repos.settings
        .get<Partial<SecuritySettings>>({ workspaceId }, SECURITY_SETTINGS_KEY, {})
        .then((s) => Boolean(s.require2fa));
      // A failed read is not cached.
      value.catch(() => entries.delete(workspaceId));
      entries.set(workspaceId, { at: now(), value });
      return value;
    },
    invalidate(workspaceId: string) {
      entries.delete(workspaceId);
    },
  };
}

export type SecuritySettingsCache = ReturnType<typeof createSecuritySettingsCache>;
