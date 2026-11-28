import { Schema } from 'mongoose';

/** Installation-wide metadata (a single document with `_id: "system"`). Not workspace-owned. */
export interface SystemInfo {
  _id: string;
  product: string;
  installedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export const SYSTEM_INFO_ID = 'system';

export const systemInfoSchema = new Schema<SystemInfo>(
  {
    _id: { type: String, required: true },
    product: { type: String, required: true, trim: true, maxlength: 100 },
    installedAt: { type: Date, required: true },
  },
  { collection: 'systemInfo', timestamps: true, versionKey: false },
);
