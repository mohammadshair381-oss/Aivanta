// Visual review screenshots (P2-10). Run with `pnpm screenshots`; excluded from the normal E2E run.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, open, prepare, test } from '../support/fixtures';
import { ROUTES } from '../support/routes';

const outputDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  'docs',
  'screenshots',
  // Folder per phase, e.g. SCREENSHOTS_DIR=phase-3 pnpm screenshots (default: latest UI review).
  process.env.SCREENSHOTS_DIR ?? 'phase-5',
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

// Dialogs are not reachable by URL, so capture the provider dialogs explicitly (Phase 4).
for (const viewport of VIEWPORTS) {
  for (const theme of ['light', 'dark'] as const) {
    test(`@screenshots provider dialogs ${viewport.name} ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await prepare(page, { theme });
      const shot = (name: string) =>
        page.screenshot({
          path: path.join(outputDir, `${name}--${viewport.name}--${theme}.jpg`),
          type: 'jpeg',
          quality: 70,
          animations: 'disabled',
        });

      await open(page, '/providers', 'Providers');
      await page.getByRole('button', { name: 'Connect provider' }).click();
      const create = page.getByRole('dialog', { name: 'Connect an AI provider' });
      await create.getByRole('button', { name: 'Connect', exact: true }).click();
      await expect(create.getByText('API key is required for this provider')).toBeVisible();
      await shot('provider-connect-dialog');
      await page.keyboard.press('Escape');

      await page.getByRole('button', { name: 'Edit OpenAI production' }).click();
      const edit = page.getByRole('dialog', { name: 'Edit OpenAI production' });
      await expect(edit.getByText(/models available/)).toBeVisible();
      await edit.getByRole('button', { name: 'Test now' }).click();
      await expect(edit.getByRole('status').getByText('Connection works')).toBeVisible();
      await edit.getByRole('button', { name: 'Test now' }).scrollIntoViewIfNeeded();
      await shot('provider-edit-dialog');
    });
  }
}

// Prompt editor tabs (Phase 5): playground with a run, and version comparison.
for (const viewport of VIEWPORTS) {
  for (const theme of ['light', 'dark'] as const) {
    test(`@screenshots prompt editor tabs ${viewport.name} ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await prepare(page, { theme });
      const shot = (name: string) =>
        page.screenshot({
          path: path.join(outputDir, `${name}--${viewport.name}--${theme}.jpg`),
          fullPage: true,
          type: 'jpeg',
          quality: 70,
          animations: 'disabled',
        });

      await open(page, '/prompts/prm_2', 'Support ticket triage');
      await page.getByRole('tab', { name: 'Playground' }).click();
      await page.getByLabel('input *').fill('My invoice is wrong and I was charged twice.');
      await page.getByRole('button', { name: 'Preview' }).click();
      await page.getByRole('button', { name: 'Run' }).click();
      await expect(page.getByLabel('Run result')).toBeVisible();
      await shot('prompt-playground');

      await page.getByRole('tab', { name: /Versions/ }).click();
      await expect(page.getByLabel(/Changes from version/)).toBeVisible();
      await shot('prompt-versions');
    });
  }
}
