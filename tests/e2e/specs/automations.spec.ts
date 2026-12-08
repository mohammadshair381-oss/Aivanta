// Publishing automations in the dashboard (mock API): set one up once, start it, and control it.
import { expect, open, test } from '../support/fixtures';

test('creates an automation with two posting times, starts it, then pauses, resumes and stops it', async ({
  page,
}) => {
  await open(page, '/automations/new', 'New automation');
  await page.getByLabel('Name').fill('Evening shop posts');
  await page.getByLabel('Content source').fill('Handmade leather wallets, made to order in Lahore.');

  // Two times a day; the second one only on Saturday and Sunday.
  await page.getByRole('button', { name: 'Add a time' }).click();
  const second = page.getByRole('listitem', { name: 'Time 2' });
  await second.getByLabel('Time', { exact: true }).fill('18:30');
  for (const day of ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']) {
    await second.getByRole('button', { name: day, exact: true }).click();
  }
  await second.getByRole('button', { name: 'Sat', exact: true }).click();
  await second.getByRole('button', { name: 'Sun', exact: true }).click();
  await page.getByRole('combobox', { name: 'Timezone' }).fill('Asia/Karachi');
  await page.getByRole('combobox', { name: 'Timezone' }).press('Enter');
  await expect(page.getByTestId('schedule-description')).toHaveText(
    'Weekdays at 09:00; Weekends at 18:30 (Asia/Karachi)',
  );

  await page.getByRole('combobox', { name: 'AI provider' }).click();
  await page.getByRole('option', { name: 'Anthropic' }).click();
  await page.getByRole('combobox', { name: 'Publish to' }).click();
  await page.getByRole('option', { name: /Shop Page/ }).click();
  await page.getByRole('button', { name: 'Save and start' }).click();

  await expect(page.getByRole('heading', { level: 1, name: 'Evening shop posts' })).toBeVisible();
  const header = page.locator('main');
  await expect(header.getByText('Active', { exact: true })).toBeVisible();
  await expect(page.getByText('Weekdays at 09:00; Weekends at 18:30')).toBeVisible();
  await expect(page.getByRole('list', { name: 'Upcoming posts' }).getByRole('listitem')).toHaveCount(5);
  await expect(page.getByText('No posts yet')).toBeVisible();

  await page.getByRole('button', { name: 'Pause' }).click();
  await expect(header.getByText('Paused', { exact: true }).first()).toBeVisible();
  await expect(page.getByRole('list', { name: 'Upcoming posts' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Resume' }).click();
  await expect(header.getByText('Active', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Stop' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Stop automation' }).click();
  await expect(header.getByText('Stopped', { exact: true }).first()).toBeVisible();
  // Stopped keeps everything and can be resumed.
  await expect(page.getByRole('button', { name: 'Resume' })).toBeVisible();
});

test('"Post now" adds a published post with its link and a manual group checklist', async ({ page }) => {
  await open(page, '/automations/aut_1', 'Daily shop posts');
  const history = page.getByRole('table', { name: 'Posts of Daily shop posts' });
  await expect(history.getByText('Cut by hand, one at a time')).toBeVisible();

  await page.getByRole('button', { name: 'Post now' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Post now' }).click();
  await history.getByRole('button', { name: 'Post 6 from Daily shop posts' }).click();

  const sheet = page.getByRole('dialog');
  await expect(sheet.getByText('Published', { exact: true }).first()).toBeVisible();
  await expect(sheet.getByRole('link', { name: 'Open on Facebook' })).toHaveAttribute(
    'href',
    /^https:\/\/www\.facebook\.com\//,
  );
  await expect(sheet.getByText('Share in your groups (0 of 2 done)')).toBeVisible();
  await sheet.getByRole('checkbox', { name: /Lahore Makers/ }).click();
  await expect(sheet.getByText('Share in your groups (1 of 2 done)')).toBeVisible();
  await expect(sheet.getByRole('link', { name: 'Open group' }).first()).toHaveAttribute(
    'href',
    'https://www.facebook.com/groups/lahoremakers',
  );
});

test('publishing accounts show the connected Page and never its token', async ({ page }) => {
  await open(page, '/automations/accounts', 'Publishing accounts');
  await expect(page.getByRole('list', { name: 'Publishing accounts' }).getByText('Shop Page')).toBeVisible();
  await expect(page.getByText('Connected', { exact: true })).toBeVisible();
  // The token is never shown: only its last characters.
  await expect(page.getByText(/token EAA…9f3c/)).toBeVisible();
});
