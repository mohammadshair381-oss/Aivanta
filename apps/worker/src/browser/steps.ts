// Executes browser task steps (P9-03, P9-04) on a Playwright page. Values are templates over the
// run input, `vars` (values extracted by earlier steps) and `secrets`; secret values never appear
// in what a step reports.
import { renderTemplate } from '@triggerx/core';
import type { BrowserStep, Selector } from '@triggerx/shared';
import type { Locator, Page } from 'playwright';

export class StepFailure extends Error {
  constructor(
    readonly index: number,
    readonly selector: string | null,
    message: string,
  ) {
    super(message);
    this.name = 'StepFailure';
  }
}

export interface StepEnvironment {
  page: Page;
  input: Record<string, unknown>;
  vars: Record<string, unknown>;
  secrets: Record<string, string>;
  defaultTimeoutMs: number;
  /** Store a screenshot; returns its artifact ID. */
  saveScreenshot(data: Buffer, stepIndex: number, name: string): Promise<string>;
  /** Send page content to a prompt and return its validated JSON (ai_extract). */
  aiExtract(step: Extract<BrowserStep, { type: 'ai_extract' }>, content: string): Promise<unknown>;
}

export interface StepOutcome {
  detail: string | null;
  screenshotId: string | null;
}

const MAX_TEXT = 100_000;

export const describeSelector = (s: Selector) =>
  s.by === 'role' ? `role=${s.value}${s.name ? `[name="${s.name}"]` : ''}` : `${s.by}=${s.value}`;

export function locate(page: Page, s: Selector): Locator {
  if (s.by === 'css') return page.locator(s.value);
  if (s.by === 'text') return page.getByText(s.value);
  return page.getByRole(s.value as Parameters<Page['getByRole']>[0], s.name ? { name: s.name } : {});
}

/** Replace every secret value (3+ characters) with dots. */
export function maskSecrets(text: string, secrets: Record<string, string>): string {
  let out = text;
  for (const value of Object.values(secrets)) {
    if (value.length >= 3) out = out.split(value).join('••••');
  }
  return out;
}

function render(env: StepEnvironment, template: string): string {
  const result = renderTemplate(template, { ...env.input, vars: env.vars, secrets: env.secrets });
  if (result.errors.length) throw new Error(result.errors.map((e) => e.message).join('; '));
  return result.text;
}

const preview = (value: unknown) => {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
};

/** The few DOM members the in-page callbacks use (the worker has no DOM typings). */
interface PageNode {
  querySelectorAll(selector: string): ArrayLike<PageNode>;
  textContent: string | null;
}
interface PageWindow {
  scrollTo(x: number, y: number): void;
  document: { body: { scrollHeight: number } };
}

async function extractTable(locator: Locator): Promise<Array<Record<string, string>>> {
  return locator.first().evaluate((element) => {
    const table = element as unknown as PageNode;
    const rows = Array.from(table.querySelectorAll('tr'));
    const header = rows[0]
      ? Array.from(rows[0].querySelectorAll('th,td')).map((c) => (c.textContent ?? '').trim())
      : [];
    return rows.slice(1).map((row) => {
      const cells = Array.from(row.querySelectorAll('td,th')).map((c) => (c.textContent ?? '').trim());
      return Object.fromEntries(cells.map((value, i) => [header[i] || `column${i + 1}`, value]));
    });
  });
}

