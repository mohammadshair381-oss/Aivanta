// Every core journey of CLAUDE.md §1 completed with the keyboard only (P12-11): each control is
// reached with Tab / Shift+Tab and operated with Enter, Space, arrow keys or typing. No clicks.
import type { Locator, Page } from '@playwright/test';
import { expect, open, test } from '../support/fixtures';

const isFocused = (target: Locator) =>
  target.evaluate((el) => el === document.activeElement).catch(() => false);

const describeFocus = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return document.hasFocus() ? 'body' : '(outside the page)';
    const name = el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 30) ?? '';
    return `${el.tagName.toLowerCase()}${el.getAttribute('role') ? `[role=${el.getAttribute('role')}]` : ''} "${name}"`;
  });

/** Whether `target` comes before the focused element in document order (null: nothing is focused). */
const isBehind = (target: Locator) =>
  target.evaluate((el) => {
    const current = document.activeElement;
    if (!current || current === document.body) return null;
    return Boolean(current.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING);
  });

async function pressUntilFocused(page: Page, target: Locator, back: boolean, max: number, trail: string[]) {
  for (let i = 0; i < max; i += 1) {
    if (await isFocused(target)) return true;
    await page.keyboard.press(back ? 'Shift+Tab' : 'Tab');
    if (i >= max - 8) trail.push(await describeFocus(page));
  }
  return isFocused(target);
}

/**
 * Move focus to `target` with Tab or Shift+Tab, whichever goes towards it in document order, so no
 * browser has to wrap around the page (Firefox does not wrap back to the top). Fails, naming the
 * last focus stops, when the target cannot be reached in either direction.
 */
async function tabTo(page: Page, target: Locator, max = 200) {
  await expect(target).toBeVisible();
  // With nothing focused yet (a closed popup may hand focus back late), take one step first.
  if ((await isBehind(target)) === null) await page.keyboard.press('Tab');
  const back = (await isBehind(target)) ?? false;
  const trail: string[] = [];
  if (await pressUntilFocused(page, target, back, max, trail)) return;
  if (await pressUntilFocused(page, target, !back, max, trail)) return;
  throw new Error(
    `Not reachable with Tab or Shift+Tab: ${target.toString()}\nLast focus stops: ${trail.join(' → ')}`,
  );
}

async function activate(page: Page, target: Locator, key = 'Enter') {
  await tabTo(page, target);
  await page.keyboard.press(key);
}

async function typeInto(page: Page, target: Locator, text: string) {
  await tabTo(page, target);
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(text);
}

/**
 * Roving focus (radio groups, tab lists, toggle groups): only one item of the group is in the Tab
 * order. Tab to the group's current item, then move with the arrow keys to `target`.
 */
async function arrowTo(page: Page, current: Locator, target: Locator, key = 'ArrowRight') {
  await tabTo(page, current);
  for (let i = 0; i < 20 && !(await isFocused(target)); i += 1) await page.keyboard.press(key);
  await expect(target).toBeFocused();
}

/** Open a listbox (Radix Select) with the keyboard and pick an option with the arrow keys. */
async function choose(page: Page, combobox: Locator, option: string | RegExp) {
  await activate(page, combobox);
  const wanted = page.getByRole('option', { name: option, exact: typeof option === 'string' });
  await expect(wanted).toBeVisible();
  for (let i = 0; i < 60 && !(await isFocused(wanted)); i += 1) await page.keyboard.press('ArrowDown');
  await expect(wanted).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('listbox')).toHaveCount(0);
}

const continueButton = (page: Page) => page.getByRole('button', { name: 'Continue' });

