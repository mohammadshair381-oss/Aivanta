// End-to-end journeys against the real stack (API + MongoDB + live web build). One serial file,
// because every step builds on the workspace created by the first account.
//  - P3-14: registration, sign-in, roles, session expiry
//  - P4-10: provider connections (Mock provider only: no real provider is ever called)
//  - P5-12: prompt create → playground (Mock) → save version → diff → restore
//  - P6-12: every trigger type, signed webhooks with idempotency, Run now, dependents
//  - P8-11/12: a run executes on the real worker; its page updates live (SSE) and shows the result
//  - P9-11/12: browser tasks built in the editor run headless against the local fixture site only
//  - P10-12: a workflow built on the canvas runs on the worker; its graph shows each step's result
//  - P11: monitoring, an alert firing into the bell, the audit log + CSV, API tokens, sessions, 2FA
import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { totpCode, totpCounter } from '@aivanta/core';
import type { Page } from '@playwright/test';
import { expect, failedRequest, test } from '../../support/fixtures';
import { LIVE_API_URL } from '../../support/live-stack';

// Expected in live mode: signed-out checks answer 401, and pages whose APIs arrive in later phases
// (runs, triggers, …) answer 404 until then.
test.use({ allowedConsoleError: failedRequest(401, 403, 404) });
test.describe.configure({ mode: 'serial' });

const ADMIN = { name: 'Ada Admin', email: 'ada@example.com', password: 'correct horse battery staple' };
const EDITOR = { name: 'Eli Editor', email: 'eli@example.com', password: 'editor password 2026' };

async function signIn(page: Page, email: string, password: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
}

