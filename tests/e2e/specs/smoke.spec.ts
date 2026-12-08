import { expect, open, test } from '../support/fixtures';
import { ROUTES } from '../support/routes';

test.describe('every route renders without console errors', () => {
  for (const route of ROUTES) {
    test(`${route.name} (${route.path})`, async ({ page }) => {
      await open(page, route.path, route.heading);
      await expect(page).toHaveTitle(/Aivanta/);
    });
  }
});

test('desktop sidebar navigates between sections and marks the active page', async ({ page, isMobile }) => {
  test.skip(isMobile, 'covered by the mobile navigation test');
  await open(page, '/', 'Dashboard');
  const nav = page.getByRole('navigation', { name: 'Primary' });
  for (const [label, heading] of [
    ['Runs', 'Runs'],
    ['Automations', 'Automations'],
    ['Triggers', 'Triggers'],
    ['Prompts', 'Prompts'],
    ['Workflows', 'Workflows'],
    ['Browser tasks', 'Browser tasks'],
    ['Providers', 'Providers'],
    ['Monitoring', 'Monitoring'],
    ['Settings', 'Settings'],
    ['Dashboard', 'Dashboard'],
  ] as const) {
    await nav.getByRole('link', { name: label }).click();
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
    await expect(nav.getByRole('link', { name: label })).toHaveAttribute('aria-current', 'page');
  }
});

test('mobile navigation opens as a drawer and closes after navigating', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'mobile only');
  await open(page, '/', 'Dashboard');
  await page.getByRole('button', { name: 'Toggle navigation' }).click();
  const drawer = page.getByRole('dialog');
  await drawer.getByRole('link', { name: 'Prompts' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Prompts' })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('breadcrumbs reflect nested routes and link back', async ({ page, isMobile }) => {
  test.skip(isMobile, 'intermediate crumbs are hidden on small screens');
  await open(page, '/runs/run_1000', 'Daily news digest');
  const crumbs = page.getByRole('navigation', { name: 'breadcrumb' });
  await expect(crumbs).toContainText('Run run_1000');
  await crumbs.getByRole('link', { name: 'Runs' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Runs' })).toBeVisible();
});

test('run quick-view drawer (desktop) or run link (mobile) leads to the detail tabs', async ({
  page,
  isMobile,
}) => {
  await open(page, '/runs', 'Runs');
  if (isMobile) {
    // The quick-view column is hidden on small screens; the run name links to the details.
    await page.getByRole('link', { name: 'Daily news digest' }).first().click();
  } else {
    await page
      .getByRole('button', { name: /Quick view of run/ })
      .first()
      .click();
    const drawer = page.getByRole('dialog');
    await expect(drawer.getByText('Status')).toBeVisible();
    await drawer.getByRole('link', { name: 'Open run details' }).click();
  }
  await expect(page.getByRole('tab', { name: 'Output' })).toBeVisible();
  await page.getByRole('tab', { name: 'Logs' }).click();
  await expect(page.getByRole('list', { name: 'Run logs' })).toBeVisible();
  await page.getByRole('tab', { name: 'Input' }).click();
  await expect(page.getByLabel('Run input', { exact: true })).toBeVisible();
});

test('connect provider form validates and adds a connection', async ({ page }) => {
  await open(page, '/providers', 'Providers');
  await page.getByRole('button', { name: 'Connect provider' }).click();
  const dialog = page.getByRole('dialog', { name: 'Connect an AI provider' });
  await dialog.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(dialog.getByText('Name is required')).toBeVisible();
  await expect(dialog.getByText('API key is required for this provider')).toBeVisible();

  await dialog.getByLabel('Connection name').fill('E2E Anthropic');
  await dialog.getByLabel('API key').fill('sk-ant-e2e-0000-1234');
  await dialog.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText('Connected "E2E Anthropic"')).toBeVisible();
  // Anchored: the actions cell's buttons ("Test E2E Anthropic", …) also contain the name.
  await expect(page.getByRole('cell', { name: /^E2E Anthropic/ })).toBeVisible();
});

test('sign in and sign out with the mock API', async ({ page }) => {
  await open(page, '/', 'Dashboard');
  await page.getByRole('button', { name: /Account menu/ }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in to Aivanta' })).toBeVisible();

  await page.getByLabel('Email').fill('eli@example.com');
  await page.getByLabel('Password').fill('any password works in mock mode');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
});
