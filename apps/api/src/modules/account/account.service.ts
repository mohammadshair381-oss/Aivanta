// Account security (P11-06, P11-07): your sessions, two-factor sign-in, personal API tokens, and
// the admin switch that requires 2FA for everyone.
import {
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  otpauthUrl,
  totpCounter,
  verifyTotp,
} from '@triggerx/core';
import { type ApiTokenDoc, type Repositories, isObjectId } from '@triggerx/db';
import {
  type ApiTokenInfo,
  type CreateApiToken,
  SECURITY_SETTINGS_KEY,
  type SecuritySettings,
  type SessionInfo,
  type TwoFactorStatus,
} from '@triggerx/shared';
import type { Request } from 'express';
import type { ApiConfig } from '../../config';
import { BadRequestError, ConflictError, NotFoundError, ServiceUnavailableError } from '../../errors';
import { API_TOKEN_PREFIX } from '../../http/api-token-auth';
import type { AuthContext } from '../../http/auth-context';
import { randomToken, sha256 } from '../../http/tokens';
import type { AuditLog } from '../audit';
import { totpAad } from '../auth/auth.service';
import type { PasswordHasher } from '../auth/passwords';
import type { SecuritySettingsCache } from '../auth/security-settings-cache';

interface Deps {
  repos: Repositories;
  config: ApiConfig;
  audit: AuditLog;
  passwords: PasswordHasher;
  now?: () => Date;
  /** Cleared when the setting changes, so this instance applies it at once. */
  securitySettings?: SecuritySettingsCache;
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

export const toApiToken = (doc: Omit<ApiTokenDoc, 'tokenHash'>): ApiTokenInfo => ({
  id: doc._id.toString(),
  name: doc.name,
  prefix: doc.prefix,
  scopes: doc.scopes,
  expiresAt: iso(doc.expiresAt),
  revokedAt: iso(doc.revokedAt),
  lastUsedAt: iso(doc.lastUsedAt),
  createdAt: doc.createdAt.toISOString(),
});

export function createAccountService({
  repos,
  config,
  audit,
  passwords,
  now = () => new Date(),
  securitySettings,
}: Deps) {
  const record = (auth: AuthContext, req: Request, action: string, metadata = {}) =>
    audit.record(auth.workspaceId, req, {
      actorUserId: auth.userId,
      action,
      outcome: 'success',
      targetType: 'user',
      targetId: auth.userId,
      metadata,
    });
  const keyring = () => {
    if (!config.keyring)
      throw new ServiceUnavailableError(
        'Secret encryption is not configured on the server (TRIGGERX_MASTER_KEY).',
      );
    return config.keyring;
  };
  const required = async (workspaceId: string) =>
    Boolean(
      (await repos.settings.get<Partial<SecuritySettings>>({ workspaceId }, SECURITY_SETTINGS_KEY, {}))
        .require2fa,
    );

  return {
    // ── Sessions ──
    async sessions(auth: AuthContext): Promise<{ items: SessionInfo[] }> {
      const items = await repos.identity.listSessionsForUser(auth.userId);
      return {
        items: items.map((s) => ({
          id: s._id.toString(),
          current: auth.sessionId?.equals(s._id) ?? false,
          createdAt: s.createdAt.toISOString(),
          lastSeenAt: s.lastSeenAt.toISOString(),
          ip: s.ip,
          userAgent: s.userAgent,
        })),
      };
    },

    async revokeSession(auth: AuthContext, id: string, req: Request) {
      if (!isObjectId(id) || !(await repos.identity.deleteSessionForUser(auth.userId, id))) {
        throw new NotFoundError('Session not found');
      }
      await record(auth, req, 'user.session_revoke', {
        sessionId: id,
        current: auth.sessionId?.toString() === id,
      });
    },

    async revokeOtherSessions(auth: AuthContext, req: Request) {
      await repos.identity.deleteSessionsForUser(auth.userId, auth.sessionId ?? undefined);
      await record(auth, req, 'user.session_revoke_others');
    },

    // ── Two-factor sign-in ──
    async twoFactorStatus(auth: AuthContext): Promise<TwoFactorStatus> {
      const user = await repos.identity.findUserSecurity(auth.userId);
      return {
        enabled: Boolean(user?.totpEnabledAt),
        enabledAt: iso(user?.totpEnabledAt ?? null),
        recoveryCodesLeft: user?.recoveryCodeHashes?.length ?? 0,
        requiredByWorkspace: await required(auth.workspaceId),
      };
    },

    /** Step 1: a new secret for the app (nothing is stored until a code proves it works). */
    setup: (auth: AuthContext) => {
      if (auth.user.totpEnabledAt)
        throw new ConflictError('Two-factor sign-in is already on; turn it off first');
      const secret = generateTotpSecret();
      return { secret, otpauthUrl: otpauthUrl('TriggerX', auth.user.email, secret) };
    },

    /** Step 2: a code for that secret turns 2FA on and returns one-time recovery codes. */
    async enable(auth: AuthContext, input: { secret: string; code: string }, req: Request) {
      if (auth.user.totpEnabledAt) throw new ConflictError('Two-factor sign-in is already on');
      const at = now();
      const counter = verifyTotp(input.secret, input.code, at);
      if (counter === null)
        throw new BadRequestError('That code does not match; check the time on your phone and try again');
      const codes = generateRecoveryCodes();
      await repos.identity.setTwoFactor(auth.userId, {
        secret: keyring().encrypt(input.secret, totpAad(auth.userId)),
        recoveryCodeHashes: codes.map(hashRecoveryCode),
        counter: Math.max(counter, totpCounter(at)),
        at,
      });
      await record(auth, req, 'user.2fa_enable');
      return { recoveryCodes: codes };
    },

    async disable(auth: AuthContext, password: string, req: Request) {
      if (await required(auth.workspaceId)) {
        throw new ConflictError('Your workspace requires two-factor sign-in, so it cannot be turned off');
      }
      const user = await repos.identity.findUserById(auth.userId, { withPassword: true });
      if (!user || !(await passwords.verify(user.passwordHash, password))) {
        throw new BadRequestError('Your password is incorrect');
      }
      await repos.identity.setTwoFactor(auth.userId, null);
      await record(auth, req, 'user.2fa_disable');
    },

    async regenerateRecoveryCodes(auth: AuthContext, code: string, req: Request) {
      const user = await repos.identity.findUserSecurity(auth.userId);
      if (!user?.totpSecret) throw new ConflictError('Turn on two-factor sign-in first');
      const counter = verifyTotp(keyring().decrypt(user.totpSecret, totpAad(auth.userId)), code, now());
      if (counter === null || !(await repos.identity.useTotpCounter(auth.userId, counter))) {
        throw new BadRequestError('That code is not valid');
      }
      const codes = generateRecoveryCodes();
      await repos.identity.setRecoveryCodes(auth.userId, codes.map(hashRecoveryCode));
      await record(auth, req, 'user.2fa_recovery_codes');
      return { recoveryCodes: codes };
    },

    // ── API tokens ──
    async tokens(auth: AuthContext) {
      return { items: (await repos.apiTokens.listForUser(auth, auth.userId)).map(toApiToken) };
    },

    async createToken(auth: AuthContext, input: CreateApiToken, req: Request) {
      const secret = randomToken(32);
      const token = `${API_TOKEN_PREFIX}${secret}`;
      const at = now();
      const doc = await repos.apiTokens.create(auth, {
        userId: auth.userId,
        name: input.name,
        prefix: `${API_TOKEN_PREFIX}${secret.slice(0, 4)}`,
        tokenHash: sha256(token),
        scopes: [...new Set(input.scopes)],
        expiresAt: input.expiresInDays ? new Date(at.getTime() + input.expiresInDays * 86_400_000) : null,
      });
      await audit.record(auth.workspaceId, req, {
        actorUserId: auth.userId,
        action: 'api_token.create',
        outcome: 'success',
        targetType: 'api_token',
        targetId: doc._id.toString(),
        metadata: { name: input.name, scopes: doc.scopes, expiresAt: iso(doc.expiresAt) },
      });
      return { token, item: toApiToken(doc) };
    },

    async revokeToken(auth: AuthContext, id: string, req: Request) {
      if (!isObjectId(id) || !(await repos.apiTokens.revoke(auth, auth.userId, id, now()))) {
        throw new NotFoundError('API token not found (or already revoked)');
      }
      await audit.record(auth.workspaceId, req, {
        actorUserId: auth.userId,
        action: 'api_token.revoke',
        outcome: 'success',
        targetType: 'api_token',
        targetId: id,
      });
    },

    // ── Workspace setting (admins) ──
    getSecurity: async (auth: AuthContext): Promise<SecuritySettings> => ({
      require2fa: await required(auth.workspaceId),
    }),

    async setSecurity(auth: AuthContext, value: SecuritySettings, req: Request) {
      await repos.settings.set(auth, SECURITY_SETTINGS_KEY, value, auth.userId);
      securitySettings?.invalidate(auth.workspaceId);
      await audit.record(auth.workspaceId, req, {
        actorUserId: auth.userId,
        action: 'settings.security_update',
        outcome: 'success',
        targetType: 'setting',
        targetId: SECURITY_SETTINGS_KEY,
        metadata: value,
      });
      return value;
    },
  };
}

export type AccountService = ReturnType<typeof createAccountService>;
