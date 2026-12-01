// Personal API tokens (P11-06): `Authorization: Bearer tx_pat_…`. The token is looked up by its
// SHA-256 hash; revoked, expired or unknown tokens are refused outright (no fallback to the
// session cookie), and the caller acts with their role, limited by the token's scopes.
import type { Repositories } from '@aivanta/db';
import type { Role } from '@aivanta/shared';
import type { RequestHandler } from 'express';
import { UnauthorizedError } from '../errors';
import type { AuthContext } from './auth-context';
import { sha256 } from './tokens';

/** `tx` (from TriggerX) is kept: issued tokens, secret scanners and redaction rules match it (docs/REBRAND.md). */
export const API_TOKEN_PREFIX = 'tx_pat_';

export function apiTokenAuth(repos: Repositories, now: () => Date = () => new Date()): RequestHandler {
  return async (req, _res, next) => {
    const header = req.get('authorization');
    if (!header) return next();
    const match = /^Bearer\s+(tx_pat_[A-Za-z0-9_-]{20,100})$/.exec(header.trim());
    if (!match) throw new UnauthorizedError('Use "Authorization: Bearer tx_pat_…" with a personal API token');
    const token = await repos.apiTokens.findByHash(sha256(match[1] as string));
    const at = now();
    if (!token || token.revokedAt || (token.expiresAt && token.expiresAt <= at)) {
      throw new UnauthorizedError('This API token is not valid (revoked, expired or unknown)');
    }
    const workspaceId = token.workspaceId.toString();
    const [user, membership] = await Promise.all([
      repos.identity.findUserById(token.userId),
      repos.identity.findMembership({ workspaceId }, token.userId),
    ]);
    if (!user || user.status !== 'active' || !membership) {
      throw new UnauthorizedError('The owner of this API token can no longer sign in');
    }
    await repos.apiTokens.touch(token._id, at);
    const auth: AuthContext = {
      userId: user._id.toString(),
      workspaceId,
      role: membership.role as Role,
      user,
      via: 'token',
      sessionId: null,
      csrfToken: '',
      mfaPending: false,
      twoFactorSetupRequired: false,
      scopes: token.scopes,
    };
    req.auth = auth;
    next();
  };
}
