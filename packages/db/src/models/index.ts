import type { Connection, Model } from 'mongoose';
import { type SystemInfo, systemInfoSchema } from './system-info';

export * from './system-info';

export interface Models {
  SystemInfo: Model<SystemInfo>;
}

/** Register every model on a connection. Each phase adds its models here. */
export function registerModels(connection: Connection): Models {
  return {
    SystemInfo: connection.model<SystemInfo>('SystemInfo', systemInfoSchema),
  };
}
