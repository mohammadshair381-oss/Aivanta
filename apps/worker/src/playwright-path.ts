// Keeps Playwright's browsers inside the project (CLAUDE.md §2.9). Imported first by the worker's
// entry points: Playwright reads PLAYWRIGHT_BROWSERS_PATH when it is first loaded.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findWorkspaceRoot } from '@triggerx/core';

export const PROJECT_ROOT = findWorkspaceRoot(path.dirname(fileURLToPath(import.meta.url)));

process.env.PLAYWRIGHT_BROWSERS_PATH ??= path.join(PROJECT_ROOT, '.cache', 'ms-playwright');
