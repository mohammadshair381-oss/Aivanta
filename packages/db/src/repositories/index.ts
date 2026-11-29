import type { Database } from '../connection';
import { createIdentityRepository } from './identity';
import { createAuditRepository, createCounterRepository, createSettingsRepository } from './operations';
import { createPromptRepository } from './prompts';
import { createProviderRepository } from './providers';

export * from './identity';
export * from './ids';
export * from './operations';
export * from './prompts';
export * from './providers';

export function createRepositories(db: Database) {
  return {
    identity: createIdentityRepository(db),
    audit: createAuditRepository(db),
    settings: createSettingsRepository(db),
    counters: createCounterRepository(db),
    providers: createProviderRepository(db),
    prompts: createPromptRepository(db),
  };
}

export type Repositories = ReturnType<typeof createRepositories>;
