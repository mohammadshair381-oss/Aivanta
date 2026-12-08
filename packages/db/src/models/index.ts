import type { Connection, Model } from 'mongoose';
import {
  type MembershipDoc,
  type SessionDoc,
  type UserDoc,
  type WorkspaceDoc,
  membershipSchema,
  sessionSchema,
  userSchema,
  workspaceSchema,
} from './identity';
import {
  type AuditEventDoc,
  type CounterDoc,
  type SettingDoc,
  auditEventSchema,
  counterSchema,
  settingSchema,
} from './operations';
import {
  type PlaygroundRunDoc,
  type PromptDoc,
  type PromptVersionDoc,
  playgroundRunSchema,
  promptSchema,
  promptVersionSchema,
} from './prompts';
import {
  type ArtifactDoc,
  type BrowserSessionDoc,
  type BrowserTaskDoc,
  type BrowserTaskVersionDoc,
  type RunStepDoc,
  type SecretDoc,
  artifactSchema,
  browserSessionSchema,
  browserTaskSchema,
  browserTaskVersionSchema,
  runStepSchema,
  secretSchema,
} from './browser';
import {
  type AlertRuleDoc,
  type ApiTokenDoc,
  type NotificationChannelDoc,
  type NotificationDoc,
  alertRuleSchema,
  apiTokenSchema,
  notificationChannelSchema,
  notificationSchema,
} from './monitoring';
import { type ProviderConnectionDoc, providerConnectionSchema } from './providers';
import {
  type WorkflowDoc,
  type WorkflowVersionDoc,
  workflowSchema,
  workflowVersionSchema,
} from './workflows';
import {
  type DeliveryDoc,
  type LimiterDoc,
  type RunAttemptDoc,
  type RunLogDoc,
  type WorkerDoc,
  deliverySchema,
  limiterSchema,
  runAttemptSchema,
  runLogSchema,
  workerSchema,
} from './execution';
import { type RunDoc, runSchema } from './runs';
import { type LockDoc, type SchedulerStateDoc, lockSchema, schedulerStateSchema } from './scheduler';
import { type SystemInfo, systemInfoSchema } from './system-info';
import {
  type AutomationDoc,
  type PublishingAccountDoc,
  type SocialPostDoc,
  automationSchema,
  publishingAccountSchema,
  socialPostSchema,
} from './social';
import { type TriggerDoc, triggerSchema } from './triggers';

export * from './browser';
export * from './identity';
export * from './monitoring';
export * from './operations';
export * from './prompts';
export * from './providers';
export * from './execution';
export * from './runs';
export * from './scheduler';
export * from './social';
export * from './system-info';
export * from './triggers';
export * from './workflows';
export * from './workspace-scope';

export interface Models {
  SystemInfo: Model<SystemInfo>;
  Workspace: Model<WorkspaceDoc>;
  User: Model<UserDoc>;
  Membership: Model<MembershipDoc>;
  Session: Model<SessionDoc>;
  AuditEvent: Model<AuditEventDoc>;
  Setting: Model<SettingDoc>;
  Counter: Model<CounterDoc>;
  ProviderConnection: Model<ProviderConnectionDoc>;
  Prompt: Model<PromptDoc>;
  PromptVersion: Model<PromptVersionDoc>;
  PlaygroundRun: Model<PlaygroundRunDoc>;
  Trigger: Model<TriggerDoc>;
  Run: Model<RunDoc>;
  Lock: Model<LockDoc>;
  SchedulerState: Model<SchedulerStateDoc>;
  RunAttempt: Model<RunAttemptDoc>;
  RunLog: Model<RunLogDoc>;
  Delivery: Model<DeliveryDoc>;
  Worker: Model<WorkerDoc>;
  Limiter: Model<LimiterDoc>;
  BrowserTask: Model<BrowserTaskDoc>;
  BrowserTaskVersion: Model<BrowserTaskVersionDoc>;
  Secret: Model<SecretDoc>;
  BrowserSession: Model<BrowserSessionDoc>;
  Artifact: Model<ArtifactDoc>;
  RunStep: Model<RunStepDoc>;
  Workflow: Model<WorkflowDoc>;
  WorkflowVersion: Model<WorkflowVersionDoc>;
  ApiToken: Model<ApiTokenDoc>;
  AlertRule: Model<AlertRuleDoc>;
  NotificationChannel: Model<NotificationChannelDoc>;
  Notification: Model<NotificationDoc>;
  PublishingAccount: Model<PublishingAccountDoc>;
  Automation: Model<AutomationDoc>;
  SocialPost: Model<SocialPostDoc>;
}

