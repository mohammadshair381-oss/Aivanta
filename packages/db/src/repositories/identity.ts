import type { Types } from 'mongoose';
import type { Database } from '../connection';
import type { MembershipDoc, RoleName, SessionDoc, UserDoc, WorkspaceDoc } from '../models';
import { type WorkspaceContext, toObjectId } from './ids';

export const DEFAULT_WORKSPACE_SLUG = 'default';

export class BootstrapConflictError extends Error {
  constructor() {
    super('The workspace has already been set up');
    this.name = 'BootstrapConflictError';
  }
}

export class DuplicateEmailError extends Error {
  constructor() {
    super('An account with this email already exists');
    this.name = 'DuplicateEmailError';
  }
}

const isDuplicateKey = (err: unknown) => (err as { code?: number }).code === 11000;

export interface MemberRecord {
  user: UserDoc;
  role: RoleName;
}

export function createIdentityRepository(db: Database) {
  const { User, Workspace, Membership, Session } = db.models;
  const ws = (ctx: WorkspaceContext) => toObjectId(ctx.workspaceId);

  return {
    countUsers: () => User.countDocuments({}),

    findUserByEmail: (email: string, options: { withPassword?: boolean } = {}) => {
      const query = User.findOne({ email: email.trim().toLowerCase() });
      return (options.withPassword ? query.select('+passwordHash') : query).lean<UserDoc>();
    },

    findUserById: (id: string | Types.ObjectId, options: { withPassword?: boolean } = {}) => {
      const query = User.findById(toObjectId(id));
      return (options.withPassword ? query.select('+passwordHash') : query).lean<UserDoc>();
    },

    async createUser(input: Pick<UserDoc, 'email' | 'name' | 'passwordHash' | 'timezone'>): Promise<UserDoc> {
      try {
        const created = await User.create(input);
        return created.toObject();
      } catch (err) {
        if (isDuplicateKey(err)) throw new DuplicateEmailError();
        throw err;
      }
    },

    updateUser: (
      id: string | Types.ObjectId,
      patch: Partial<
        Pick<UserDoc, 'name' | 'timezone' | 'status' | 'passwordHash' | 'lastLoginAt' | 'passwordChangedAt'>
      >,
    ) => User.findByIdAndUpdate(toObjectId(id), { $set: patch }, { returnDocument: 'after' }).lean<UserDoc>(),

    getDefaultWorkspace: () => Workspace.findOne({ slug: DEFAULT_WORKSPACE_SLUG }).lean<WorkspaceDoc>(),

    /**
     * First-run setup: create the default workspace, the first user and their admin membership
     * atomically. A concurrent second bootstrap fails on the unique workspace slug.
     */
    async bootstrapWorkspace(input: {
      workspaceName: string;
      user: Pick<UserDoc, 'email' | 'name' | 'passwordHash' | 'timezone'>;
    }): Promise<{ workspace: WorkspaceDoc; user: UserDoc }> {
      const session = await db.connection.startSession();
      try {
        let result: { workspace: WorkspaceDoc; user: UserDoc } | undefined;
        await session.withTransaction(async () => {
          const [workspace] = await Workspace.create(
            [{ name: input.workspaceName, slug: DEFAULT_WORKSPACE_SLUG }],
            { session },
          );
          const [user] = await User.create([input.user], { session });
          if (!workspace || !user) throw new Error('bootstrap insert failed');
          await Membership.create([{ workspaceId: workspace._id, userId: user._id, role: 'admin' }], {
            session,
          });
          result = { workspace: workspace.toObject(), user: user.toObject() };
        });
        if (!result) throw new Error('bootstrap transaction did not complete');
        return result;
      } catch (err) {
        if (isDuplicateKey(err)) {
          const message = String((err as Error).message);
          throw message.includes('email') ? new DuplicateEmailError() : new BootstrapConflictError();
        }
        throw err;
      } finally {
        await session.endSession();
      }
    },

    findMembership: (ctx: WorkspaceContext, userId: string | Types.ObjectId) =>
      Membership.findOne({ workspaceId: ws(ctx), userId: toObjectId(userId) }).lean<MembershipDoc>(),

    /** All memberships of a user across workspaces (deliberately cross-workspace). */
    findMembershipsForUser: (userId: string | Types.ObjectId) =>
      Membership.find({ userId: toObjectId(userId) })
        .setOptions({ crossWorkspace: true })
        .sort({ createdAt: 1 })
        .lean<MembershipDoc[]>(),

    async createMembership(ctx: WorkspaceContext, userId: string | Types.ObjectId, role: RoleName) {
      const created = await Membership.create({ workspaceId: ws(ctx), userId: toObjectId(userId), role });
      return created.toObject();
    },

    setRole: (ctx: WorkspaceContext, userId: string | Types.ObjectId, role: RoleName) =>
      Membership.findOneAndUpdate(
        { workspaceId: ws(ctx), userId: toObjectId(userId) },
        { $set: { role } },
        { returnDocument: 'after' },
      ).lean<MembershipDoc>(),

    /** Active admins of the workspace (used to prevent removing the last one). */
    async countActiveAdmins(ctx: WorkspaceContext): Promise<number> {
      const rows = await Membership.aggregate<{ n: number }>([
        { $match: { workspaceId: ws(ctx), role: 'admin' } },
        { $lookup: { from: 'users', localField: 'userId', foreignField: '_id', as: 'user' } },
        { $match: { 'user.status': 'active' } },
        { $count: 'n' },
      ]);
      return rows[0]?.n ?? 0;
    },

    async listMembers(ctx: WorkspaceContext): Promise<MemberRecord[]> {
      const rows = await Membership.aggregate<{ role: RoleName; user: UserDoc }>([
        { $match: { workspaceId: ws(ctx) } },
        { $lookup: { from: 'users', localField: 'userId', foreignField: '_id', as: 'user' } },
        { $unwind: '$user' },
        {
          $project: {
            role: 1,
            user: {
              _id: 1,
              email: 1,
              name: 1,
              status: 1,
              timezone: 1,
              lastLoginAt: 1,
              createdAt: 1,
              updatedAt: 1,
            },
          },
        },
        { $sort: { 'user.name': 1 } },
      ]);
      return rows;
    },

    // --- sessions ---------------------------------------------------------------------------
    async createSession(input: Omit<SessionDoc, '_id' | 'createdAt' | 'updatedAt'>): Promise<SessionDoc> {
      const created = await Session.create(input);
      return created.toObject();
    },

    findSessionByTokenHash: (tokenHash: string) => Session.findOne({ tokenHash }).lean<SessionDoc>(),

    touchSession: (id: Types.ObjectId, patch: Pick<SessionDoc, 'expiresAt' | 'lastSeenAt'>) =>
      Session.updateOne({ _id: id }, { $set: patch }),

    deleteSession: (id: Types.ObjectId) => Session.deleteOne({ _id: id }),

    /** Revoke every session of a user, optionally keeping one (e.g. the current one). */
    deleteSessionsForUser: (userId: string | Types.ObjectId, exceptSessionId?: Types.ObjectId) =>
      Session.deleteMany({
        userId: toObjectId(userId),
        // Code-authored operator: mark it trusted so sanitizeFilter (which strips user-supplied
        // operators) leaves it intact.
        ...(exceptSessionId ? { _id: db.mongoose.trusted({ $ne: exceptSessionId }) } : {}),
      }),
  };
}

export type IdentityRepository = ReturnType<typeof createIdentityRepository>;
