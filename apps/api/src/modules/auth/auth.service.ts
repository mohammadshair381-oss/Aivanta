import {
  BootstrapConflictError,
  DuplicateEmailError,
  type Repositories,
  type UserDoc,
  totpAad,
} from '@triggerx/db';
import { hashRecoveryCode, verifyTotp } from '@triggerx/core';
import {
  type ChangePasswordRequest,
  type LoginRequest,
  type MeResponse,
  type RegisterRequest,
  type RegistrationStatus,
  type Role,
  SECURITY_SETTINGS_KEY,
  type UpdateProfileRequest,
} from '@triggerx/shared';
import type { Request, Response } from 'express';
import type { ApiConfig } from '../../config';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  RateLimitedError,
  ServiceUnavailableError,
  UnauthorizedError,
} from '../../errors';
import type { AuthContext } from '../../http/auth-context';
import { sha256 } from '../../http/tokens';
import type { AuditLog } from '../audit';
import { toUserContract } from '../users/mapping';
import type { PasswordHasher } from './passwords';
import type { SessionService } from './sessions';

export const REGISTRATION_OPEN_KEY = 'auth.registrationOpen';
const BOOTSTRAP_WORKSPACE_NAME = 'My workspace';
// One message for every sign-in failure, so responses never reveal whether an account exists.
const INVALID_CREDENTIALS = 'Invalid email or password';
const LOCKED_OUT = 'Too many sign-in attempts. Try again in a few minutes.';

interface Deps {
  repos: Repositories;
  config: ApiConfig;
  sessions: SessionService;
  passwords: PasswordHasher;
  audit: AuditLog;
  now?: () => Date;
}

export { totpAad };