/** Register every model on a connection. Each phase adds its models here. */
export function registerModels(connection: Connection): Models {
  return {
    SystemInfo: connection.model<SystemInfo>('SystemInfo', systemInfoSchema),
    Workspace: connection.model<WorkspaceDoc>('Workspace', workspaceSchema),
    User: connection.model<UserDoc>('User', userSchema),
    Membership: connection.model<MembershipDoc>('Membership', membershipSchema),
    Session: connection.model<SessionDoc>('Session', sessionSchema),
    AuditEvent: connection.model<AuditEventDoc>('AuditEvent', auditEventSchema),
    Setting: connection.model<SettingDoc>('Setting', settingSchema),
    Counter: connection.model<CounterDoc>('Counter', counterSchema),
    ProviderConnection: connection.model<ProviderConnectionDoc>(
      'ProviderConnection',
      providerConnectionSchema,
    ),
    Prompt: connection.model<PromptDoc>('Prompt', promptSchema),
    PromptVersion: connection.model<PromptVersionDoc>('PromptVersion', promptVersionSchema),
    PlaygroundRun: connection.model<PlaygroundRunDoc>('PlaygroundRun', playgroundRunSchema),
    Trigger: connection.model<TriggerDoc>('Trigger', triggerSchema),
    Run: connection.model<RunDoc>('Run', runSchema),
    Lock: connection.model<LockDoc>('Lock', lockSchema),
    SchedulerState: connection.model<SchedulerStateDoc>('SchedulerState', schedulerStateSchema),
    RunAttempt: connection.model<RunAttemptDoc>('RunAttempt', runAttemptSchema),
    RunLog: connection.model<RunLogDoc>('RunLog', runLogSchema),
    Delivery: connection.model<DeliveryDoc>('Delivery', deliverySchema),
    Worker: connection.model<WorkerDoc>('Worker', workerSchema),
    Limiter: connection.model<LimiterDoc>('Limiter', limiterSchema),
    BrowserTask: connection.model<BrowserTaskDoc>('BrowserTask', browserTaskSchema),
    BrowserTaskVersion: connection.model<BrowserTaskVersionDoc>(
      'BrowserTaskVersion',
      browserTaskVersionSchema,
    ),
    Secret: connection.model<SecretDoc>('Secret', secretSchema),
    BrowserSession: connection.model<BrowserSessionDoc>('BrowserSession', browserSessionSchema),
    Artifact: connection.model<ArtifactDoc>('Artifact', artifactSchema),
    RunStep: connection.model<RunStepDoc>('RunStep', runStepSchema),
    Workflow: connection.model<WorkflowDoc>('Workflow', workflowSchema),
    WorkflowVersion: connection.model<WorkflowVersionDoc>('WorkflowVersion', workflowVersionSchema),
    ApiToken: connection.model<ApiTokenDoc>('ApiToken', apiTokenSchema),
    AlertRule: connection.model<AlertRuleDoc>('AlertRule', alertRuleSchema),
    NotificationChannel: connection.model<NotificationChannelDoc>(
      'NotificationChannel',
      notificationChannelSchema,
    ),
    Notification: connection.model<NotificationDoc>('Notification', notificationSchema),
    PublishingAccount: connection.model<PublishingAccountDoc>('PublishingAccount', publishingAccountSchema),
    Automation: connection.model<AutomationDoc>('Automation', automationSchema),
    SocialPost: connection.model<SocialPostDoc>('SocialPost', socialPostSchema),
  };
}
