// Least privilege for the app's database user (security remediation, PROGRESS D9). The app needs
// only `readWrite` on its own database: it never manages users, other databases or collection
// rules. `pnpm db:ping` reports the roles the server says the connection has, and flags any extra.
import type { mongo } from 'mongoose';

export interface DatabaseRole {
  role: string;
  db: string;
}

export interface AccessReport {
  /** False on a server without authentication (the in-memory test database). */
  authenticated: boolean;
  user: string | null;
  roles: DatabaseRole[];
  /** Roles beyond `readWrite` on the app's database, as "role@db". */
  extra: string[];
  /** Authenticated with exactly `readWrite` on the app's database. */
  leastPrivilege: boolean;
}

export function assessAccess(
  users: Array<{ user: string; db: string }>,
  roles: DatabaseRole[],
  dbName: string,
): AccessReport {
  const extra = roles
    .filter((r) => !(r.role === 'readWrite' && r.db === dbName))
    .map((r) => `${r.role}@${r.db}`);
  const authenticated = users.length > 0;
  return {
    authenticated,
    user: users[0]?.user ?? null,
    roles,
    extra,
    leastPrivilege: authenticated && extra.length === 0 && roles.length > 0,
  };
}

/** What the server says this connection may do (`connectionStatus`, allowed for every user). */
export async function readAccess(db: mongo.Db, dbName: string): Promise<AccessReport> {
  const status = (await db.command({ connectionStatus: 1 })) as {
    authInfo?: {
      authenticatedUsers?: Array<{ user: string; db: string }>;
      authenticatedUserRoles?: DatabaseRole[];
    };
  };
  return assessAccess(
    status.authInfo?.authenticatedUsers ?? [],
    status.authInfo?.authenticatedUserRoles ?? [],
    dbName,
  );
}
