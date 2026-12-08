import { initialSystemInfo } from './0001-initial-system-info';
import { runStepKinds } from './0002-run-step-kinds';
import { triggerLastRun } from './0003-trigger-last-run';
import { adoptLegacyTriggers } from './0004-adopt-legacy-triggers';
import type { Migration } from './runner';

export * from './runner';

/** All migrations, in id order. Append only — never edit or reorder an applied migration. */
export const migrations: readonly Migration[] = [
  initialSystemInfo,
  runStepKinds,
  triggerLastRun,
  adoptLegacyTriggers,
];
