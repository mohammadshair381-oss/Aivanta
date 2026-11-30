import type { UserDoc } from '@triggerx/db';
import type { Role } from '@triggerx/shared';
import type { Types } from 'mongoose';

/** The authenticated caller, resolved from the session cookie on every request. */
export interface AuthContext {
  userId: string;
  workspaceId: string;
  role: Role;
  user: UserDoc;
  /** How the caller authenticated: the session cookie, or a personal API token (P11-06). */
  via: 'session' | 'token';
  /** Null for API tokens. */
  sessionId: Types.ObjectId | null;
  csrfToken: string;
  /** Password accepted, second factor still missing (P11-07). */
  mfaPending: boolean;
  /** The workspace requires 2FA and this account has none yet. */
  twoFactorSetupRequired: boolean;
  /** API tokens only: what the token may do. */
  scopes: Array<'read' | 'write'> | null;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace -- Express's documented augmentation point
  namespace Express {
    interface Request {
      /** Null when the request carries no valid session. */
      auth: AuthContext | null;
    }
  }
}
