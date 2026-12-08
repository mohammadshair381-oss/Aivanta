import type { Database } from '../connection';
import {
  createArtifactRepository,
  createBrowserSessionRepository,
  createBrowserTaskRepository,
  createSecretRepository,
} from './browser';
import { createExecutionRepository } from './execution';
import { createIdentityRepository } from './identity';
import { createInsightsRepository } from './insights';
import { createAlertRepository, createApiTokenRepository, createAuditQueryRepository } from './monitoring';
import { createAuditRepository, createCounterRepository, createSettingsRepository } from './operations';
import { createPromptRepository } from './prompts';
import { createProviderRepository } from './providers';
import { createRunRepository } from './runs';
import { createLeaseRepository, createSchedulerRepository } from './scheduler';
import {
  createAutomationRepository,
  createPublishingAccountRepository,
  createSocialPostRepository,
} from './social';
import { createTriggerRepository } from './triggers';
import { createWorkflowRepository } from './workflows';

export * from './browser';
export * from './execution';
export * from './identity';
export * from './insights';
export * from './monitoring';
export * from './ids';
export * from './operations';
export * from './prompts';
export * from './providers';
export * from './runs';
export * from './scheduler';
export * from './social';
export * from './triggers';
export * from './workflows';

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
    browserTasks: createBrowserTaskRepository(db),
    secrets: createSecretRepository(db),
    browserSessions: createBrowserSessionRepository(db),
    artifacts: createArtifactRepository(db),
    workflows: createWorkflowRepository(db),
    apiTokens: createApiTokenRepository(db),
    alerts: createAlertRepository(db),
    auditQuery: createAuditQueryRepository(db),
    insights: createInsightsRepository(db),
    publishingAccounts: createPublishingAccountRepository(db),
    automations: createAutomationRepository(db),
    socialPosts: createSocialPostRepository(db),
  };
}

export type Repositories = ReturnType<typeof createRepositories>;
