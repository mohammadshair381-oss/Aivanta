// Leases for leader election and the scheduler's published health (Phase 7). Both are global
// operations collections: one scheduler serves every workspace.
import { Schema } from 'mongoose';

/**
 * A named lease (e.g. "scheduler"). The holder renews it before `expiresAt`; anyone may take an
 * expired lease. `token` grows on every change of holder and fences off a deposed holder's writes.
 */
export interface LockDoc {
  _id: string;
  holder: string;
  token: number;
  expiresAt: Date;
  acquiredAt: Date;
  renewedAt: Date;
}

export const lockSchema = new Schema<LockDoc>(
  {
    _id: { type: String, required: true, maxlength: 100 },
    holder: { type: String, required: true, maxlength: 100 },
    token: { type: Number, required: true, min: 1 },
    expiresAt: { type: Date, required: true },
    acquiredAt: { type: Date, required: true },
    renewedAt: { type: Date, required: true },
  },
  { collection: 'locks', versionKey: false },
);

/** What the active scheduler last reported (P7-11), for the worker health endpoint and the UI. */
export interface SchedulerStateDoc {
  _id: string;
  leaderId: string;
  token: number;
  lastTickAt: Date;
  /** How late the most overdue trigger was at the last tick, in ms (0 when nothing was due). */
  lagMs: number;
  runsCreated: number;
  misfires: number;
  updatedAt: Date;
}

export const schedulerStateSchema = new Schema<SchedulerStateDoc>(
  {
    _id: { type: String, required: true, maxlength: 100 },
    leaderId: { type: String, required: true, maxlength: 100 },
    token: { type: Number, required: true, min: 1 },
    lastTickAt: { type: Date, required: true },
    lagMs: { type: Number, required: true, min: 0 },
    runsCreated: { type: Number, required: true, min: 0, default: 0 },
    misfires: { type: Number, required: true, min: 0, default: 0 },
    updatedAt: { type: Date, required: true },
  },
  { collection: 'schedulerState', versionKey: false },
);