test.describe('core journeys by keyboard only (P12-11)', () => {
  test.skip(({ isMobile }) => isMobile, 'keyboard journeys run on desktop');
  // Typing each character and tabbing through whole pages takes longer than a click-driven test.
  test.describe.configure({ timeout: 120_000 });

  test('1. connect an AI provider and test the connection', async ({ page }) => {
    await open(page, '/providers', 'Providers');
    await activate(page, page.getByRole('button', { name: 'Connect provider' }));
    const dialog = page.getByRole('dialog', { name: 'Connect an AI provider' });
    await typeInto(page, dialog.getByLabel('Connection name'), 'Keyboard OpenAI');
    await typeInto(page, dialog.getByLabel('API key'), 'sk-keyboard-0000-1234');
    await activate(page, dialog.getByRole('button', { name: 'Connect', exact: true }));
    await expect(page.getByText('Connected "Keyboard OpenAI"')).toBeVisible();
    await activate(page, page.getByRole('button', { name: 'Test Keyboard OpenAI' }));
    await expect(page.getByText(/^Keyboard OpenAI: /)).toBeVisible();
  });

  test('2. write a prompt, save a version and run it in the playground', async ({ page }) => {
    await open(page, '/prompts/new', 'New prompt');
    const details = page.locator('[data-slot="card"]', { has: page.getByText('Details', { exact: true }) });
    await typeInto(page, details.getByLabel('Name'), 'Keyboard digest');
    await choose(page, page.getByRole('combobox', { name: 'Provider connection' }), /^OpenAI production/);
    await activate(page, page.getByRole('button', { name: 'Save version' }));
    const save = page.getByRole('dialog', { name: 'Save version 1' });
    await typeInto(page, save.getByLabel('Change note (optional)'), 'Typed without a mouse');
    await activate(page, save.getByRole('button', { name: 'Save' }));
    await expect(page.getByRole('heading', { level: 1, name: 'Keyboard digest' })).toBeVisible();

    const tabs = page.getByRole('tablist').first();
    await arrowTo(
      page,
      tabs.getByRole('tab', { selected: true }),
      tabs.getByRole('tab', { name: 'Playground' }),
      'ArrowRight',
    );
    await typeInto(page, page.getByLabel('input *'), 'Markets rallied today.');
    await activate(page, page.getByRole('button', { name: 'Run' }));
    await expect(page.getByLabel('Run result')).toContainText('Tokens in / out');
  });

  test('3. schedule a prompt and inspect a run', async ({ page, browserName }) => {
    test.skip(
      browserName === 'webkit',
      'WebKit, like Safari by default, does not move Tab focus to links ("Press Tab to highlight each item" is off)',
    );
    await open(page, '/triggers/new', 'New trigger');
    await activate(page, page.getByRole('radio', { name: /Again and again/ }), 'Space');
    await expect(page.getByTestId('schedule-description')).toBeVisible();
    await activate(page, continueButton(page));
    await choose(page, page.getByRole('combobox', { name: 'Prompt' }), 'Daily news digest');
    await activate(page, continueButton(page));
    await expect(page.getByRole('heading', { level: 2, name: 'Details' })).toBeVisible();
    await choose(page, page.getByRole('combobox', { name: 'How input is filled' }), 'Fixed value');
    await typeInto(page, page.getByRole('textbox', { name: 'Value of input' }), 'Overnight headlines');
    await activate(page, continueButton(page));
    await expect(page.getByRole('heading', { level: 2, name: 'Extras' })).toBeVisible();
    await activate(page, continueButton(page));
    await typeInto(page, page.getByRole('textbox', { name: 'Name' }), 'Keyboard weekday digest');
    await activate(page, page.getByRole('button', { name: 'Create trigger' }));
    await expect(page.getByRole('heading', { level: 1, name: 'Keyboard weekday digest' })).toBeVisible();

    await open(page, '/runs', 'Runs');
    const firstRun = page
      .getByRole('main')
      .getByRole('link', { name: /Daily news digest/ })
      .first();
    await activate(page, firstRun);
    await expect(page).toHaveURL(/\/runs\/run_/);
    const tabs = page.getByRole('tablist').first();
    await arrowTo(page, tabs.getByRole('tab', { selected: true }), tabs.getByRole('tab', { name: 'Logs' }));
    await expect(tabs.getByRole('tab', { name: 'Logs' })).toHaveAttribute('aria-selected', 'true');
  });

  test('4. expose a webhook that runs a prompt and POSTs the result', async ({ page }) => {
    await open(page, '/triggers/new', 'New trigger');
    const kinds = page.getByRole('group', { name: 'When should it run?' });
    await arrowTo(
      page,
      kinds.getByRole('radio', { checked: true }),
      kinds.getByRole('radio', { name: /When a web address is called/ }),
      'ArrowDown',
    );
    await page.keyboard.press('Space');
    await activate(page, continueButton(page));
    await choose(page, page.getByRole('combobox', { name: 'Prompt' }), 'Daily news digest');
    await activate(page, continueButton(page));
    await choose(page, page.getByRole('combobox', { name: 'How input is filled' }), 'Template');
    await typeInto(page, page.getByRole('textbox', { name: 'Template for input' }), '{{ payload.text }}');
    await activate(page, continueButton(page));
    await activate(page, page.getByRole('button', { name: 'Change these settings' }));
    await activate(page, page.getByRole('switch', { name: 'Send the result to another app' }), 'Space');
    await typeInto(
      page,
      page.getByRole('textbox', { name: 'Web address (URL)' }),
      'https://hooks.example.com/results',
    );
    await activate(page, continueButton(page));
    await typeInto(page, page.getByRole('textbox', { name: 'Name' }), 'Keyboard inbox');
    await activate(page, page.getByRole('button', { name: 'Create trigger' }));
    await expect(page.getByRole('heading', { level: 1, name: 'Keyboard inbox' })).toBeVisible();
    await expect(page.getByText('Sent to https://hooks.example.com/results')).toBeVisible();
    const tabs = page.getByRole('tablist').first();
    await arrowTo(
      page,
      tabs.getByRole('tab', { selected: true }),
      tabs.getByRole('tab', { name: 'Webhook' }),
    );
    await expect(
      page
        .getByRole('tabpanel', { name: 'Webhook' })
        .getByText(/\/hooks\//)
        .first(),
    ).toBeVisible();
  });

  test('5. automate a browser: build a task and test-run it', async ({ page }) => {
    await open(page, '/browser-tasks/new', 'New browser task');
    await typeInto(page, page.getByRole('textbox', { name: 'Name' }), 'Keyboard prices');
    await typeInto(
      page,
      page.getByRole('textbox', { name: 'Start page' }),
      'https://shop.example.com/products',
    );
    await choose(page, page.getByRole('combobox', { name: 'Step type' }), 'Read data');
    await activate(page, page.getByRole('button', { name: /Add step/ }));
    await typeInto(page, page.getByRole('textbox', { name: 'Selector' }), '#products');
    await typeInto(page, page.getByRole('textbox', { name: 'Save as' }), 'rows');
    await activate(page, page.getByRole('button', { name: 'Create task' }));
    await expect(page.getByRole('heading', { level: 1, name: 'Keyboard prices' })).toBeVisible();
    await activate(page, page.getByRole('button', { name: 'Test run' }));
    await expect(page).toHaveURL(/\/runs\//);
  });

  test('6. build a workflow without dragging: steps connected from the settings panel', async ({ page }) => {
    await open(page, '/workflows/new', 'New workflow');
    const settings = page.getByRole('region', { name: 'Workflow settings' });
    await typeInto(page, settings.getByRole('textbox', { name: 'Name' }), 'Keyboard flow');
    const palette = page.getByRole('list', { name: 'Step types' });
    const step = page.getByRole('region', { name: 'Step settings' });

    await activate(page, palette.getByRole('button', { name: 'Transform' }));
    await typeInto(page, step.getByRole('textbox', { name: 'Template' }), 'Hello {{ input.name }}');
    await choose(page, step.getByRole('combobox', { name: 'Add a step before this one' }), 'Start');

    await activate(page, palette.getByRole('button', { name: 'End' }));
    await choose(page, step.getByRole('combobox', { name: 'Add a step before this one' }), 'Transform');
    await typeInto(page, step.getByRole('textbox', { name: 'Output' }), '{{ steps.transform_1.output }}');

    await expect(page.getByText('No problems found')).toBeVisible();
    await activate(page, page.getByRole('button', { name: 'Create workflow' }));
    await expect(page.getByRole('heading', { level: 1, name: 'Keyboard flow' })).toBeVisible();
  });

  test('7. keep it running: watch monitoring and set up an alert', async ({ page }) => {
    await open(page, '/monitoring', 'Monitoring');
    const range = page.getByRole('radiogroup', { name: 'Time range' });
    await arrowTo(
      page,
      range.getByRole('radio', { checked: true }),
      range.getByRole('radio', { name: 'Show the last 7 days' }),
    );
    await page.keyboard.press('Space');
    await expect(page.getByRole('region', { name: /last 7 days/ })).toBeVisible();

    await open(page, '/alerts', 'Alerts');
    await activate(page, page.getByRole('button', { name: 'New alert' }));
    const dialog = page.getByRole('dialog');
    await typeInto(page, dialog.getByLabel('Name'), 'Keyboard backlog');
    await choose(page, dialog.getByLabel('Watch for'), 'Queue backlog');
    await typeInto(page, dialog.getByLabel('Jobs waiting'), '25');
    await activate(page, dialog.getByRole('checkbox', { name: /#ops-alerts/ }), 'Space');
    await activate(page, dialog.getByRole('button', { name: 'Create alert' }));
    await expect(page.getByRole('heading', { name: 'Keyboard backlog' })).toBeVisible();
  });
});
