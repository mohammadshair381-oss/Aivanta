// Visual review screenshots (P2-10). Run with `pnpm screenshots`; excluded from the normal E2E run.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { open, prepare, test } from '../support/fixtures';
import { ROUTES } from '../support/routes';

const outputDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  'docs',
  'screenshots',
  // Folder per phase, e.g. SCREENSHOTS_DIR=phase-3 pnpm screenshots (default: latest UI review).
  process.env.SCREENSHOTS_DIR ?? 'phase-3',
);

const VIEWPORTS = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'mobile', width: 375, height: 740 },
] as const;

for (const viewport of VIEWPORTS) {
  for (const theme of ['light', 'dark'] as const) {
    test(`@screenshots ${viewport.name} ${theme}`, async ({ page }) => {
      test.setTimeout(180_000);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await prepare(page, { theme });
      for (const route of ROUTES) {
        await open(page, route.path, route.heading);
        await page.waitForLoadState('networkidle');
        await page.screenshot({
          path: path.join(outputDir, `${route.name}--${viewport.name}--${theme}.jpg`),
          fullPage: true,
          type: 'jpeg',
          quality: 70,
          animations: 'disabled',
        });
      }
    });
  }
}
