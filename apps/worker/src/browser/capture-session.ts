// "Capture login" (P9-07): opens a visible browser on this machine at a URL, lets the user sign in
// by hand, and saves the resulting cookies and local storage as an encrypted session profile when
// the window is closed. Run it with `pnpm browser:capture-session -- --name "Shop" --url https://…`.
//
// It uses apps/worker/.env (database and TRIGGERX_MASTER_KEY) and the default workspace. It only
// opens the URL you give it; nothing is automated on that site.
import { parseArgs } from 'node:util';
import type { Keyring } from '@triggerx/core';
import { type Repositories, browserSessionAad } from '@triggerx/db';
import type { StorageState } from '@triggerx/shared';
import { Types } from 'mongoose';
import { type Browser, chromium } from 'playwright';

export function summarizeState(state: StorageState) {
  const domains = [...new Set(state.cookies.map((c) => c.domain.replace(/^\./, '')))].sort();
  return { domains, cookieCount: state.cookies.length };
}

/** Encrypt and store a captured or imported storage state as a session profile. */
export async function saveSessionProfile(
  repos: Pick<Repositories, 'browserSessions'>,
  keyring: Keyring,
  ctx: { workspaceId: string },
  input: {
    name: string;
    description: string;
    state: StorageState;
    source: 'import' | 'capture';
    by: string | null;
  },
) {
  const id = new Types.ObjectId();
  const { domains, cookieCount } = summarizeState(input.state);
  return repos.browserSessions.create(ctx, {
    id,
    name: input.name,
    description: input.description,
    encryptedState: keyring.encrypt(JSON.stringify(input.state), browserSessionAad(ctx.workspaceId, id)),
    domains,
    cookieCount,
    source: input.source,
    createdBy: input.by ? new Types.ObjectId(input.by) : null,
  });
}

/** Open a window at `url`; resolve with the storage state once the user closes the page. */
export async function captureState(
  url: string,
  options: { headless?: boolean; autoCloseMs?: number; launch?: () => Promise<Browser> } = {},
): Promise<StorageState> {
  const browser = await (
    options.launch ?? (() => chromium.launch({ headless: options.headless ?? false }))
  )();
  try {
    const context = await browser.newContext({ acceptDownloads: false });
    const page = await context.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    let state: StorageState | null = null;
    await new Promise<void>((resolve) => {
      page.once('close', () => resolve());
      if (options.autoCloseMs !== undefined) {
        setTimeout(() => {
          void context.storageState().then((s) => {
            state = s as StorageState;
            void page.close();
          });
        }, options.autoCloseMs);
      }
    });
    return state ?? ((await context.storageState()) as StorageState);
  } finally {
    await browser.close().catch(() => undefined);
  }
}

export function parseCaptureArgs(argv: string[]) {
  const { values } = parseArgs({
    args: argv,
    options: {
      name: { type: 'string' },
      url: { type: 'string' },
      description: { type: 'string', default: '' },
      headless: { type: 'boolean', default: false },
      'auto-close-ms': { type: 'string' },
    },
    allowPositionals: false,
  });
  if (!values.name || !values.url || !/^https?:\/\//i.test(values.url)) {
    throw new Error(
      'Usage: pnpm browser:capture-session -- --name "Shop" --url https://shop.example.com/login',
    );
  }
  return {
    name: values.name,
    url: values.url,
    description: values.description ?? '',
    headless: values.headless ?? false,
    autoCloseMs: values['auto-close-ms'] ? Number(values['auto-close-ms']) : undefined,
  };
}
