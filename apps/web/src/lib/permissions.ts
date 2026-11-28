import type { Role } from '@triggerx/shared';
import { useMe } from './api/hooks';

/**
 * What the signed-in member may do. The API enforces the same rules; the UI only hides controls
 * that would be rejected.
 */
export function usePermissions(): { role: Role | null; canEdit: boolean; isAdmin: boolean } {
  const role = useMe().data?.user.role ?? null;
  return { role, canEdit: role === 'admin' || role === 'editor', isAdmin: role === 'admin' };
}
