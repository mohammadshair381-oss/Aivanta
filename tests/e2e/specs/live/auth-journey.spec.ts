// P3-14 end-to-end journey against the real stack (API + MongoDB + live web build).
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
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in to TriggerX' })).toBeVisible();
}

test('protected pages send anonymous visitors to sign-in', async ({ page }) => {
  await page.goto('/settings/profile');
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in to TriggerX' })).toBeVisible();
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
  await page.getByLabel('Timezone').fill('Europe/Berlin');
  await page.getByRole('button', { name: 'Save profile' }).click();
  await expect(page.getByText('Profile updated')).toBeVisible();
});

test('an ended session sends the user back to sign-in with a notice', async ({ page, context }) => {
  await signIn(page, EDITOR.email, EDITOR.password);
  await page.goto('/settings/profile');
  await expect(page.getByLabel('Timezone')).toHaveValue('Europe/Berlin');

  // Simulate the server-side session disappearing (expiry, revocation, sign-out elsewhere).
  await context.clearCookies();
  await page.getByLabel('Name').fill('Eli E.');
  await page.getByRole('button', { name: 'Save profile' }).click();

  await expect(page.getByRole('heading', { level: 1, name: 'Sign in to TriggerX' })).toBeVisible();
  await expect(page.getByText('Your session has ended. Sign in again to continue.')).toBeVisible();
  expect(new URL(page.url()).searchParams.get('returnTo')).toBe('/settings/profile');

  // Signing in returns to where the user was.
  await page.getByLabel('Email').fill(EDITOR.email);
  await page.getByLabel('Password').fill(EDITOR.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/settings\/profile$/);
});