async function runOnce(
  env: StepEnvironment,
  step: BrowserStep,
  index: number,
  timeout: number,
): Promise<StepOutcome> {
  const { page } = env;
  const none = { detail: null, screenshotId: null };
  switch (step.type) {
    case 'goto': {
      const url = render(env, step.url);
      await page.goto(url, { timeout, waitUntil: 'domcontentloaded' });
      return { detail: `Opened ${page.url()}`, screenshotId: null };
    }
    case 'click':
      await locate(page, step.selector).first().click({ timeout });
      return none;
    case 'fill':
      await locate(page, step.selector).first().fill(render(env, step.value), { timeout });
      return none;
    case 'select':
      await locate(page, step.selector).first().selectOption(render(env, step.value), { timeout });
      return none;
    case 'check':
      if (step.checked) await locate(page, step.selector).first().check({ timeout });
      else await locate(page, step.selector).first().uncheck({ timeout });
      return none;
    case 'press':
      if (step.selector) await locate(page, step.selector).first().press(step.key, { timeout });
      else await page.keyboard.press(step.key);
      return none;
    case 'hover':
      await locate(page, step.selector).first().hover({ timeout });
      return none;
    case 'wait_for':
      if (step.mode === 'selector' && step.selector) {
        await locate(page, step.selector).first().waitFor({ state: 'visible', timeout });
      } else if (step.mode === 'url' && step.url) {
        const part = render(env, step.url);
        await page.waitForURL((u) => u.href.includes(part), { timeout });
      } else if (step.mode === 'time') {
        await page.waitForTimeout(Math.min(step.ms ?? 1_000, timeout));
      } else {
        await page.waitForLoadState('networkidle', { timeout });
      }
      return none;
    case 'scroll':
      if (step.to === 'element' && step.selector)
        await locate(page, step.selector).first().scrollIntoViewIfNeeded({ timeout });
      else
        await page.evaluate((to) => {
          const view = globalThis as unknown as PageWindow;
          view.scrollTo(0, to === 'top' ? 0 : view.document.body.scrollHeight);
        }, step.to);
      return none;
    case 'extract': {
      const target = locate(page, step.selector);
      let value: unknown;
      if (step.what === 'text') value = (await target.first().innerText({ timeout })).trim();
      else if (step.what === 'attribute')
        value = await target.first().getAttribute(step.attribute ?? 'href', { timeout });
      else if (step.what === 'html') value = (await target.first().innerHTML({ timeout })).slice(0, MAX_TEXT);
      else if (step.what === 'list') {
        await target.first().waitFor({ timeout });
        value = (await target.allInnerTexts()).map((t) => t.trim());
      } else {
        await target.first().waitFor({ timeout });
        value = await extractTable(target);
      }
      env.vars[step.saveAs] = value;
      return { detail: `${step.saveAs} = ${preview(value)}`, screenshotId: null };
    }
    case 'screenshot': {
      const data =
        step.target === 'element' && step.selector
          ? await locate(page, step.selector).first().screenshot({ timeout })
          : await page.screenshot({ fullPage: step.fullPage, timeout });
      const id = await env.saveScreenshot(data, index, step.label || `Step ${index}`);
      return { detail: 'Screenshot saved', screenshotId: id };
    }
    case 'assert': {
      const expected = render(env, step.value);
      if (step.condition === 'url_contains') {
        if (!page.url().includes(expected))
          throw new Error(`The URL ${page.url()} does not contain "${expected}"`);
        return none;
      }
      if (!step.selector) throw new Error('This check needs a selector');
      const target = locate(page, step.selector).first();
      if (step.condition === 'visible') await target.waitFor({ state: 'visible', timeout });
      else if (step.condition === 'hidden') await target.waitFor({ state: 'hidden', timeout });
      else {
        const text = await target.innerText({ timeout });
        if (!text.includes(expected))
          throw new Error(`The text does not contain "${expected}" (found "${preview(text)}")`);
      }
      return none;
    }
    case 'set_variable':
      env.vars[step.name] = render(env, step.value);
      return { detail: `${step.name} = ${preview(env.vars[step.name])}`, screenshotId: null };
    case 'for_each_element': {
      const items = locate(page, step.selector);
      await items.first().waitFor({ timeout });
      const count = Math.min(await items.count(), step.max);
      const rows: Array<Record<string, string | null>> = [];
      for (let i = 0; i < count; i += 1) {
        const element = items.nth(i);
        const row: Record<string, string | null> = {};
        for (const field of step.fields) {
          const target = field.selector ? element.locator(field.selector).first() : element;
          row[field.name] =
            field.what === 'text'
              ? ((await target.textContent({ timeout })) ?? '').trim()
              : await target.getAttribute(field.attribute ?? 'href', { timeout });
        }
        rows.push(row);
      }
      env.vars[step.saveAs] = rows;
      return {
        detail: `${step.saveAs}: ${rows.length} item${rows.length === 1 ? '' : 's'} (limit ${step.max})`,
        screenshotId: null,
      };
    }
    case 'ai_extract': {
      const content =
        step.source === 'selector' && step.selector
          ? await locate(page, step.selector).first().innerText({ timeout })
          : await page.locator('body').innerText({ timeout });
      const value = await env.aiExtract(step, content.slice(0, MAX_TEXT));
      env.vars[step.saveAs] = value;
      return { detail: `${step.saveAs} = ${preview(value)}`, screenshotId: null };
    }
  }
}

/** Run one step with its timeout and retries. Failures carry the step index and selector. */
export async function runStep(env: StepEnvironment, step: BrowserStep, index: number): Promise<StepOutcome> {
  const timeout = step.timeoutMs ?? env.defaultTimeoutMs;
  const selector = 'selector' in step && step.selector ? describeSelector(step.selector) : null;
  let lastError: unknown = null;
  for (let attempt = 0; attempt <= step.retries; attempt += 1) {
    try {
      const outcome = await runOnce(env, step, index, timeout);
      return { ...outcome, detail: outcome.detail ? maskSecrets(outcome.detail, env.secrets) : null };
    } catch (err) {
      lastError = err;
      if (env.page.isClosed()) break;
    }
  }
  const message =
    lastError instanceof Error ? (lastError.message.split('\n')[0] ?? lastError.message) : String(lastError);
  throw new StepFailure(index, selector, maskSecrets(message, env.secrets));
}
