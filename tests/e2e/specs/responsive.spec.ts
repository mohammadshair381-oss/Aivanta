import { expect, open, test } from '../support/fixtures';
import { ROUTES } from '../support/routes';

const WIDTHS = [360, 768, 1280, 1920] as const;

test.describe('responsive layout', () => {
  test.skip(({ isMobile }) => isMobile, 'viewports are set explicitly');

  for (const width of WIDTHS) {
    test.describe(`${width}px`, () => {
      test.use({ viewport: { width, height: 900 } });

      for (const route of ROUTES) {
        test(`no horizontal page scroll on ${route.name}`, async ({ page }) => {
          await open(page, route.path, route.heading);
          await page.waitForLoadState('networkidle');
          const overflow = await page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          );
          expect(overflow, `horizontal overflow on ${route.path} at ${width}px`).toBeLessThanOrEqual(0);

          // Tables must fit too: columns that only appear after scrolling sideways are easy to miss.
          const clippedTables = await page.evaluate(() =>
            [...document.querySelectorAll<HTMLElement>('[data-table-container]')]
              .filter((el) => el.scrollWidth - el.clientWidth > 1)
              .map((el) => el.querySelector('caption')?.textContent ?? 'table'),
          );
          expect(clippedTables, `tables wider than the screen on ${route.path} at ${width}px`).toEqual([]);
        });
      }

      test('navigation is usable', async ({ page }) => {
        await open(page, '/', 'Dashboard');
        if (width < 768) {
          // Below the md breakpoint the sidebar becomes a drawer.
          await page.getByRole('button', { name: 'Toggle navigation' }).click();
          await page.getByRole('dialog').getByRole('link', { name: 'Triggers' }).click();
        } else {
          await page
            .getByRole('navigation', { name: 'Primary' })
            .getByRole('link', { name: 'Triggers' })
            .click();
        }
        await expect(page.getByRole('heading', { level: 1, name: 'Triggers' })).toBeVisible();
      });
    });
  }
});
