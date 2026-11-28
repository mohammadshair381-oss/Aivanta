import {
  apiRoutes,
  createUserRequestSchema,
  resetPasswordRequestSchema,
  routePattern,
  updateUserRequestSchema,
  updateWorkspaceSettingsSchema,
  userListSchema,
  userSchema,
  workspaceSettingsSchema,
} from '@triggerx/shared';
import { z } from 'zod';
import { type AnyRoute, defineRoute, mustAuth } from '../../http/route';
import type { UsersService } from './users.service';

const ADMIN = { roles: ['admin'] } as const;
const userIdParams = z.object({ id: z.string().min(1).max(64) });

export function usersRoutes(users: UsersService): AnyRoute[] {
  return [
    defineRoute({
      method: 'get',
      path: apiRoutes.users,
      summary: 'List workspace members',
      tag: 'Users',
      access: ADMIN,
      response: { status: 200, schema: userListSchema },
      handler: async ({ auth }) => {
        const items = await users.list(mustAuth(auth));
        return { body: { items, total: items.length, page: 1, pageSize: Math.max(items.length, 1) } };
      },
    }),
    defineRoute({
      method: 'post',
      path: apiRoutes.users,
      summary: 'Create a member with an initial password',
      tag: 'Users',
      access: ADMIN,
      body: createUserRequestSchema,
      response: { status: 201, schema: userSchema },
      handler: async ({ body, auth, req }) => ({ body: await users.create(mustAuth(auth), body, req) }),
    }),
    defineRoute({
      method: 'patch',
      path: routePattern(apiRoutes.user),
      summary: "Change a member's name, role or status",
      tag: 'Users',
      access: ADMIN,
      params: userIdParams,
      body: updateUserRequestSchema,
      response: { status: 200, schema: userSchema },
      handler: async ({ params, body, auth, req }) => ({
        body: await users.update(mustAuth(auth), params.id, body, req),
      }),
    }),
    defineRoute({
      method: 'post',
      path: routePattern(apiRoutes.userPassword),
      summary: "Set a member's password (signs them out everywhere)",
      tag: 'Users',
      access: ADMIN,
      params: userIdParams,
      body: resetPasswordRequestSchema,
      response: { status: 204 },
      handler: async ({ params, body, auth, req }) => {
        await users.resetPassword(mustAuth(auth), params.id, body, req);
      },
    }),
    defineRoute({
      method: 'get',
      path: apiRoutes.workspaceSettings,
      summary: 'Workspace settings',
      tag: 'Settings',
      access: ADMIN,
      response: { status: 200, schema: workspaceSettingsSchema },
      handler: async ({ auth }) => ({ body: await users.getWorkspaceSettings(mustAuth(auth)) }),
    }),
    defineRoute({
      method: 'patch',
      path: apiRoutes.workspaceSettings,
      summary: 'Update workspace settings (e.g. open registration)',
      tag: 'Settings',
      access: ADMIN,
      body: updateWorkspaceSettingsSchema,
      response: { status: 200, schema: workspaceSettingsSchema },
      handler: async ({ body, auth, req }) => ({
        body: await users.updateWorkspaceSettings(mustAuth(auth), body, req),
      }),
    }),
  ];
}
