// The browser pool (P9-05): one Chromium per worker (headless unless BROWSER_HEADLESS=false),
// shared by its browser runs, each run in its own isolated context. The browser is recycled after
// `recycleAfterRuns` runs or when its pages' JavaScript heaps pass `maxHeapMb`, once the runs using
// it have finished.
import { type Browser, chromium } from 'playwright';
import type { Logger } from 'pino';

export interface BrowserLaunchOptions {
  headless: boolean;
}

export interface BrowserPoolOptions {
  recycleAfterRuns: number;
  maxHeapMb: number;
  /** false opens a visible Chromium window (local development only). Default true. */
  headless?: boolean;
  logger: Logger;
  /** Tests can inject a launcher; it gets the options Chromium would be launched with. */
  launch?: (launchOptions: BrowserLaunchOptions) => Promise<Browser>;
}

export interface BrowserLease {
  browser: Browser;
  /** Report the run's peak JS heap (MB, if measured) and give the browser back. */
  release(heapMb?: number): Promise<void>;
}

interface Slot {
  browser: Browser;
  runs: number;
  active: number;
  retiring: boolean;
}

export function createBrowserPool(options: BrowserPoolOptions) {
  const log = options.logger.child({ component: 'browser-pool' });
  const launchOptions: BrowserLaunchOptions = { headless: options.headless ?? true };
  const launch = options.launch ?? ((o: BrowserLaunchOptions) => chromium.launch(o));
  let current: Slot | null = null;
  let launching: Promise<Slot> | null = null;
  let launches = 0;

  async function retire(slot: Slot, reason: string) {
    slot.retiring = true;
    if (current === slot) current = null;
    if (slot.active === 0) {
      log.info({ reason, runs: slot.runs }, 'recycling the browser');
      await slot.browser.close().catch(() => undefined);
    }
  }

  async function slot(): Promise<Slot> {
    if (current && !current.retiring && current.browser.isConnected()) return current;
    launching ??= (async () => {
      const browser = await launch(launchOptions);
      launches += 1;
      const fresh: Slot = { browser, runs: 0, active: 0, retiring: false };
      // A crashed browser is replaced on the next run.
      browser.on('disconnected', () => {
        if (current === fresh) current = null;
      });
      current = fresh;
      return fresh;
    })().finally(() => {
      launching = null;
    });
    return launching;
  }

  return {
    async acquire(): Promise<BrowserLease> {
      const s = await slot();
      s.active += 1;
      s.runs += 1;
      let released = false;
      return {
        browser: s.browser,
        async release(heapMb) {
          if (released) return;
          released = true;
          s.active -= 1;
          if (s.retiring) {
            if (s.active === 0) await s.browser.close().catch(() => undefined);
            return;
          }
          if (s.runs >= options.recycleAfterRuns) await retire(s, `after ${s.runs} runs`);
          else if (heapMb !== undefined && heapMb > options.maxHeapMb) await retire(s, `heap ${heapMb} MB`);
        },
      };
    },
    stats: () => ({ launches, runsOnCurrent: current?.runs ?? 0, active: current?.active ?? 0 }),
    async close() {
      const s = current;
      current = null;
      await s?.browser.close().catch(() => undefined);
    },
  };
}

export type BrowserPool = ReturnType<typeof createBrowserPool>;
