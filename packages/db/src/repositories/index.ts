import type { Database } from '../connection';
import { createIdentityRepository } from './identity';
import { createAuditRepository, createCounterRepository, createSettingsRepository } from './operations';

export * from './identity';
export * from './ids';
export * from './operations';

export function createRepositories(db: Database) {
  return {
    identity: createIdentityRepository(db),
    audit: createAuditRepository(db),
    settings: createSettingsRepository(db),
    counters: createCounterRepository(db),
  };
}

export type Repositories = ReturnType<typeof createRepositories>;
