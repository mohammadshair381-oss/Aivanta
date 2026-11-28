// Tenancy and identity models (Phase 3): workspaces, users, memberships, sessions.
import { Schema, type Types } from 'mongoose';
import { workspaceScoped } from './workspace-scope';

export const ROLES = ['admin', 'editor', 'viewer'] as const;
export type RoleName = (typeof ROLES)[number];

export interface WorkspaceDoc {
  _id: Types.ObjectId;
  name: string;
  slug: string;
  createdAt: Date;
  updatedAt: Date;
}

export const workspaceSchema = new Schema<WorkspaceDoc>(
  {
    name: { type: String, required: true, trim: true, minlength: 1, maxlength: 100 },
    slug: { type: String, required: true, trim: true, lowercase: true, match: /^[a-z0-9-]{1,60}$/ },
  },
  { collection: 'workspaces', timestamps: true },
);
workspaceSchema.index({ slug: 1 }, { unique: true });

/** Users are global; their role in a workspace lives in `memberships`. */
export interface UserDoc {
  _id: Types.ObjectId;
  email: string;
  name: string;
  passwordHash: string;
  status: 'active' | 'disabled';
  timezone: string;
  lastLoginAt: Date | null;
  passwordChangedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export const userSchema = new Schema<UserDoc>(
  {
    email: { type: String, required: true, trim: true, lowercase: true, maxlength: 254 },
    name: { type: String, required: true, trim: true, minlength: 1, maxlength: 100 },
    // Never returned by default: queries must opt in with .select('+passwordHash').
    passwordHash: { type: String, required: true, select: false },
    status: { type: String, enum: ['active', 'disabled'], required: true, default: 'active' },
    timezone: { type: String, required: true, default: 'UTC', maxlength: 64 },
    lastLoginAt: { type: Date, default: null },
    passwordChangedAt: { type: Date, default: null },
  },
  { collection: 'users', timestamps: true },
);
userSchema.index({ email: 1 }, { unique: true });

export interface MembershipDoc {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  userId: Types.ObjectId;
  role: RoleName;
  createdAt: Date;
  updatedAt: Date;
}

export const membershipSchema = new Schema<MembershipDoc>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    role: { type: String, enum: ROLES, required: true },
  },
  { collection: 'memberships', timestamps: true },
);
membershipSchema.plugin(workspaceScoped);
membershipSchema.index({ workspaceId: 1, userId: 1 }, { unique: true });
membershipSchema.index({ workspaceId: 1, role: 1 });
membershipSchema.index({ userId: 1 });

/** Server-side session. The session token is stored only as a SHA-256 hash. */
export interface SessionDoc {
  _id: Types.ObjectId;
  tokenHash: string;
  /** Returned to the SPA; useless without the (hashed) session token. */
  csrfToken: string;
  userId: Types.ObjectId;
  workspaceId: Types.ObjectId;
  /** Sliding expiry; refreshed on activity. A TTL index removes expired sessions. */
  expiresAt: Date;
  /** Hard limit regardless of activity. */
  absoluteExpiresAt: Date;
  lastSeenAt: Date;
  ip: string | null;
  userAgent: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export const sessionSchema = new Schema<SessionDoc>(
  {
    tokenHash: { type: String, required: true },
    csrfToken: { type: String, required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    workspaceId: { type: Schema.Types.ObjectId, ref: 'Workspace', required: true },
    expiresAt: { type: Date, required: true },
    absoluteExpiresAt: { type: Date, required: true },
    lastSeenAt: { type: Date, required: true },
    ip: { type: String, default: null, maxlength: 64 },
    userAgent: { type: String, default: null, maxlength: 512 },
  },
  { collection: 'sessions', timestamps: true },
);
sessionSchema.index({ tokenHash: 1 }, { unique: true });
sessionSchema.index({ userId: 1 });
sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
