import { test as base, expect, type Page } from '@playwright/test';

export const MOCK_SCENARIO_KEY = 'triggerx:mock-scenario';
export const THEME_KEY = 'triggerx-theme';

/**
 * Every test fails if the page logs a console error or throws an uncaught exception.
 * Specs that deliberately trigger HTTP errors set `allowedConsoleError` (a single RegExp: Playwright
 * treats array-valued options as [value, options] tuples).
 */
export const test = base.extend<{ consoleErrors: string[]; allowedConsoleError: RegExp | null }>({
  allowedConsoleError: [null, { option: true }],
  consoleErrors: [
    async ({ page, allowedConsoleError }, use) => {
      const errors: string[] = [];
      page.on('console', (message) => {
        const text = message.text();
        if (message.type() === 'error' && !allowedConsoleError?.test(text)) errors.push(text);
      });
      page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
      await use(errors);
      expect(errors, 'console errors on the page').toEqual([]);
    },
    { auto: true },
  ],
});

/** Browser log line for a deliberately failed request with any of the given HTTP statuses. */
export const failedRequest = (...statuses: number[]) =>
  // `\\b` (escaped): inside a template literal a bare `\b` would be a backspace character.
  new RegExp(`Failed to load resource: .*status of (${statuses.join('|')})\\b`);

export { expect };

/** Set the mock API scenario and/or theme before any page script runs. */
export async function prepare(
  page: Page,
  options: { scenario?: 'error' | 'empty' | 'slow'; theme?: 'light' | 'dark' } = {},
) {
  await page.addInitScript(
    ({ scenarioKey, themeKey, scenario, theme }) => {
      if (scenario) sessionStorage.setItem(scenarioKey, scenario);
      if (theme) localStorage.setItem(themeKey, theme);
    },
    { scenarioKey: MOCK_SCENARIO_KEY, themeKey: THEME_KEY, scenario: options.scenario, theme: options.theme },
  );
}

/** Navigate and wait until the page's main heading is rendered. */
export async function open(page: Page, path: string, heading: string | RegExp) {
  await page.goto(path);
  await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
}
