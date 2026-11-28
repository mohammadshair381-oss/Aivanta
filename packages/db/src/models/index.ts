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
import { type ProviderConnectionDoc, providerConnectionSchema } from './providers';
import { type SystemInfo, systemInfoSchema } from './system-info';

export * from './identity';
export * from './operations';
export * from './providers';
export * from './system-info';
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
  };
}
