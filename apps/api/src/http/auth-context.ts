import type { UserDoc } from '@triggerx/db';
import type { Role } from '@triggerx/shared';
import type { Types } from 'mongoose';

/** The authenticated caller, resolved from the session cookie on every request. */
export interface AuthContext {
  userId: string;
  workspaceId: string;
  role: Role;
  user: UserDoc;
  sessionId: Types.ObjectId;
  csrfToken: string;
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
