import { DuplicateEmailError, type Repositories, isObjectId } from '@triggerx/db';
import type {
  CreateUserRequest,
  ResetPasswordRequest,
  Role,
  UpdateUserRequest,
  User,
  WorkspaceSettings,
} from '@triggerx/shared';
import type { Request } from 'express';
import { BadRequestError, ConflictError, NotFoundError } from '../../errors';
import type { AuthContext } from '../../http/auth-context';
import type { AuditLog } from '../audit';
import { REGISTRATION_OPEN_KEY } from '../auth/auth.service';
import type { PasswordHasher } from '../auth/passwords';
import { ALLOW_PRIVATE_PROVIDERS_KEY } from '../providers/providers.service';
import { toUserContract } from './mapping';

interface Deps {
  repos: Repositories;
  passwords: PasswordHasher;
  audit: AuditLog;
}

const LAST_ADMIN = 'The workspace must keep at least one active admin';

export function createUsersService({ repos, passwords, audit }: Deps) {
  const ctx = (auth: AuthContext) => ({ workspaceId: auth.workspaceId });

  /** Load a member of the caller's workspace; anything else is "not found". */
  async function loadMember(auth: AuthContext, userId: string) {
    if (!isObjectId(userId)) throw new NotFoundError('User not found');
    const membership = await repos.identity.findMembership(ctx(auth), userId);
    const user = membership ? await repos.identity.findUserById(userId) : null;
    if (!membership || !user) throw new NotFoundError('User not found');
    return { user, role: membership.role as Role };
  }

  async function getWorkspaceSettings(auth: AuthContext): Promise<WorkspaceSettings> {
    return {
      registrationOpen: await repos.settings.get(ctx(auth), REGISTRATION_OPEN_KEY, false),
      allowPrivateNetworkProviders: await repos.settings.get(ctx(auth), ALLOW_PRIVATE_PROVIDERS_KEY, false),
    };
  }

  return {
    async list(auth: AuthContext): Promise<User[]> {
      const members = await repos.identity.listMembers(ctx(auth));
      return members.map((m) => toUserContract(m.user, m.role));
    },

    async create(
      auth: AuthContext,
      input: CreateUserRequest & { email: string },
      req: Request,
    ): Promise<User> {
      let user;
      try {
        user = await repos.identity.createUser({
          email: input.email,
          name: input.name,
          timezone: auth.user.timezone,
          passwordHash: await passwords.hash(input.password),
        });
      } catch (err) {
        if (err instanceof DuplicateEmailError) throw new ConflictError(err.message);
        throw err;
      }
      await repos.identity.createMembership(ctx(auth), user._id, input.role);
      await audit.record(auth.workspaceId, req, {
        actorUserId: auth.userId,
        action: 'user.create',
        outcome: 'success',
        targetType: 'user',
        targetId: user._id.toString(),
        metadata: { role: input.role },
      });
      return toUserContract(user, input.role);
    },

    async update(auth: AuthContext, userId: string, input: UpdateUserRequest, req: Request): Promise<User> {
      const { user, role } = await loadMember(auth, userId);
      const isSelf = user._id.toString() === auth.userId;
      if (isSelf && input.status === 'disabled')
        throw new BadRequestError('You cannot disable your own account');

      const losesAdmin =
        role === 'admin' &&
        user.status === 'active' &&
        ((input.role && input.role !== 'admin') || input.status === 'disabled');
      if (losesAdmin && (await repos.identity.countActiveAdmins(ctx(auth))) <= 1)
        throw new ConflictError(LAST_ADMIN);

      let current = user;
      if (input.name !== undefined || input.status !== undefined) {
        current =
          (await repos.identity.updateUser(user._id, {
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.status !== undefined ? { status: input.status } : {}),
          })) ?? user;
      }
      let currentRole = role;
      if (input.role && input.role !== role) {
        await repos.identity.setRole(ctx(auth), user._id, input.role);
        currentRole = input.role;
        await audit.record(auth.workspaceId, req, {
          actorUserId: auth.userId,
          action: 'user.role_change',
          outcome: 'success',
          targetType: 'user',
          targetId: userId,
          metadata: { from: role, to: input.role },
        });
      }
      if (input.status && input.status !== user.status) {
        // Disabling signs the member out everywhere immediately.
        if (input.status === 'disabled') await repos.identity.deleteSessionsForUser(user._id);
        await audit.record(auth.workspaceId, req, {
          actorUserId: auth.userId,
          action: input.status === 'disabled' ? 'user.disable' : 'user.enable',
          outcome: 'success',
          targetType: 'user',
          targetId: userId,
        });
      }
      if (input.name !== undefined && input.name !== user.name) {
        await audit.record(auth.workspaceId, req, {
          actorUserId: auth.userId,
          action: 'user.update',
          outcome: 'success',
          targetType: 'user',
          targetId: userId,
          metadata: { fields: ['name'] },
        });
      }
      return toUserContract(current, currentRole);
    },

    async resetPassword(
      auth: AuthContext,
      userId: string,
      input: ResetPasswordRequest,
      req: Request,
    ): Promise<void> {
      const { user } = await loadMember(auth, userId);
      await repos.identity.updateUser(user._id, {
        passwordHash: await passwords.hash(input.password),
        passwordChangedAt: new Date(),
      });
      await repos.identity.deleteSessionsForUser(user._id);
      await audit.record(auth.workspaceId, req, {
        actorUserId: auth.userId,
        action: 'user.password_reset',
        outcome: 'success',
        targetType: 'user',
        targetId: userId,
      });
    },

    getWorkspaceSettings,

    async updateWorkspaceSettings(
      auth: AuthContext,
      input: Partial<WorkspaceSettings>,
      req: Request,
    ): Promise<WorkspaceSettings> {
      if (input.registrationOpen !== undefined) {
        await repos.settings.set(ctx(auth), REGISTRATION_OPEN_KEY, input.registrationOpen, auth.userId);
        await audit.record(auth.workspaceId, req, {
          actorUserId: auth.userId,
          action: 'settings.update',
          outcome: 'success',
          targetType: 'setting',
          targetId: REGISTRATION_OPEN_KEY,
          metadata: { registrationOpen: input.registrationOpen },
        });
      }
      if (input.allowPrivateNetworkProviders !== undefined) {
        await repos.settings.set(
          ctx(auth),
          ALLOW_PRIVATE_PROVIDERS_KEY,
          input.allowPrivateNetworkProviders,
          auth.userId,
        );
        await audit.record(auth.workspaceId, req, {
          actorUserId: auth.userId,
          action: 'settings.update',
          outcome: 'success',
          targetType: 'setting',
          targetId: ALLOW_PRIVATE_PROVIDERS_KEY,
          metadata: { allowPrivateNetworkProviders: input.allowPrivateNetworkProviders },
        });
      }
      return getWorkspaceSettings(auth);
    },
  };
}

export type UsersService = ReturnType<typeof createUsersService>;
