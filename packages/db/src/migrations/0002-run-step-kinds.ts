import type { Migration } from './runner';

/** The Phase 9 unique index on run steps, replaced by one partial index per step kind. */
const LEGACY_INDEX = 'workspaceId_1_runId_1_attempt_1_index_1';

export const runStepKinds: Migration = {
  id: '0002-run-step-kinds',
  description: 'Mark existing run steps as browser steps and drop the old browser-only unique index',
  async up({ db }) {
    const steps = db.connection.collection('runSteps');
    await steps.updateMany({ kind: { $exists: false } }, { $set: { kind: 'browser' } });
    const indexes = await steps.indexes().catch(() => []);
    if (indexes.some((index) => index.name === LEGACY_INDEX)) await steps.dropIndex(LEGACY_INDEX);
  },
};
