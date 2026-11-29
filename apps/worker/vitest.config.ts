import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export default defineConfig({
  test: {
    pool: 'threads',
    // Multi-process engine tests and Chromium are heavy: keep the files from piling up on the CPU.
    maxWorkers: 2,
    globalSetup: ['./vitest.global-setup.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    // Set before any test file loads Playwright, which reads it once (CLAUDE.md §2.9).
    env: { PLAYWRIGHT_BROWSERS_PATH: path.join(root, '.cache', 'ms-playwright') },
  },
});
