// How the browser pool launches Chromium: headless by default, a visible window when the worker
// sets BROWSER_HEADLESS=false (ADR-034).
import type { Browser } from 'playwright';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { type BrowserLaunchOptions, createBrowserPool } from './pool';

const fakeBrowser = () =>
  ({ on: () => undefined, isConnected: () => true, close: async () => undefined }) as unknown as Browser;

async function launchOptionsFor(headless?: boolean): Promise<BrowserLaunchOptions[]> {
  const launches: BrowserLaunchOptions[] = [];
  const pool = createBrowserPool({
    recycleAfterRuns: 10,
    maxHeapMb: 512,
    logger: pino({ level: 'silent' }),
    ...(headless === undefined ? {} : { headless }),
    launch: async (options) => {
      launches.push(options);
      return fakeBrowser();
    },
  });
  const lease = await pool.acquire();
  await lease.release();
  await pool.close();
  return launches;
}

describe('browser pool launch options', () => {
  it('launches Chromium headless by default', async () => {
    expect(await launchOptionsFor()).toEqual([{ headless: true }]);
  });

  it('launches a visible window when headless is false', async () => {
    expect(await launchOptionsFor(false)).toEqual([{ headless: false }]);
  });
});
