import { type Repositories, type UserDoc, toObjectId } from '@triggerx/db';
import type { Role } from '@triggerx/shared';
import type { Request, RequestHandler, Response } from 'express';
import type { ApiConfig } from '../../config';
import type { AuthContext } from '../../http/auth-context';
import { randomToken, sha256 } from '../../http/tokens';
import { type SecuritySettingsCache, createSecuritySettingsCache } from './security-settings-cache';

export interface SessionServiceDeps {
  repos: Repositories;
  config: ApiConfig;
  now?: () => Date;
  /** Shared with the account service so a settings change applies at once on this instance. */
  securitySettings?: SecuritySettingsCache;
}

export interface CreatedSession {
  token: string;
  csrfToken: string;
  absoluteExpiresAt: Date;
}

export function createSessionService({
  repos,
  config,
  now = () => new Date(),
  securitySettings = createSecuritySettingsCache(repos),
}: SessionServiceDeps) {
  const { session: settings } = config;

  const cookieOptions = (expires?: Date) => ({
    httpOnly: true,
    secure: settings.cookieSecure,
    sameSite: 'lax' as const,
    path: '/',
    ...(expires ? { expires } : {}),
  });

  return {
    async create(
      user: UserDoc,
      workspaceId: string,
      req: Request,
      mfaPending = false,
    ): Promise<CreatedSession> {
      const token = randomToken();
      const csrfToken = randomToken();
      const issuedAt = now();
      const absoluteExpiresAt = new Date(issuedAt.getTime() + settings.maxAgeMs);
      await repos.identity.createSession({
        tokenHash: sha256(token),
        csrfToken,
        userId: user._id,
        workspaceId: toObjectId(workspaceId),
        expiresAt: new Date(
          Math.min(issuedAt.getTime() + settings.idleTimeoutMs, absoluteExpiresAt.getTime()),
        ),
        absoluteExpiresAt,
        lastSeenAt: issuedAt,
        ip: req.ip ?? null,
        userAgent: req.get('user-agent')?.slice(0, 512) ?? null,
        mfaPending,
      });
      return { token, csrfToken, absoluteExpiresAt };
    },

    setCookie(res: Response, session: CreatedSession) {
      res.cookie(settings.cookieName, session.token, cookieOptions(session.absoluteExpiresAt));
    },

    clearCookie(res: Response) {
      res.clearCookie(settings.cookieName, cookieOptions());
    },

    /**
     * Resolve the caller from the session cookie. Expired, revoked or orphaned sessions are
     * removed and the cookie is cleared; the request then continues as anonymous.
     */
    middleware(): RequestHandler {
      return async (req, res, next) => {
        // An API token already identified the caller; the cookie is not consulted as well.
        if (req.auth?.via === 'token') return next();
        req.auth = null;
        const token: unknown = req.cookies?.[settings.cookieName];
        if (typeof token !== 'string' || token.length < 20 || token.length > 100) return next();

        const session = await repos.identity.findSessionByTokenHash(sha256(token));
        const at = now();
        const invalidate = async () => {
          if (session) await repos.identity.deleteSession(session._id);
          res.clearCookie(settings.cookieName, cookieOptions());
        };
        if (!session || session.expiresAt <= at || session.absoluteExpiresAt <= at) {
          await invalidate();
          return next();
        }

        const workspaceId = session.workspaceId.toString();
        const [user, membership] = await Promise.all([
          repos.identity.findUserById(session.userId),
          repos.identity.findMembership({ workspaceId }, session.userId),
        ]);
        if (!user || user.status !== 'active' || !membership) {
          await invalidate();
          return next();
        }

        // Sliding expiry, written at most once per touch interval.
        if (at.getTime() - session.lastSeenAt.getTime() >= settings.touchIntervalMs) {
          await repos.identity.touchSession(session._id, {
            lastSeenAt: at,
            expiresAt: new Date(
              Math.min(at.getTime() + settings.idleTimeoutMs, session.absoluteExpiresAt.getTime()),
            ),
          });
        }

        const require2fa = await securitySettings.requires2fa(workspaceId);
        const auth: AuthContext = {
          userId: user._id.toString(),
          workspaceId,
          role: membership.role as Role,
          user,
          via: 'session',
          sessionId: session._id,
          csrfToken: session.csrfToken,
          mfaPending: session.mfaPending === true,
          twoFactorSetupRequired: require2fa && !user.totpEnabledAt,
          scopes: null,
        };
        req.auth = auth;
        next();
      };
    },
  };
}

export type SessionService = ReturnType<typeof createSessionService>;
