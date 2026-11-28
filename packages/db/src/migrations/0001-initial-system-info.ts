import { SYSTEM_INFO_ID } from '../models/system-info';
import type { Migration } from './runner';

export const initialSystemInfo: Migration = {
  id: '0001-initial-system-info',
  description: 'Record installation metadata (systemInfo document)',
  async up({ db }) {
    const now = new Date();
    await db.models.SystemInfo.updateOne(
      { _id: SYSTEM_INFO_ID },
      { $setOnInsert: { product: 'TriggerX', installedAt: now } },
      { upsert: true },
    );
  },
};
