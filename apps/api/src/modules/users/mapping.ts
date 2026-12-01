import type { UserDoc } from '@aivanta/db';
import type { Role, User } from '@aivanta/shared';

export function toUserContract(
  user: Pick<UserDoc, '_id' | 'name' | 'email' | 'status' | 'timezone' | 'createdAt' | 'lastLoginAt'>,
  role: Role,
): User {
  return {
    id: user._id.toString(),
    name: user.name,
    email: user.email,
    role,
    status: user.status,
    timezone: user.timezone,
    createdAt: user.createdAt.toISOString(),
    lastLoginAt: user.lastLoginAt ? user.lastLoginAt.toISOString() : null,
  };
}
