import { defineConfig, devices } from '@playwright/test';

const PORT = 5174;
const BASE_URL = `http://localhost:${PORT}`;

/**
 * The dashboard is tested as a production build running in mock mode (VITE_API_MODE=mock):
 * the UI talks to MSW, which serves the same REST contracts the real API implements.
 */
export default defineConfig({
  testDir: './specs',
  outputDir: './test-results',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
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
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } } },
    {
      name: 'mobile',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 375, height: 740 },
        isMobile: true,
        hasTouch: true,
        deviceScaleFactor: 2,
      },
    },
  ],
  webServer: {
    command:
      'pnpm --filter @triggerx/web exec vite build --outDir dist-e2e --emptyOutDir && ' +
      `pnpm --filter @triggerx/web exec vite preview --outDir dist-e2e --port ${PORT} --strictPort`,
    url: BASE_URL,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
    env: { VITE_API_MODE: 'mock', VITE_API_URL: 'http://localhost:4000' },
  },
});
