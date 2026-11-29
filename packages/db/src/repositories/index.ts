import type { Database } from '../connection';
import { createExecutionRepository } from './execution';
import { createIdentityRepository } from './identity';
import { createAuditRepository, createCounterRepository, createSettingsRepository } from './operations';
import { createPromptRepository } from './prompts';
import { createProviderRepository } from './providers';
import { createRunRepository } from './runs';
import { createLeaseRepository, createSchedulerRepository } from './scheduler';
import { createTriggerRepository } from './triggers';

export * from './execution';
export * from './identity';
export * from './ids';
export * from './operations';
export * from './prompts';
export * from './providers';
export * from './runs';
export * from './scheduler';
export * from './triggers';

export function createRepositories(db: Database) {
  return {
    identity: createIdentityRepository(db),
    audit: createAuditRepository(db),
    settings: createSettingsRepository(db),
    counters: createCounterRepository(db),
    providers: createProviderRepository(db),
    prompts: createPromptRepository(db),
    triggers: createTriggerRepository(db),
    runs: createRunRepository(db),
    leases: createLeaseRepository(db),
    scheduler: createSchedulerRepository(db),
    execution: createExecutionRepository(db),
  };
}

export type Repositories = ReturnType<typeof createRepositories>;
