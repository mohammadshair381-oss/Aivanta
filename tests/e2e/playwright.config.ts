import { defineConfig, devices } from '@playwright/test';
import { LIVE_WEB_URL } from './support/live-stack';

const PORT = 5174;
/** Specs under specs/live run against the real stack (either path separator). */
const LIVE_SPECS = /[\\/]live[\\/][^\\/]+\.spec\.ts$/;
const BASE_URL = `http://localhost:${PORT}`;

/**
 * Two kinds of projects:
 *  - desktop / mobile: a production build in mock mode (VITE_API_MODE=mock) — the UI talks to MSW
 *    handlers serving the shared REST contracts, so every page and state can be exercised;
 *  - live: the real stack (API + MongoDB replica set + live-mode web build), started by the
 *    global setup, for end-to-end user journeys.
 */
export default defineConfig({
  testDir: './specs',
  outputDir: './test-results',
  globalSetup: './support/global-setup.ts',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  // Bounded parallelism: with Playwright's default (half the logical CPUs) the browsers, preview
  // servers, API and MongoDB exhausted physical memory on an 8 GB machine and paging stalled requests
  // for ~30 s. Override with PLAYWRIGHT_WORKERS on bigger machines or CI.
  workers: Number(process.env.PLAYWRIGHT_WORKERS ?? 4),
  // Generous enough for cold first loads while many browsers run in parallel on a laptop.
  expect: { timeout: 10_000 },
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  // Screenshot capture is opt-in (`pnpm screenshots` passes --grep @screenshots).
  grepInvert: process.argv.some((arg) => arg.includes('@screenshots')) ? undefined : /@screenshots/,
  use: {
    baseURL: BASE_URL,
    trace: 'retain-on-failure',
    serviceWorkers: 'block',
  },
  projects: [
    {
      name: 'desktop',
      testIgnore: LIVE_SPECS,
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } },
    },
    {
      name: 'mobile',
      testIgnore: LIVE_SPECS,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 375, height: 740 },
        isMobile: true,
        hasTouch: true,
        deviceScaleFactor: 2,
      },
    },
    // Cross-browser runs of the UI suite (P12-08): `pnpm test:e2e:cross-browser` (2 workers: three
    // browser engines at 4 workers ran an 8 GB machine out of memory and crashed Firefox once).
    ...(process.env.E2E_CROSS_BROWSER === '1'
      ? [
          {
            name: 'firefox',
            testIgnore: LIVE_SPECS,
            use: { ...devices['Desktop Firefox'], viewport: { width: 1280, height: 800 } },
          },
          {
            name: 'webkit',
            testIgnore: LIVE_SPECS,
            use: { ...devices['Desktop Safari'], viewport: { width: 1280, height: 800 } },
          },
        ]
      : []),
    {
      name: 'live',
      testMatch: LIVE_SPECS,
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 }, baseURL: LIVE_WEB_URL },
    },
  ],
  webServer: {
    command:
      'pnpm --filter @triggerx/web exec vite build --outDir dist-e2e --emptyOutDir && ' +
      `pnpm --filter @triggerx/web exec vite preview --outDir dist-e2e --port ${PORT} --strictPort --bypass-lock`,
    url: BASE_URL,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
    env: { VITE_API_MODE: 'mock', VITE_API_URL: 'http://localhost:4000' },
  },
});
