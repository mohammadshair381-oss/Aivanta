// CSRF protection for state-changing requests (P3-07), two layers:
//  1. Origin check — a browser request whose Origin is not an allowed web origin (or that the
//     browser flags as cross-site) is rejected. This runs on every state-changing route.
//  2. Synchronizer token — a cookie-authenticated request must echo the session's CSRF token in
//     the X-CSRF-Token header. Other sites cannot read that token, so they cannot forge requests.
// Public routes (sign-in and sign-up) skip layer 2: they act on no session, and the dashboard may
// not have the token. A browser can still hold a valid tx_session cookie while the dashboard thinks
// it is signed out; requiring that session's token would reject every sign-in with 403. The Origin
// check still guards them against login CSRF.
import { CSRF_HEADER } from '@aivanta/shared';
import type { Request } from 'express';
import { ForbiddenError } from '../errors';
import { safeEqual } from './tokens';

export interface CsrfOptions {
  /** Require the session's synchronizer token from cookie-authenticated callers. Default true. */
  sessionToken?: boolean;
}

export type CsrfGuard = (req: Request, options?: CsrfOptions) => void;

export function createCsrfGuard(allowedOrigins: readonly string[]): CsrfGuard {
  const allowed = new Set(allowedOrigins.map((origin) => new URL(origin).origin));
  return (req, { sessionToken = true } = {}) => {
    const origin = req.get('origin');
    if (origin !== undefined && !allowed.has(origin)) {
      throw new ForbiddenError('Cross-origin request rejected');
    }
    // Browsers flag cross-site requests even when they omit Origin.
    if (origin === undefined && req.get('sec-fetch-site') === 'cross-site') {
      throw new ForbiddenError('Cross-origin request rejected');
    }
    // API tokens are sent explicitly in a header, so a forged cross-site request cannot carry one.
    if (sessionToken && req.auth?.via === 'session') {
      const token = req.get(CSRF_HEADER);
      if (!token || !safeEqual(token, req.auth.csrfToken)) {
        throw new ForbiddenError('Missing or invalid CSRF token');
      }
    }
  };
}