export function createAuthService({
  repos,
  config,
  sessions,
  passwords,
  audit,
  now = () => new Date(),
}: Deps) {
  function decryptTotpSecret(encrypted: string, userId: string): string {
    if (!config.keyring)
      throw new ServiceUnavailableError('Secret encryption is not configured on the server.');
    return config.keyring.decrypt(encrypted, totpAad(userId));
  }

  const throttleKey = (email: string) => `login:${sha256(email.trim().toLowerCase())}`;

  async function meResponse(
    user: UserDoc,
    workspaceId: string,
    role: Role,
    csrfToken: string,
    security: MeResponse['security'] = {
      mfaPending: false,
      twoFactorEnabled: Boolean(user.totpEnabledAt),
      twoFactorSetupRequired: false,
    },
  ): Promise<MeResponse> {
    const workspace = await repos.identity.getDefaultWorkspace();
    return {
      user: toUserContract(user, role),
      workspace: {
        id: workspaceId,
        name: workspace && workspace._id.toString() === workspaceId ? workspace.name : 'Workspace',
      },
      csrfToken,
      security,
    };
  }

  const twoFactorRequired = async (workspaceId: string) =>
    Boolean(
      (await repos.settings.get<{ require2fa?: boolean }>({ workspaceId }, SECURITY_SETTINGS_KEY, {}))
        .require2fa,
    );

  async function startSession(user: UserDoc, workspaceId: string, role: Role, req: Request, res: Response) {
    // With 2FA on, the password alone opens a session that can only take the second factor.
    const mfaPending = Boolean(user.totpEnabledAt);
    const session = await sessions.create(user, workspaceId, req, mfaPending);
    sessions.setCookie(res, session);
    return meResponse(user, workspaceId, role, session.csrfToken, {
      mfaPending,
      twoFactorEnabled: mfaPending,
      twoFactorSetupRequired: !mfaPending && (await twoFactorRequired(workspaceId)),
    });
  }

  async function defaultWorkspaceId(): Promise<string | null> {
    const workspace = await repos.identity.getDefaultWorkspace();
    return workspace ? workspace._id.toString() : null;
  }

  async function registrationStatus(): Promise<RegistrationStatus> {
    const bootstrap = (await repos.identity.countUsers()) === 0;
    if (bootstrap) return { bootstrap: true, open: true };
    const workspaceId = await defaultWorkspaceId();
    const open = workspaceId
      ? await repos.settings.get({ workspaceId }, REGISTRATION_OPEN_KEY, false)
      : false;
    return { bootstrap: false, open };
  }

  return {
    registrationStatus,

    /** First account bootstraps the workspace as admin; later sign-ups need open registration (viewer). */
    async register(input: RegisterRequest, req: Request, res: Response): Promise<MeResponse> {
      const passwordHash = await passwords.hash(input.password);
      const newUser = { email: input.email, name: input.name, passwordHash, timezone: 'UTC' };

      if ((await repos.identity.countUsers()) === 0) {
        try {
          const { workspace, user } = await repos.identity.bootstrapWorkspace({
            workspaceName: BOOTSTRAP_WORKSPACE_NAME,
            user: newUser,
          });
          const workspaceId = workspace._id.toString();
          await audit.record(workspaceId, req, {
            actorUserId: user._id,
            action: 'workspace.bootstrap',
            outcome: 'success',
            targetType: 'workspace',
            targetId: workspaceId,
          });
          await audit.record(workspaceId, req, {
            actorUserId: user._id,
            action: 'user.register',
            outcome: 'success',
            targetType: 'user',
            targetId: user._id.toString(),
            metadata: { role: 'admin' },
          });
          return startSession(user, workspaceId, 'admin', req, res);
        } catch (err) {
          if (err instanceof DuplicateEmailError) throw new ConflictError(err.message);
          // Someone else completed setup first: continue as a normal registration.
          if (!(err instanceof BootstrapConflictError)) throw err;
        }
      }

      const status = await registrationStatus();
      const workspaceId = await defaultWorkspaceId();
      if (!status.open || !workspaceId) {
        throw new ForbiddenError(
          'Registration is closed. Ask a workspace admin to create an account for you.',
        );
      }
      let user: UserDoc;
      try {
        user = await repos.identity.createUser(newUser);
      } catch (err) {
        if (err instanceof DuplicateEmailError) throw new ConflictError(err.message);
        throw err;
      }
      await repos.identity.createMembership({ workspaceId }, user._id, 'viewer');
      await audit.record(workspaceId, req, {
        actorUserId: user._id,
        action: 'user.register',
        outcome: 'success',
        targetType: 'user',
        targetId: user._id.toString(),
        metadata: { role: 'viewer' },
      });
      return startSession(user, workspaceId, 'viewer', req, res);
    },

    async login(input: LoginRequest, req: Request, res: Response): Promise<MeResponse> {
      const key = throttleKey(input.email);
      const at = now();
      const throttle = await repos.counters.get(key);
      if (throttle?.lockedUntil && throttle.lockedUntil > at) throw new RateLimitedError(LOCKED_OUT);

      const user = await repos.identity.findUserByEmail(input.email, { withPassword: true });
      const memberships = user ? await repos.identity.findMembershipsForUser(user._id) : [];
      const membership = memberships[0];
      const passwordOk = user
        ? await passwords.verify(user.passwordHash, input.password)
        : await passwords.verifyAgainstDummy(input.password);

      if (!user || !passwordOk || user.status !== 'active' || !membership) {
        const state = await repos.counters.hit(key, config.loginThrottle.windowMs, at);
        const workspaceId = membership?.workspaceId.toString() ?? (await defaultWorkspaceId());
        const reason = !user
          ? 'unknown_email'
          : !passwordOk
            ? 'bad_password'
            : user.status !== 'active'
              ? 'disabled'
              : 'no_membership';
        await audit.record(workspaceId, req, {
          actorUserId: user?._id ?? null,
          action: 'user.login',
          outcome: 'failure',
          targetType: 'user',
          targetId: user?._id.toString() ?? null,
          metadata: { reason },
        });
        if (state.count >= config.loginThrottle.maxFailures) {
          await repos.counters.lock(key, new Date(at.getTime() + config.loginThrottle.lockoutMs));
          await audit.record(workspaceId, req, {
            actorUserId: null,
            action: 'user.lockout',
            outcome: 'failure',
            targetType: 'user',
            targetId: user?._id.toString() ?? null,
            metadata: { failures: state.count },
          });
          throw new RateLimitedError(LOCKED_OUT);
        }
        throw new UnauthorizedError(INVALID_CREDENTIALS);
      }

      await repos.counters.reset(key);
      await repos.identity.updateUser(user._id, { lastLoginAt: at });
      const workspaceId = membership.workspaceId.toString();
      await audit.record(workspaceId, req, {
        actorUserId: user._id,
        action: 'user.login',
        outcome: 'success',
        targetType: 'user',
        targetId: user._id.toString(),
      });
      return startSession({ ...user, lastLoginAt: at }, workspaceId, membership.role, req, res);
    },

    /**
     * Second sign-in step (P11-07): a code from the authenticator app or an unused recovery code.
     * Wrong codes count like wrong passwords; too many end the half-finished session.
     */
    async loginSecondFactor(
      auth: AuthContext,
      code: string,
      req: Request,
      res: Response,
    ): Promise<MeResponse> {
      if (!auth.mfaPending || !auth.sessionId)
        throw new BadRequestError('There is no sign-in waiting for a code');
      const key = `2fa:${auth.userId}`;
      const at = now();
      const user = await repos.identity.findUserSecurity(auth.userId);
      let ok = false;
      let method: 'app' | 'recovery_code' = 'app';
      if (user?.totpSecret && /^\d{6}$/.test(code)) {
        const secret = decryptTotpSecret(user.totpSecret, auth.userId);
        const counter = verifyTotp(secret, code, at);
        ok = counter !== null && (await repos.identity.useTotpCounter(auth.userId, counter));
      } else if (user) {
        method = 'recovery_code';
        ok = await repos.identity.useRecoveryCode(auth.userId, hashRecoveryCode(code));
      }
      if (!ok) {
        const state = await repos.counters.hit(key, config.loginThrottle.windowMs, at);
        await audit.record(auth.workspaceId, req, {
          actorUserId: auth.userId,
          action: 'user.login_2fa',
          outcome: 'failure',
          targetType: 'user',
          targetId: auth.userId,
          metadata: { method },
        });
        if (state.count >= config.loginThrottle.maxFailures) {
          await repos.counters.reset(key);
          await repos.identity.deleteSession(auth.sessionId);
          sessions.clearCookie(res);
          throw new RateLimitedError(LOCKED_OUT);
        }
        // 400, not 401: the half-finished sign-in is still valid and may try again.
        throw new BadRequestError('That code is not valid');
      }
      await repos.counters.reset(key);
      await repos.identity.completeMfa(auth.sessionId);
      await audit.record(auth.workspaceId, req, {
        actorUserId: auth.userId,
        action: 'user.login_2fa',
        outcome: 'success',
        targetType: 'user',
        targetId: auth.userId,
        metadata: { method },
      });
      return meResponse(auth.user, auth.workspaceId, auth.role, auth.csrfToken);
    },

    async logout(auth: AuthContext, req: Request, res: Response): Promise<void> {
      if (auth.sessionId) await repos.identity.deleteSession(auth.sessionId);
      sessions.clearCookie(res);
      await audit.record(auth.workspaceId, req, {
        actorUserId: auth.userId,
        action: 'user.logout',
        outcome: 'success',
        targetType: 'user',
        targetId: auth.userId,
      });
    },

    me: (auth: AuthContext) =>
      meResponse(auth.user, auth.workspaceId, auth.role, auth.csrfToken, {
        mfaPending: auth.mfaPending,
        twoFactorEnabled: Boolean(auth.user.totpEnabledAt),
        twoFactorSetupRequired: auth.twoFactorSetupRequired,
      }),

    async updateProfile(auth: AuthContext, input: UpdateProfileRequest, req: Request): Promise<MeResponse> {
      const updated = await repos.identity.updateUser(auth.userId, {
        name: input.name,
        timezone: input.timezone,
      });
      if (!updated) throw new UnauthorizedError();
      await audit.record(auth.workspaceId, req, {
        actorUserId: auth.userId,
        action: 'user.update',
        outcome: 'success',
        targetType: 'user',
        targetId: auth.userId,
        metadata: { fields: ['name', 'timezone'], self: true },
      });
      return meResponse(updated, auth.workspaceId, auth.role, auth.csrfToken);
    },

    /** Changing your password signs out every other session. */
    async changePassword(auth: AuthContext, input: ChangePasswordRequest, req: Request): Promise<void> {
      const user = await repos.identity.findUserById(auth.userId, { withPassword: true });
      if (!user || !(await passwords.verify(user.passwordHash, input.currentPassword))) {
        await audit.record(auth.workspaceId, req, {
          actorUserId: auth.userId,
          action: 'user.password_change',
          outcome: 'failure',
          targetType: 'user',
          targetId: auth.userId,
          metadata: { reason: 'bad_current_password' },
        });
        throw new BadRequestError('Your current password is incorrect');
      }
      if (input.currentPassword === input.newPassword)
        throw new BadRequestError('Choose a password different from your current one');
      await repos.identity.updateUser(auth.userId, {
        passwordHash: await passwords.hash(input.newPassword),
        passwordChangedAt: now(),
      });
      await repos.identity.deleteSessionsForUser(auth.userId, auth.sessionId ?? undefined);
      await audit.record(auth.workspaceId, req, {
        actorUserId: auth.userId,
        action: 'user.password_change',
        outcome: 'success',
        targetType: 'user',
        targetId: auth.userId,
      });
    },
  };
}

export type AuthService = ReturnType<typeof createAuthService>;
