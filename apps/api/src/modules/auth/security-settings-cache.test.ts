// The per-instance cache of the "require two-factor sign-in" setting (P12-10).
import { describe, expect, it } from 'vitest';
import { createSecuritySettingsCache } from './security-settings-cache';

function fakeSettings(values: Array<{ require2fa?: boolean } | Error>) {
  let reads = 0;
  return {
    reads: () => reads,
    repos: {
      settings: {
        get: async () => {
          const next = values[Math.min(reads, values.length - 1)];
          reads += 1;
          if (next instanceof Error) throw next;
          return next;
        },
      },
    } as never,
  };
}

describe('security settings cache', () => {
  it('reads once per TTL, and again after the TTL or an invalidation', async () => {
    let t = 0;
    const s = fakeSettings([{ require2fa: false }, { require2fa: true }, { require2fa: false }]);
    const cache = createSecuritySettingsCache(s.repos, { ttlMs: 5_000, now: () => t });
    expect(await cache.requires2fa('ws')).toBe(false);
    expect(await cache.requires2fa('ws')).toBe(false);
    expect(s.reads()).toBe(1);
    t = 5_000;
    expect(await cache.requires2fa('ws')).toBe(true);
    cache.invalidate('ws');
    expect(await cache.requires2fa('ws')).toBe(false);
    expect(s.reads()).toBe(3);
  });

  it('does not keep a failed read', async () => {
    const s = fakeSettings([new Error('db down'), { require2fa: true }]);
    const cache = createSecuritySettingsCache(s.repos);
    await expect(cache.requires2fa('ws')).rejects.toThrow('db down');
    expect(await cache.requires2fa('ws')).toBe(true);
  });
});
