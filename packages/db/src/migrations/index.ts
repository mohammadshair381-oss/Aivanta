import { initialSystemInfo } from './0001-initial-system-info';
import type { Migration } from './runner';

export * from './runner';

/** All migrations, in id order. Append only — never edit or reorder an applied migration. */
export const migrations: readonly Migration[] = [initialSystemInfo];
