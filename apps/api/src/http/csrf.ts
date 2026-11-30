// CSRF protection for state-changing requests (P3-07), two layers:
//  1. Origin check — a browser request whose Origin is not an allowed web origin is rejected
//     (covers sign-in/registration, which have no session yet).
//  2. Synchronizer token — a cookie-authenticated request must echo the session's CSRF token in
//     the X-CSRF-Token header. Other sites cannot read that token, so they cannot forge requests.
import { CSRF_HEADER } from '@triggerx/shared';
import type { Request } from 'express';
import { ForbiddenError } from '../errors';
import { safeEqual } from './tokens';

export type CsrfGuard = (req: Request) => void;

export function createCsrfGuard(allowedOrigins: readonly string[]): CsrfGuard {
  const allowed = new Set(allowedOrigins.map((origin) => new URL(origin).origin));
  return (req) => {
    const origin = req.get('origin');
    if (origin !== undefined && !allowed.has(origin)) {
      throw new ForbiddenError('Cross-origin request rejected');
    }
    // Browsers flag cross-site requests even when they omit Origin.
    if (origin === undefined && req.get('sec-fetch-site') === 'cross-site') {
      throw new ForbiddenError('Cross-origin request rejected');
    }
    // API tokens are sent explicitly in a header, so a forged cross-site request cannot carry one.
    if (req.auth?.via === 'session') {
      const token = req.get(CSRF_HEADER);
      if (!token || !safeEqual(token, req.auth.csrfToken)) {
        throw new ForbiddenError('Missing or invalid CSRF token');
      }
    }
  };
}
