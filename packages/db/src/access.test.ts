import { describe, expect, it } from 'vitest';
import { assessAccess } from './access';

const user = [{ user: 'aivanta_app', db: 'admin' }];

describe('assessAccess (least privilege, D9)', () => {
  it('accepts exactly readWrite on the app database', () => {
    expect(assessAccess(user, [{ role: 'readWrite', db: 'aivanta' }], 'aivanta')).toEqual({
      authenticated: true,
      user: 'aivanta_app',
      roles: [{ role: 'readWrite', db: 'aivanta' }],
      extra: [],
      leastPrivilege: true,
    });
  });

  it('flags admin roles, other databases and broader roles', () => {
    expect(assessAccess(user, [{ role: 'atlasAdmin', db: 'admin' }], 'aivanta')).toMatchObject({
      leastPrivilege: false,
      extra: ['atlasAdmin@admin'],
    });
    expect(
      assessAccess(
        user,
        [
          { role: 'readWrite', db: 'aivanta' },
          { role: 'readWrite', db: 'other' },
          { role: 'dbAdmin', db: 'aivanta' },
          { role: 'readWriteAnyDatabase', db: 'admin' },
        ],
        'aivanta',
      ).extra,
    ).toEqual(['readWrite@other', 'dbAdmin@aivanta', 'readWriteAnyDatabase@admin']);
  });

  it('never calls an unauthenticated or role-less connection least privilege', () => {
    expect(assessAccess([], [], 'aivanta')).toMatchObject({ authenticated: false, leastPrivilege: false });
    expect(assessAccess(user, [], 'aivanta').leastPrivilege).toBe(false);
  });
});
