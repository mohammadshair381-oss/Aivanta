import type { Page } from '@playwright/test';
import { expect, open, test } from '../support/fixtures';

/** True when the focused element shows a visible focus indicator (outline or ring shadow). */
async function focusIsVisible(page: Page) {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return { ok: false, what: 'body' };
    const style = getComputedStyle(el);
    const outline = style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0;
    const ring = style.boxShadow !== 'none' && style.boxShadow !== '';
    const what = `${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 40)}"`;
    return { ok: outline || ring, what };
  });
}

test.describe('keyboard access', () => {
  test.skip(({ isMobile }) => isMobile, 'keyboard navigation is checked on desktop');

  for (const [path, heading] of [
    ['/', 'Dashboard'],
    ['/runs', 'Runs'],
    ['/triggers/new', 'New trigger'],
    ['/providers', 'Providers'],
    ['/settings/appearance', 'Settings'],
    ['/login', 'Sign in to TriggerX'],
  ] as const) {
    test(`every focus stop is visible on ${path}`, async ({ page }) => {
      await open(page, path, heading);
      const seen: string[] = [];
      for (let i = 0; i < 30; i += 1) {
        await page.keyboard.press('Tab');
        const focus = await focusIsVisible(page);
        if (focus.what === 'body') break;
        expect(focus.ok, `no visible focus indicator on ${focus.what}`).toBe(true);
        seen.push(focus.what);
      }
      expect(seen.length).toBeGreaterThan(3);
    });
  }

  test('skip link moves focus to the main content', async ({ page, browserName }) => {
    test.skip(
      browserName === 'webkit',
      'WebKit, like Safari by default, does not move Tab focus to links ("Press Tab to highlight each item" is off)',
    );
    await open(page, '/runs', 'Runs');
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('#main-content')).toBeFocused();
  });

  test('menus and dialogs work from the keyboard', async ({ page }) => {
    await open(page, '/providers', 'Providers');
    await page.getByRole('button', { name: 'Connect provider' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: 'Connect an AI provider' })).toBeVisible();
    // Focus starts on the first field: the provider choice, which shapes the rest of the form.
    await expect(page.getByRole('combobox', { name: 'Provider' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Connect provider' })).toBeFocused();
  });
});
