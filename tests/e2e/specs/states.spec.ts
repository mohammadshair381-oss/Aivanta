import { MOCK_SCENARIO_KEY, expect, open, prepare, test } from '../support/fixtures';
import { LIST_PAGES } from '../support/routes';

test.describe('list page states (search, empty, loading, error + retry)', () => {
  for (const listPage of LIST_PAGES) {
    test(`${listPage.path}`, async ({ page }) => {
      // Search narrows results and reports when nothing matches.
      await open(page, listPage.path, listPage.heading);
      const search = page.getByRole('searchbox');
      await expect(page.getByRole('table')).toBeVisible();
      await search.fill('zzzz-no-match');
      await expect(page.getByText('No results')).toBeVisible();
      await search.fill('');
      await expect(page.getByRole('table')).toBeVisible();
    });

    test(`${listPage.path} empty state`, async ({ page }) => {
      await prepare(page, { scenario: 'empty' });
      await open(page, listPage.path, listPage.heading);
      await expect(page.getByText(listPage.emptyTitle)).toBeVisible();
    });

    test(`${listPage.path} loading skeleton`, async ({ page }) => {
      await prepare(page, { scenario: 'slow' });
      await page.goto(listPage.path);
      await expect(page.getByLabel(/^Loading/).first()).toBeVisible();
      await expect(page.getByRole('table')).toBeVisible({ timeout: 10_000 });
    });

    test(`${listPage.path} error state recovers with retry`, async ({ page }) => {
      await prepare(page, { scenario: 'error' });
      await open(page, listPage.path, listPage.heading);
      const alert = page.getByRole('alert').filter({ hasText: 'Simulated server error' });
      await expect(alert).toBeVisible();
      await expect(alert).toContainText('Request ID');
      await page.evaluate((key) => sessionStorage.removeItem(key), MOCK_SCENARIO_KEY);
      await alert.getByRole('button', { name: 'Retry' }).click();
      await expect(page.getByRole('table')).toBeVisible();
    });
  }

  for (const path of ['/', '/monitoring']) {
    test(`${path} error state recovers with retry`, async ({ page }) => {
      await prepare(page, { scenario: 'error' });
      await page.goto(path);
      const alert = page.getByRole('alert').filter({ hasText: 'Simulated server error' });
      await expect(alert).toBeVisible();
      await page.evaluate((key) => sessionStorage.removeItem(key), MOCK_SCENARIO_KEY);
      await alert.getByRole('button', { name: 'Retry' }).click();
      await expect(page.getByRole('region', { name: /Key metrics|System health/ })).toBeVisible();
    });
  }
});