async function signOut(page: Page) {
  await page.getByRole('button', { name: /Account menu/ }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in to Aivanta' })).toBeVisible();
}

test('protected pages send anonymous visitors to sign-in', async ({ page }) => {
  await page.goto('/settings/profile');
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in to Aivanta' })).toBeVisible();
  expect(new URL(page.url()).searchParams.get('returnTo')).toBe('/settings/profile');
});

test('the first account sets up the workspace as admin', async ({ page }) => {
  await page.goto('/register');
  await expect(page.getByText('This first account becomes the workspace admin.')).toBeVisible();
  await page.getByLabel('Name').fill(ADMIN.name);
  await page.getByLabel('Email').fill(ADMIN.email);
  await page.getByLabel('Password', { exact: true }).fill(ADMIN.password);
  await page.getByLabel('Confirm password').fill(ADMIN.password);
  await page.getByRole('button', { name: 'Create admin account' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
  await page.getByRole('button', { name: /Account menu/ }).click();
  await expect(page.getByRole('menu')).toContainText('admin');
  await page.keyboard.press('Escape');
});

test('registration is closed after setup', async ({ page }) => {
  await page.goto('/register');
  await expect(page.getByText('Registration is closed')).toBeVisible();
});

test('admin signs out, signs back in, and adds an editor', async ({ page }) => {
  await signIn(page, ADMIN.email, ADMIN.password);
  await signOut(page);
  await signIn(page, ADMIN.email, ADMIN.password);

  await page.goto('/settings/users');
  await page.getByRole('button', { name: 'Add member' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a member' });
  await dialog.getByLabel('Name').fill(EDITOR.name);
  await dialog.getByLabel('Email').fill(EDITOR.email);
  await dialog.getByRole('combobox', { name: 'Role' }).click();
  await page.getByRole('option', { name: 'Editor' }).click();
  await dialog.getByLabel('Initial password').fill(EDITOR.password);
  await dialog.getByRole('button', { name: 'Add member' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText(EDITOR.email)).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Role of Eli Editor' })).toHaveText('Editor');
});

test('the editor is denied admin-only pages and APIs', async ({ page }) => {
  await signIn(page, EDITOR.email, EDITOR.password);
  await page.goto('/settings/users');
  await expect(page.getByText('Only admins can manage members')).toBeVisible();

  // The API enforces it too — the page is not the only line of defence.
  const users = await page.request.get(`${LIVE_API_URL}/api/users`);
  expect(users.status()).toBe(403);
  const settings = await page.request.get(`${LIVE_API_URL}/api/settings/workspace`);
  expect(settings.status()).toBe(403);

  // Their own profile still works.
  await page.goto('/settings/profile');
  await page.getByRole('combobox', { name: 'Timezone' }).fill('Europe/Berlin');
  await page.getByRole('combobox', { name: 'Timezone' }).press('Enter');
  await page.getByRole('button', { name: 'Save profile' }).click();
  await expect(page.getByText('Profile updated')).toBeVisible();
});

test('an ended session sends the user back to sign-in with a notice', async ({ page, context }) => {
  await signIn(page, EDITOR.email, EDITOR.password);
  await page.goto('/settings/profile');
  await expect(page.getByRole('combobox', { name: 'Timezone' })).toHaveValue(/^Berlin \(GMT/);

  // Simulate the server-side session disappearing (expiry, revocation, sign-out elsewhere).
  await context.clearCookies();
  await page.getByLabel('Name').fill('Eli E.');
  await page.getByRole('button', { name: 'Save profile' }).click();

  await expect(page.getByRole('heading', { level: 1, name: 'Sign in to Aivanta' })).toBeVisible();
  await expect(page.getByText('Your session has ended. Sign in again to continue.')).toBeVisible();
  expect(new URL(page.url()).searchParams.get('returnTo')).toBe('/settings/profile');

  // Signing in returns to where the user was.
  await page.getByLabel('Email').fill(EDITOR.email);
  await page.getByLabel('Password').fill(EDITOR.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/settings\/profile$/);
});

test.describe('provider connections (P4-10)', () => {
  const OPENAI_KEY = 'sk-e2e-never-shown-again-7Q9Z';

  test('an editor connects the mock provider, tests it and edits it', async ({ page }) => {
    await signIn(page, EDITOR.email, EDITOR.password);
    await page.goto('/providers');
    await expect(page.getByText('No providers connected')).toBeVisible();

    await page.getByRole('button', { name: 'Connect provider' }).click();
    const dialog = page.getByRole('dialog', { name: 'Connect an AI provider' });
    await dialog.getByRole('combobox', { name: 'Provider' }).click();
    await page.getByRole('option', { name: 'Mock (testing)' }).click();
    await expect(dialog.getByLabel('API key')).toHaveCount(0);
    await dialog.getByLabel('Connection name').fill('Demo mock');
    await dialog.getByLabel('Default model').fill('mock-echo');
    await dialog.getByRole('button', { name: 'Connect' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const row = page.getByRole('row', { name: /Demo mock/ });
    await expect(row).toContainText('Not tested');

    await row.getByRole('button', { name: 'Test Demo mock' }).click();
    await expect(page.getByText('Demo mock: Connection works')).toBeVisible();
    await expect(row).toContainText('Connected');

    await row.getByRole('button', { name: 'Edit Demo mock' }).click();
    const edit = page.getByRole('dialog', { name: 'Edit Demo mock' });
    // Models come from the provider's model listing.
    await expect(edit.getByText(/5 models available/)).toBeVisible();
    await edit.getByLabel('Temperature').fill('0.4');
    await edit.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Saved "Demo mock"')).toBeVisible();
    await edit.getByRole('button', { name: 'Test now' }).click();
    await expect(edit.getByRole('status').getByText('Connection works')).toBeVisible();
  });

  test('API keys are encrypted, masked and never returned', async ({ page }) => {
    await signIn(page, EDITOR.email, EDITOR.password);
    await page.goto('/providers');
    await page.getByRole('button', { name: 'Connect provider' }).click();
    const dialog = page.getByRole('dialog', { name: 'Connect an AI provider' });
    await dialog.getByLabel('Connection name').fill('OpenAI e2e');
    await dialog.getByLabel('API key').fill(OPENAI_KEY);
    await dialog.getByRole('button', { name: 'Connect' }).click();
    // Saved without calling OpenAI: tests never reach a real provider.
    const row = page.getByRole('row', { name: /OpenAI e2e/ });
    await expect(row).toContainText('Not tested');
    await expect(page.locator('body')).not.toContainText(OPENAI_KEY);

    const list = await page.request.get(`${LIVE_API_URL}/api/providers`);
    expect(list.status()).toBe(200);
    const text = await list.text();
    expect(text).not.toContain(OPENAI_KEY);
    expect(text).toContain('sk-…7Q9Z');
  });

  test.describe(() => {
    // The rejected save answers 400, which the browser logs as a failed request.
    test.use({ allowedConsoleError: failedRequest(400, 401, 403, 404) });

    test('private endpoints need the admin setting', async ({ page }) => {
      await signIn(page, EDITOR.email, EDITOR.password);
      await page.goto('/providers');
      await page.getByRole('button', { name: 'Connect provider' }).click();
      const dialog = page.getByRole('dialog', { name: 'Connect an AI provider' });
      await dialog.getByRole('combobox', { name: 'Provider' }).click();
      await page.getByRole('option', { name: 'OpenAI-compatible' }).click();
      await dialog.getByLabel('Connection name').fill('Local server');
      await dialog.getByLabel('Base URL').fill('http://127.0.0.1:11434/v1');
      await dialog.getByRole('button', { name: 'Connect' }).click();
      await expect(dialog.getByText(/private or loopback address/)).toBeVisible();
      // Editors cannot change the setting (it is not shown to them).
      await expect(page.getByText('Private network endpoints')).toHaveCount(0);
    });
  });

  test('the admin allows private endpoints and maintains pricing', async ({ page }) => {
    await signIn(page, ADMIN.email, ADMIN.password);
    await page.goto('/providers');
    const toggle = page.getByRole('switch', { name: 'Allow private and loopback addresses' });
    await toggle.click();
    await expect(page.getByText('Private network endpoints allowed')).toBeVisible();
    await expect(toggle).toBeChecked();

    await page.goto('/settings/pricing');
    await expect(page.getByLabel('Model for entry 1')).toHaveValue('mock-*');
    await page.getByRole('button', { name: 'Add price' }).click();
    await page.getByLabel('Model for entry 2').fill('gpt-e2e*');
    await page.getByLabel(/Input price for entry 2,/).fill('1.5');
    await page.getByLabel(/Output price for entry 2,/).fill('6');
    await page.getByRole('button', { name: 'Save pricing' }).click();
    await expect(page.getByText('Pricing saved')).toBeVisible();
    await page.reload();
    await expect(page.getByLabel('Model for entry 2')).toHaveValue('gpt-e2e*');
  });
});

test.describe('prompt management (P5-12)', () => {
  test('create a prompt, run it in the playground, save, compare and restore versions', async ({ page }) => {
    await signIn(page, EDITOR.email, EDITOR.password);
    await page.goto('/prompts/new');
    await expect(page.getByRole('heading', { level: 1, name: 'New prompt' })).toBeVisible();
    const details = page.locator('[data-slot="card"]', { has: page.getByText('Details', { exact: true }) });
    await details.getByLabel('Name').fill('Live digest');
    await details.getByLabel('Tags').fill('daily, e2e');
    // The default template uses {{ audience }} and {{ input }}; both are detected as variables.
    await expect(page.getByRole('list', { name: 'Variable definitions' })).toContainText('audience');
    await page.getByRole('combobox', { name: 'Provider connection' }).click();
    await page.getByRole('option', { name: /^Demo mock/ }).click();
    await page.getByLabel('Model', { exact: true }).fill('mock-echo');

    await page.getByRole('button', { name: 'Save version' }).click();
    const saveDialog = page.getByRole('dialog', { name: 'Save version 1' });
    await saveDialog.getByLabel('Change note (optional)').fill('First draft');
    await saveDialog.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Live digest' })).toBeVisible();
    await expect(page).toHaveURL(/\/prompts\/[a-f0-9]{24}$/);

    // Playground on the Mock provider: output, tokens, cost estimate, history.
    await page.getByRole('tab', { name: 'Playground' }).click();
    await page.getByLabel('input *').fill('Markets rallied today.');
    await page.getByRole('button', { name: 'Preview' }).click();
    await expect(page.getByLabel('Rendered prompt')).toContainText('Markets rallied today.');
    await page.getByRole('button', { name: 'Run' }).click();
    const result = page.getByLabel('Run result');
    await expect(result).toContainText('Tokens in / out');
    await expect(result).toContainText('≈ $');
    await expect(page.getByText('Mock response:', { exact: false })).toBeVisible();
    await expect(
      page.getByRole('list', { name: 'Recent playground runs' }).getByRole('listitem'),
    ).toHaveCount(1);

    // A second version.
    await page.getByRole('tab', { name: 'Editor' }).click();
    await details.getByLabel('Description').fill('Morning summary for the team');
    await page.getByRole('button', { name: 'Save version' }).click();
    const second = page.getByRole('dialog', { name: 'Save version 2' });
    await second.getByLabel('Change note (optional)').fill('Added a description');
    await second.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Saved version 2')).toBeVisible();

    // Diff v1 → v2, then restore v1 as v3.
    await page.getByRole('tab', { name: /Versions/ }).click();
    const diff = page.getByLabel('Changes from version 1 to version 2');
    await expect(diff.getByRole('heading', { name: 'Description' })).toBeVisible();
    await expect(diff).toContainText('Morning summary for the team');
    await page.getByRole('button', { name: 'Restore version 1' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Restore' }).click();
    await expect(page.getByText('Restored version 1 as version 3')).toBeVisible();
    await expect(page.getByRole('list', { name: 'Version history' })).toContainText('Restored from v1');
    await page.getByRole('tab', { name: 'Editor' }).click();
    await expect(details.getByLabel('Description')).toHaveValue('');
  });
});

test.describe('trigger management (P6-12)', () => {
  /** Walk the wizard from the "What" step to creation; `fill` sets the inputs step. */
  async function finishWizard(page: Page, name: string, fill: (page: Page) => Promise<void>) {
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('combobox', { name: 'Prompt' }).click();
    await page.getByRole('option', { name: 'Live digest' }).click();
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByRole('heading', { level: 2, name: 'Details' })).toBeVisible();
    await fill(page);
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByRole('heading', { level: 2, name: 'Extras' })).toBeVisible();
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('textbox', { name: 'Name' }).fill(name);
    await page.getByRole('button', { name: 'Create trigger' }).click();
    await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
    await expect(page).toHaveURL(/\/triggers\/[a-f0-9]{24}$/);
  }

  async function mapInput(page: Page, variable: string, how: 'Fixed value' | 'Template', text: string) {
    await page.getByRole('combobox', { name: `How ${variable} is filled` }).click();
    await page.getByRole('option', { name: how }).click();
    await page
      .getByRole('textbox', {
        name: how === 'Template' ? `Template for ${variable}` : `Value of ${variable}`,
      })
      .fill(text);
  }

  test('a schedule trigger shows its next runs in the chosen timezone', async ({ page }) => {
    await signIn(page, EDITOR.email, EDITOR.password);
    await page.goto('/triggers/new');
    await page.getByRole('radio', { name: /Again and again/ }).check();
    await page.getByRole('combobox', { name: 'Timezone' }).fill('America/New_York');
    await page.getByRole('combobox', { name: 'Timezone' }).press('Enter');
    await expect(page.getByTestId('schedule-description')).toHaveText('Weekdays at 09:00 (America/New_York)');
    await expect(page.getByRole('list', { name: 'Next run times' }).getByRole('listitem')).toHaveCount(10);
    await finishWizard(page, 'Weekday digest', async (p) => {
      await mapInput(p, 'audience', 'Fixed value', 'the morning team');
      await mapInput(p, 'input', 'Template', 'News as of {{ trigger.firedAt }}');
    });
    await expect(page.getByText('Weekdays at 09:00 (America/New_York)')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Live digest' })).toBeVisible();
  });

  test('a signed webhook trigger accepts signed requests once per Idempotency-Key', async ({ page }) => {
    await signIn(page, EDITOR.email, EDITOR.password);
    await page.goto('/triggers/new');
    await page.getByRole('radio', { name: /When a web address is called/ }).check();
    await page.getByRole('switch', { name: /Only accept signed requests/ }).click();
    await finishWizard(page, 'Inbound tickets', async (p) => {
      await mapInput(p, 'audience', 'Fixed value', 'support');
      await mapInput(p, 'input', 'Template', '{{ payload.subject }}');
    });
    await page.getByRole('tab', { name: 'Webhook' }).click();
    const url = (await page.getByLabel('Webhook URL', { exact: true }).textContent()) ?? '';
    expect(url.startsWith(`${LIVE_API_URL}/hooks/`)).toBe(true);
    await expect(page.getByLabel('Example request')).toContainText('X-TriggerX-Signature');
    await page.getByRole('button', { name: 'Show secret' }).click();
    const secretBox = page.getByLabel('Signing secret', { exact: true });
    await expect(secretBox).toContainText('whsec_');
    const secret = (await secretBox.textContent()) ?? '';

    const body = JSON.stringify({ subject: 'Printer on fire' });
    const unsigned = await page.request.post(url, {
      data: body,
      headers: { 'Content-Type': 'application/json' },
    });
    expect(unsigned.status()).toBe(401);
    const ts = Math.floor(Date.now() / 1000);
    const signed = {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'ticket-42',
      'X-TriggerX-Timestamp': String(ts),
      'X-TriggerX-Signature': `sha256=${createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex')}`,
    };
    const first = await page.request.post(url, { data: body, headers: signed });
    expect(first.status()).toBe(202);
    const again = await page.request.post(url, { data: body, headers: signed });
    const [a, b] = [(await first.json()) as { runId: string }, (await again.json()) as unknown];
    // The duplicate answer reports the run's current status: the worker may already have started
    // (or finished) it by the time the second request arrives.
    expect(b).toEqual({
      runId: a.runId,
      status: expect.stringMatching(/^(queued|running|succeeded)$/),
      duplicate: true,
    });

    await page.getByRole('tab', { name: 'Runs' }).click();
    await expect(page.getByRole('row', { name: new RegExp(a.runId) })).toContainText('Web address');
    await page.getByRole('link', { name: a.runId }).click();
    await page.getByRole('tab', { name: 'Input' }).click();
    await expect(page.getByLabel('Run input', { exact: true })).toContainText('Printer on fire');
  });

  test('a manual trigger runs now with input overrides', async ({ page }) => {
    await signIn(page, EDITOR.email, EDITOR.password);
    await page.goto('/triggers/new');
    await page.getByRole('radio', { name: /Only when I press Run/ }).check();
    await finishWizard(page, 'Release notes', async () => undefined);
    await page.getByRole('button', { name: 'Run now' }).click();
    const dialog = page.getByRole('dialog', { name: 'Run Release notes now' });
    await dialog.getByRole('textbox', { name: /^input/ }).fill('v2.4: faster exports');
    await dialog.getByRole('textbox', { name: /^audience/ }).fill('customers');
    await dialog.getByRole('button', { name: 'Run now' }).click();
    await expect(page.getByText('Run queued')).toBeVisible();
    await page.getByRole('tab', { name: 'Runs' }).click();
    // The live stack's worker executes it (Phase 8).
    await expect(page.getByRole('row').filter({ hasText: 'Run now' })).toContainText('Succeeded', {
      timeout: 20_000,
    });
  });

  // Regression: a trigger's last run stayed "Queued" after the run finished, until a reload.
  test("the Triggers list follows a run's status without reloading", async ({ page, context }) => {
    await signIn(page, EDITOR.email, EDITOR.password);
    await page.goto('/triggers/new');
    await page.getByRole('radio', { name: /Only when I press Run/ }).check();
    await finishWizard(page, 'Live list status', async () => undefined);
    const triggerUrl = page.url();

    await page.goto('/triggers');
    await page.getByPlaceholder('Search triggers').fill('Live list status');
    const row = page.getByRole('row').filter({ hasText: 'Live list status' });
    await expect(row).toContainText('Never');

    // Started from another tab; this one is never reloaded.
    const other = await context.newPage();
    await other.goto(triggerUrl);
    await other.getByRole('button', { name: 'Run now' }).click();
    const dialog = other.getByRole('dialog', { name: 'Run Live list status now' });
    await dialog.getByRole('textbox', { name: /^input/ }).fill('status check');
    await dialog.getByRole('textbox', { name: /^audience/ }).fill('ops');
    await dialog.getByRole('button', { name: 'Run now' }).click();
    await expect(other.getByText('Run queued')).toBeVisible();
    await other.close();

    await expect(row).toContainText('Succeeded', { timeout: 25_000 });
  });

  test('an event trigger follows another trigger', async ({ page }) => {
    await signIn(page, EDITOR.email, EDITOR.password);
    await page.goto('/triggers/new');
    await page.getByRole('radio', { name: /After another trigger/ }).check();
    await page.getByRole('combobox', { name: 'After this trigger' }).click();
    await page.getByRole('option', { name: 'Weekday digest' }).click();
    await finishWizard(page, 'Digest follow-up', async (p) => {
      await mapInput(p, 'audience', 'Fixed value', 'leads');
      await mapInput(p, 'input', 'Template', '{{ upstream.output }}');
    });
    await expect(page.getByText('After "Weekday digest" succeeds')).toBeVisible();
  });

  // P7-12: the live stack runs a real worker; its scheduler fires this schedule every 5 seconds.
  test('the scheduler fires a schedule, lists it as upcoming, and stops when paused', async ({ page }) => {
    await signIn(page, EDITOR.email, EDITOR.password);
    await page.goto('/triggers/new');
    await page.getByRole('radio', { name: /Custom/ }).check();
    await page.getByRole('textbox', { name: 'Cron expression' }).fill('*/5 * * * * *');
    await page.getByRole('combobox', { name: 'Timezone' }).fill('UTC');
    await page.getByRole('combobox', { name: 'Timezone' }).press('Enter');
    await expect(page.getByTestId('schedule-description')).toHaveText('Every 5 seconds (UTC)');
    await finishWizard(page, 'Every five seconds', async (p) => {
      await mapInput(p, 'audience', 'Fixed value', 'ops');
      await mapInput(p, 'input', 'Template', 'Tick at {{ trigger.firedAt }}');
    });
    const url = page.url();

    await page.getByRole('tab', { name: 'Runs' }).click();
    const scheduled = page.getByRole('row').filter({ hasText: 'Schedule' });
    await expect(scheduled.first()).toBeVisible({ timeout: 25_000 });

    await page.goto('/triggers/upcoming');
    await expect(page.getByText('Scheduler running')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Every five seconds' }).first()).toBeVisible();

    await page.goto(url);
    await page.getByRole('button', { name: 'Pause' }).click();
    await expect(page.getByText('Schedule paused')).toBeVisible();
    await expect(page.getByText('Paused', { exact: true })).toBeVisible();
  });

  test.describe(() => {
    // Deleting a trigger that others depend on answers 409, which the browser logs.
    test.use({ allowedConsoleError: failedRequest(401, 403, 404, 409) });

    test('triggers turn off from the list, and dependents block deletion', async ({ page }) => {
      await signIn(page, EDITOR.email, EDITOR.password);
      await page.goto('/triggers');
      const row = page.getByRole('row', { name: /Weekday digest/ });
      await row.getByRole('switch', { name: 'Weekday digest is on' }).click();
      await expect(page.getByText('Weekday digest turned off')).toBeVisible();
      await expect(row.getByRole('switch', { name: 'Weekday digest is off' })).not.toBeChecked();

      await row.getByRole('link', { name: 'Weekday digest' }).click();
      await page.getByRole('button', { name: 'Delete Weekday digest' }).click();
      await page.getByRole('alertdialog').getByRole('button', { name: 'Delete trigger' }).click();
      await expect(page.getByText(/Other triggers depend on this one: Digest follow-up/)).toBeVisible();
    });
  });
});

test.describe('execution (P8-11, P8-12)', () => {
  test('a run executes on the worker and its page updates without a reload', async ({ page }) => {
    await signIn(page, EDITOR.email, EDITOR.password);
    await page.goto('/triggers');
    await page.getByRole('link', { name: 'Release notes' }).click();
    await page.getByRole('button', { name: 'Run now' }).click();
    const dialog = page.getByRole('dialog', { name: 'Run Release notes now' });
    await dialog.getByRole('textbox', { name: /^input/ }).fill('live engine check');
    await dialog.getByRole('textbox', { name: /^audience/ }).fill('ops');
    await dialog.getByRole('button', { name: 'Run now' }).click();
    await page.getByRole('button', { name: 'Open run' }).click();
    await expect(page).toHaveURL(/\/runs\/[a-f0-9]{24}$/);

    // Server-sent events move the page from queued/running to succeeded; nothing reloads it.
    let reloads = 0;
    page.on('framenavigated', () => (reloads += 1));
    await expect(page.getByText('Succeeded', { exact: true }).first()).toBeVisible({ timeout: 20_000 });
    expect(reloads).toBe(0);
    await expect(page.getByLabel('Run output')).toContainText('Mock response:');
    await expect(page.getByLabel('Run output')).toContainText('live engine check');
    await page.getByRole('tab', { name: /Attempts/ }).click();
    await expect(page.getByRole('row').nth(1)).toContainText('Succeeded');
    await expect(page.getByText(/can happen more than once/)).toBeVisible();
    await page.getByRole('tab', { name: 'Logs' }).click();
    await expect(page.getByText('Run succeeded')).toBeVisible();

    // Run it again: a new run with the same input.
    await page.getByRole('button', { name: 'Run again' }).click();
    await expect(page.getByText('Run queued again')).toBeVisible();
    await expect(page.getByText('Succeeded', { exact: true }).first()).toBeVisible({ timeout: 20_000 });
  });
});

test.describe('browser automation (P9-07…P9-12)', () => {
  // The local fixture website started by the live stack; no external site is ever opened.
  const site = () => process.env.E2E_FIXTURE_SITE_URL as string;

  async function addStep(page: Page, type: string) {
    await page.getByRole('combobox', { name: 'Step type' }).click();
    await page.getByRole('option', { name: type, exact: true }).click();
    await page.getByRole('button', { name: /Add step/ }).click();
  }

  test('an admin allows the local test site and an editor stores a secret', async ({ page }) => {
    await signIn(page, ADMIN.email, ADMIN.password);
    await page.goto('/settings/network');
    await page.getByLabel('Private hosts browser tasks may open').fill('127.0.0.1');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Network settings saved')).toBeVisible();
    await signOut(page);

    await signIn(page, EDITOR.email, EDITOR.password);
    await page.goto('/settings/secrets');
    await page.getByLabel('Name').fill('SITE_PASSWORD');
    await page.getByLabel('Value').fill('correct-horse');
    await page.getByRole('button', { name: 'Add secret' }).click();
    await expect(page.getByText('SITE_PASSWORD', { exact: true })).toBeVisible();
    await expect(page.getByText('correct-horse')).toHaveCount(0);
  });

  test('a task built in the editor signs in with the secret, reads data and saves a screenshot', async ({
    page,
  }) => {
    await signIn(page, EDITOR.email, EDITOR.password);
    await page.goto('/browser-tasks/new');
    await page.getByRole('textbox', { name: 'Name' }).fill('Account balance');
    await page.getByRole('textbox', { name: 'Start page' }).fill(`${site()}/login`);
    await addStep(page, 'Type into a field');
    await page.getByRole('textbox', { name: 'Selector' }).fill('#username');
    await page.getByRole('textbox', { name: 'Text' }).fill('demo');
    await addStep(page, 'Type into a field');
    await page.getByRole('textbox', { name: 'Selector' }).fill('#password');
    await page.getByRole('textbox', { name: 'Text' }).fill('{{ secrets.SITE_PASSWORD }}');
    await addStep(page, 'Click');
    await page.getByRole('textbox', { name: 'Selector' }).fill('button[type=submit]');
    await addStep(page, 'Read data');
    await page.getByRole('textbox', { name: 'Selector' }).fill('#welcome');
    await page.getByRole('textbox', { name: 'Save as' }).fill('welcome');
    await addStep(page, 'Take a screenshot');
    await page.getByRole('button', { name: 'Create task' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Account balance' })).toBeVisible();

    await page.getByRole('button', { name: 'Test run' }).click();
    await expect(page).toHaveURL(/\/runs\/[a-f0-9]{24}$/);
    await expect(page.getByText('Succeeded', { exact: true }).first()).toBeVisible({ timeout: 60_000 });
    const steps = page.getByRole('list', { name: 'Steps' }).getByRole('listitem');
    // A new task starts with a screenshot of the start page, then the five steps added above.
    await expect(steps).toHaveCount(6);
    await expect(page.getByText('succeeded', { exact: true })).toHaveCount(6);
    // The screenshot is served by the API to the signed-in user, and actually loads.
    const image = page.getByRole('img', { name: 'Screenshot of step 6' });
    await expect(image).toBeVisible();
    await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    await page.getByRole('tab', { name: 'Output' }).click();
    await expect(page.getByLabel('Run output', { exact: true })).toContainText('Welcome back, demo');
    // The secret value appears nowhere on the run page.
    for (const tab of ['Steps', 'Output', 'Input', 'Logs']) {
      await page.getByRole('tab', { name: tab }).click();
      await expect(page.getByText(/correct-horse/)).toHaveCount(0);
    }
  });

  test('a trigger runs the browser task', async ({ page }) => {
    await signIn(page, EDITOR.email, EDITOR.password);
    await page.goto('/triggers/new');
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('radio', { name: /A browser task/ }).check();
    await page.getByRole('combobox', { name: 'Browser task' }).click();
    await page.getByRole('option', { name: 'Account balance' }).click();
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('textbox', { name: 'Name' }).fill('Balance on demand');
    await page.getByRole('button', { name: 'Create trigger' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Balance on demand' })).toBeVisible();
    await page.getByRole('button', { name: 'Run now' }).click();
    await page
      .getByRole('dialog', { name: 'Run Balance on demand now' })
      .getByRole('button', { name: 'Run now' })
      .click();
    await page.getByRole('tab', { name: 'Runs' }).click();
    await expect(page.getByRole('row').filter({ hasText: 'Run now' })).toContainText('Succeeded', {
      timeout: 60_000,
    });
  });

  test('a redirect to the cloud metadata address is blocked (SSRF guard)', async ({ page }) => {
    await signIn(page, EDITOR.email, EDITOR.password);
    await page.goto('/browser-tasks/new');
    await page.getByRole('textbox', { name: 'Name' }).fill('Sneaky redirect');
    await page.getByRole('textbox', { name: 'Start page' }).fill(`${site()}/to-metadata`);
    await page.getByRole('button', { name: 'Create task' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Sneaky redirect' })).toBeVisible();
    await page.getByRole('button', { name: 'Test run' }).click();
    await expect(page.getByText('Failed', { exact: true }).first()).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText(/169\.254\.169\.254/).first()).toBeVisible();
  });
});

test.describe('workflows (P10-08, P10-09, P10-12)', () => {
  /** Drag from a node's exit to another node's entry on the canvas. */
  async function connect(page: Page, from: string, to: string) {
    const source = page.locator(`[data-node-id="${from}"] [data-exit="next"]`);
    const target = page.locator(`[data-node-id="${to}"] .react-flow__handle-top`);
    await source.dragTo(target);
  }

  test('build a workflow on the canvas, run it, and see each step and the output', async ({ page }) => {
    await signIn(page, EDITOR.email, EDITOR.password);
    await page.goto('/workflows/new');
    await expect(page.getByRole('heading', { level: 1, name: 'New workflow' })).toBeVisible();
    const settings = page.getByRole('region', { name: 'Workflow settings' });
    await settings.getByRole('textbox', { name: 'Name' }).fill('Greeting flow');

    const palette = page.getByRole('list', { name: 'Step types' });
    await palette.getByRole('button', { name: 'Transform' }).click();
    const step = page.getByRole('region', { name: 'Step settings' });
    await step.getByRole('textbox', { name: 'Template' }).fill('Hello {{ input.name }}');
    await palette.getByRole('button', { name: 'Prompt' }).click();
    await step.getByRole('combobox', { name: 'Prompt' }).click();
    await page.getByRole('option', { name: 'Live digest' }).click();
    await step.getByRole('textbox', { name: /^Input: input/ }).fill('{{ steps.transform_1.output }}');
    await step.getByRole('textbox', { name: /^Input: audience/ }).fill('ops');
    await palette.getByRole('button', { name: 'End' }).click();
    await step.getByRole('textbox', { name: 'Output' }).fill('{{ steps.prompt_1.output }}');
    await page.getByRole('button', { name: 'Fit View' }).click();

    await connect(page, 'start', 'transform_1');
    await connect(page, 'transform_1', 'prompt_1');
    await connect(page, 'prompt_1', 'end_1');
    await expect(page.getByText('No problems found')).toBeVisible();
    await page.getByRole('button', { name: 'Create workflow' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Greeting flow' })).toBeVisible();
    await expect(page).toHaveURL(/\/workflows\/[a-f0-9]{24}$/);

    await page.getByRole('button', { name: 'Test run' }).click();
    const dialog = page.getByRole('dialog', { name: 'Test run' });
    await dialog.getByRole('textbox', { name: 'Sample input (JSON)' }).fill('{"name": "Ada"}');
    await dialog.getByRole('button', { name: 'Run' }).click();
    await expect(page).toHaveURL(/\/runs\/[a-f0-9]{24}$/);
    await expect(page.getByText('Succeeded', { exact: true }).first()).toBeVisible({ timeout: 30_000 });

    // The graph overlay: every step succeeded, and a step shows what it received and returned.
    for (const id of ['start', 'transform_1', 'prompt_1', 'end_1']) {
      await expect(page.locator(`[data-node-id="${id}"]`)).toContainText('Succeeded');
    }
    await page.locator('[data-node-id="transform_1"]').click();
    await expect(page.getByRole('region', { name: 'Step details' })).toContainText('Hello Ada');
    await page.getByRole('tab', { name: 'Output' }).click();
    await expect(page.getByLabel('Run output', { exact: true })).toContainText('Hello Ada');
    await expect(page.getByLabel('Run output', { exact: true })).toContainText('Mock response:');
  });
});

test.describe('monitoring and security (P11)', () => {
  test('the monitoring page shows this stack: runs, cost, the worker and the scheduler', async ({ page }) => {
    await signIn(page, ADMIN.email, ADMIN.password);
    await page.goto('/monitoring?range=24h');
    const metrics = page.getByRole('region', { name: /Key metrics for the last 24 hours/ });
    await expect(metrics).toBeVisible();
    await expect(page.getByRole('img', { name: /Stacked bar chart of runs by status/ })).toBeVisible();
    const workers = page.getByRole('table', { name: 'Workers' });
    await expect(workers.getByRole('row', { name: /e2e-worker/ })).toContainText('online');
    await expect(page.getByText('Ticking')).toBeVisible();
  });

  test('an alert rule fires on the worker and lands in the notification bell', async ({ page }) => {
    test.setTimeout(120_000);
    await signIn(page, ADMIN.email, ADMIN.password);
    await page.goto('/alerts');
    await page.getByRole('button', { name: 'New alert' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Name').fill('Any failure');
    await dialog.getByLabel('Watch for').click();
    await page.getByRole('option', { name: 'Failure rate' }).click();
    await dialog.getByLabel('Failure rate').fill('1');
    await dialog.getByLabel('At least').fill('1');
    await dialog.getByRole('button', { name: 'Create alert' }).click();
    await expect(page.getByRole('heading', { name: 'Any failure' })).toBeVisible();
    // Earlier journeys left failed runs, so the next evaluation (every 5 s here) fires the alert.
    await expect(async () => {
      await page.reload();
      await expect(page.getByText('Firing', { exact: true })).toBeVisible({ timeout: 2_000 });
      await expect(page.getByRole('button', { name: /Notifications, \d+ unread/ })).toBeVisible({
        timeout: 2_000,
      });
    }).toPass({ timeout: 60_000, intervals: [2_000] });
    await page.getByRole('button', { name: /Notifications/ }).click();
    await expect(page.getByRole('dialog').getByText('Alert: Any failure')).toBeVisible();
    await page.getByRole('button', { name: 'Mark all read' }).click();
    await expect(page.getByRole('button', { name: 'Notifications', exact: true })).toBeVisible();
  });

  test('the audit log filters events and exports them as CSV', async ({ page }) => {
    await signIn(page, ADMIN.email, ADMIN.password);
    await page.goto('/settings/audit');
    await page.getByLabel('Action').click();
    await page.getByRole('option', { name: 'Sign-ins' }).click();
    await expect(page).toHaveURL(/action=user\.login/);
    await expect(page.getByRole('cell', { name: /user\.login/ }).first()).toBeVisible();
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export CSV' }).click();
    const download = await downloadPromise;
    const csv = await readFile(await download.path(), 'utf8');
    const lines = csv.trim().split('\r\n');
    expect(lines[0]).toBe('time,actor_email,actor_name,action,outcome,resource,resource_id,ip,details');
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.slice(1).every((line) => line.includes('user.login'))).toBe(true);
  });

  test('a personal API token works as a bearer token until it is revoked', async ({ page, request }) => {
    await signIn(page, EDITOR.email, EDITOR.password);
    await page.goto('/settings/api-tokens');
    await page.getByRole('button', { name: 'Create token' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Name').fill('Journey script');
    await dialog.getByRole('button', { name: 'Create token' }).click();
    const token = await dialog.getByLabel('New API token').inputValue();
    expect(token).toMatch(/^tx_pat_/);
    await dialog.getByRole('button', { name: 'Done' }).click();

    const headers = { authorization: `Bearer ${token}` };
    expect((await request.get(`${LIVE_API_URL}/api/runs`, { headers })).status()).toBe(200);
    // A read-only token: writes are refused.
    const write = await request.post(`${LIVE_API_URL}/api/prompts`, { headers, data: { name: 'x' } });
    expect(write.status()).toBe(403);

    const row = page.getByRole('listitem').filter({ hasText: 'Journey script' });
    await row.getByRole('button', { name: 'Revoke' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Revoke token' }).click();
    await expect(row.getByText('Revoked', { exact: true })).toBeVisible();
    expect((await request.get(`${LIVE_API_URL}/api/runs`, { headers })).status()).toBe(401);
  });

  test.describe('two-factor sign-in', () => {
    // The journey types a wrong code on purpose; the API answers it with 400.
    test.use({ allowedConsoleError: failedRequest(400, 401, 403, 404) });

    test('two-factor sign-in: set up with an authenticator code, then asked for at sign-in', async ({
      page,
    }) => {
      await signIn(page, EDITOR.email, EDITOR.password);
      await page.goto('/settings/security');
      await expect(page.getByText('This device')).toBeVisible();
      await page.getByRole('button', { name: 'Set up two-factor sign-in' }).click();
      const secret = ((await page.getByLabel('Setup key', { exact: true }).textContent()) ?? '').replace(
        /\s/g,
        '',
      );
      expect(secret).toMatch(/^[A-Z2-7]{32}$/);
      await page
        .getByLabel('Enter the 6-digit code it shows')
        .fill(totpCode(secret, totpCounter(new Date())));
      await page.getByRole('button', { name: 'Turn on' }).click();
      const codes = page.getByRole('region', { name: 'Recovery codes' });
      await expect(codes.getByRole('listitem')).toHaveCount(10);
      await codes.getByRole('button', { name: 'I saved them' }).click();
      await expect(page.getByText(/10 recovery codes left/)).toBeVisible();

      await signOut(page);
      await page.getByLabel('Email').fill(EDITOR.email);
      await page.getByLabel('Password').fill(EDITOR.password);
      await page.getByRole('button', { name: 'Sign in' }).click();
      await page.getByLabel('Code from your authenticator app').fill('000000');
      await page.getByRole('button', { name: 'Continue' }).click();
      await expect(page.getByRole('alert')).toHaveText('That code is not valid');
      // The next time step is accepted too (clock drift) and is newer than the one used at setup.
      await page
        .getByLabel('Code from your authenticator app')
        .fill(totpCode(secret, totpCounter(new Date()) + 1));
      await page.getByRole('button', { name: 'Continue' }).click();
      await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
    });
  });
});
