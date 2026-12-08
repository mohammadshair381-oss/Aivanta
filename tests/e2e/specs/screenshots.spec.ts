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
  process.env.SCREENSHOTS_DIR ?? 'aivanta-rebrand',
);

/** Capture only the routes whose name matches, e.g. SCREENSHOTS_ONLY=automation. */
const only = process.env.SCREENSHOTS_ONLY ? new RegExp(process.env.SCREENSHOTS_ONLY) : null;
const SHOWN = ROUTES.filter((route) => !only || only.test(route.name));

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
      for (const route of SHOWN) {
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

// Trigger wizard steps and the webhook tab (Phase 6).
for (const viewport of VIEWPORTS) {
  for (const theme of ['light', 'dark'] as const) {
    test(`@screenshots trigger wizard ${viewport.name} ${theme}`, async ({ page }) => {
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
      const next = async (step: string) => {
        await page.getByRole('button', { name: 'Continue' }).click();
        await expect(page.getByRole('heading', { level: 2, name: step })).toBeVisible();
      };

      await open(page, '/triggers/new?when=once', 'New trigger');
      await page.getByRole('combobox', { name: 'Timezone' }).fill('Europe/Berlin');
      await page.getByRole('combobox', { name: 'Timezone' }).press('Enter');
      await expect(page.getByTestId('schedule-description')).toHaveText(/^Once on .*Europe\/Berlin/);
      await shot('trigger-wizard-1-once');
      await page.getByRole('button', { name: 'Run on, date' }).click();
      await shot('trigger-wizard-1-once-calendar');
      await page.keyboard.press('Escape');
      await page.getByRole('combobox', { name: 'Run on, time' }).click();
      await shot('trigger-wizard-1-once-time');
      await page.keyboard.press('Escape');

      await open(page, '/triggers/new', 'New trigger');
      await page.getByRole('combobox', { name: 'Timezone' }).fill('Europe/Berlin');
      await page.getByRole('combobox', { name: 'Timezone' }).press('Enter');
      await expect(page.getByTestId('schedule-description')).toHaveText(/Europe\/Berlin/);
      await shot('trigger-wizard-1-when');
      await next('What');
      await page.getByRole('combobox', { name: 'Prompt' }).click();
      await page.getByRole('option', { name: 'Daily news digest' }).click();
      await shot('trigger-wizard-2-target');
      await next('Details');
      await page.getByRole('combobox', { name: 'How input is filled' }).click();
      await page.getByRole('option', { name: 'Template' }).click();
      await page
        .getByRole('textbox', { name: 'Template for input' })
        .fill('Headlines for {{ trigger.firedAt }}');
      await shot('trigger-wizard-3-inputs');
      await next('Extras');
      await shot('trigger-wizard-4-policies');
      await page.getByRole('button', { name: 'Change these settings' }).click();
      await page.getByRole('switch', { name: /Send the result to another app/ }).click();
      await page.getByRole('textbox', { name: 'Web address (URL)' }).fill('https://hooks.example.com/digest');
      await shot('trigger-wizard-4-policies-open');
      await next('Save');
      await page.getByRole('textbox', { name: 'Name' }).fill('Weekday digest');
      await shot('trigger-wizard-5-review');

      await open(page, '/triggers/trg_2', 'Ticket webhook');
      await page.getByRole('tab', { name: 'Webhook' }).click();
      await page.getByRole('button', { name: 'Show secret' }).click();
      await expect(page.getByLabel('Signing secret', { exact: true })).toContainText('whsec_');
      await shot('trigger-webhook');
      await page.getByRole('tab', { name: 'Runs' }).click();
      await shot('trigger-runs');
    });
  }
}

// Run page tabs and the dead-letter filter (Phase 8).
for (const viewport of VIEWPORTS) {
  for (const theme of ['light', 'dark'] as const) {
    test(`@screenshots run details ${viewport.name} ${theme}`, async ({ page }) => {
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
      await open(page, '/runs', 'Runs');
      await page.getByRole('combobox', { name: 'Filter by status' }).click();
      await page.getByRole('option', { name: 'Dead letters' }).click();
      await shot('runs-dead-letters');
      await page.getByRole('table').getByRole('link').first().click();
      await expect(page.getByText('Dead letter', { exact: true })).toBeVisible();
      await page.getByRole('tab', { name: /Attempts/ }).click();
      await shot('run-attempts');
      await page.getByRole('tab', { name: 'Input' }).click();
      await shot('run-input');
    });
  }
}

// Browser tasks (Phase 9): the step editor with an open step, and a browser run's steps and files.
for (const viewport of VIEWPORTS) {
  for (const theme of ['light', 'dark'] as const) {
    test(`@screenshots browser automation ${viewport.name} ${theme}`, async ({ page }) => {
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
      await open(page, '/browser-tasks/bt_1', 'Competitor price check');
      await page.getByRole('button', { name: /Read data/ }).click();
      await shot('browser-task-step-open');
      await open(page, '/runs/run_993', 'Competitor price check');
      // Wait for the real images (a placeholder shows while they load).
      await expect(page.locator('img[alt="Screenshot of step 4"]')).toHaveJSProperty('complete', true);
      await shot('browser-run-steps');
      await page.getByRole('tab', { name: /Files/ }).click();
      await expect(page.locator('img[alt="Step 4"]')).toHaveJSProperty('complete', true);
      await shot('browser-run-files');
    });
  }
}

// Workflows (Phase 10): the builder with a step selected, and a run drawn on its graph.
for (const viewport of VIEWPORTS) {
  for (const theme of ['light', 'dark'] as const) {
    test(`@screenshots workflows ${viewport.name} ${theme}`, async ({ page }) => {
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
      await open(page, '/workflows/wf_2', 'Ticket escalation');
      await page.locator('[data-node-id="urgent"]').click();
      await expect(page.getByRole('region', { name: 'Step settings' })).toBeVisible();
      await shot('workflow-step-open');
      await open(page, '/runs/run_989', 'Ticket escalation');
      await expect(page.locator('[data-node-id="classify"]')).toContainText('Succeeded');
      await page.locator('[data-node-id="urgent"]').click();
      await expect(page.getByRole('region', { name: 'Step details' })).toContainText('took');
      await shot('workflow-run-graph');
    });
  }
}
