import AxeBuilder from '@axe-core/playwright';
import { expect, open, prepare, test } from '../support/fixtures';
import { ROUTES } from '../support/routes';

test.describe('accessibility (axe, WCAG 2.1 A/AA)', () => {
  test.skip(
    ({ isMobile }) => isMobile,
    'axe runs once per page on desktop; layout is covered by responsive tests',
  );

  for (const theme of ['light', 'dark'] as const) {
    for (const route of ROUTES) {
      test(`${route.name} — ${theme}`, async ({ page }) => {
        await prepare(page, { theme });
        await open(page, route.path, route.heading);
        // Let lazy content (charts, editors) settle before scanning.
        await page.waitForLoadState('networkidle');
        const results = await new AxeBuilder({ page })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
          .analyze();
        const blocking = results.violations
          .filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')
          .map((violation) => ({
            id: violation.id,
            impact: violation.impact,
            help: violation.help,
            targets: violation.nodes.slice(0, 5).map((node) => node.target.join(' ')),
          }));
        expect(blocking).toEqual([]);
      });
    }
  }
});
