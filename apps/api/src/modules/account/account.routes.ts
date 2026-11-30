import {
  apiRoutes,
  apiTokenListSchema,
  createApiTokenSchema,
  createdApiTokenSchema,
  disableTwoFactorSchema,
  enableTwoFactorSchema,
  recoveryCodesSchema,
  regenerateRecoveryCodesSchema,
  routePattern,
  securitySettingsSchema,
  sessionListSchema,
  twoFactorSetupSchema,
  twoFactorStatusSchema,
} from '@triggerx/shared';
import { z } from 'zod';
import { type AnyRoute, defineRoute, mustAuth } from '../../http/route';
import type { AccountService } from './account.service';

const ADMIN = { roles: ['admin'] } as const;
const idParams = z.object({ id: z.string().min(1).max(64) });
/** Setting up 2FA must stay possible while the workspace demands it. */
const SETUP = { access: 'authenticated', allow: ['setup_pending'], sessionOnly: true } as const;

export function accountRoutes(account: AccountService): AnyRoute[] {
  return [
    defineRoute({
      method: 'get',
      path: apiRoutes.mySessions,
      summary: 'Your signed-in sessions',
      tag: 'Account',
      ...SETUP,
      response: { status: 200, schema: sessionListSchema },
      handler: async ({ auth }) => ({ body: await account.sessions(mustAuth(auth)) }),
    }),
    // Registered before ":id" so "others" is never read as a session id.
    defineRoute({
      method: 'delete',
      path: apiRoutes.myOtherSessions,
      summary: 'Sign out everywhere else',
      tag: 'Account',
      ...SETUP,
      response: { status: 204 },
      handler: async ({ auth, req }) => {
        await account.revokeOtherSessions(mustAuth(auth), req);
      },
    }),
    defineRoute({
      method: 'delete',
      path: routePattern(apiRoutes.mySession),
      summary: 'Sign out one session',
      tag: 'Account',
      ...SETUP,
      params: idParams,
      response: { status: 204 },
      handler: async ({ params, auth, req }) => {
        await account.revokeSession(mustAuth(auth), params.id, req);
      },
    }),
    defineRoute({
      method: 'get',
      path: apiRoutes.twoFactor,
      summary: 'Whether two-factor sign-in is on',
      tag: 'Account',
      ...SETUP,
      response: { status: 200, schema: twoFactorStatusSchema },
      handler: async ({ auth }) => ({ body: await account.twoFactorStatus(mustAuth(auth)) }),
    }),
    defineRoute({
      method: 'post',
      path: apiRoutes.twoFactorSetup,
      summary: 'Start two-factor setup: a new secret for your authenticator app',
      tag: 'Account',
      ...SETUP,
      rateLimit: 'auth',
      response: { status: 200, schema: twoFactorSetupSchema },
      handler: async ({ auth }) => ({ body: account.setup(mustAuth(auth)) }),
    }),
    defineRoute({
      method: 'post',
      path: apiRoutes.twoFactorEnable,
      summary: 'Turn on two-factor sign-in with a code from the app; returns recovery codes once',
      tag: 'Account',
      ...SETUP,
      rateLimit: 'auth',
      body: enableTwoFactorSchema,
      response: { status: 200, schema: recoveryCodesSchema },
      handler: async ({ body, auth, req }) => ({ body: await account.enable(mustAuth(auth), body, req) }),
    }),
    defineRoute({
      method: 'post',
      path: apiRoutes.twoFactorDisable,
      summary: 'Turn off two-factor sign-in (needs your password)',
      tag: 'Account',
      access: 'authenticated',
      sessionOnly: true,
      rateLimit: 'auth',
      body: disableTwoFactorSchema,
      response: { status: 204 },
      handler: async ({ body, auth, req }) => {
        await account.disable(mustAuth(auth), body.password, req);
      },
    }),
    defineRoute({
      method: 'post',
      path: apiRoutes.twoFactorRecoveryCodes,
      summary: 'Replace your recovery codes (needs a code from the app)',
      tag: 'Account',
      access: 'authenticated',
      sessionOnly: true,
      rateLimit: 'auth',
      body: regenerateRecoveryCodesSchema,
      response: { status: 200, schema: recoveryCodesSchema },
      handler: async ({ body, auth, req }) => ({
        body: await account.regenerateRecoveryCodes(mustAuth(auth), body.code, req),
      }),
    }),
    defineRoute({
      method: 'get',
      path: apiRoutes.apiTokens,
      summary: 'Your personal API tokens',
      tag: 'Account',
      access: 'authenticated',
      sessionOnly: true,
      response: { status: 200, schema: apiTokenListSchema },
      handler: async ({ auth }) => ({ body: await account.tokens(mustAuth(auth)) }),
    }),
    defineRoute({
      method: 'post',
      path: apiRoutes.apiTokens,
      summary: 'Create a personal API token (the full token is shown once)',
      tag: 'Account',
      access: 'authenticated',
      sessionOnly: true,
      body: createApiTokenSchema,
      response: { status: 201, schema: createdApiTokenSchema },
      handler: async ({ body, auth, req }) => ({
        body: await account.createToken(mustAuth(auth), body, req),
      }),
    }),
    defineRoute({
      method: 'delete',
      path: routePattern(apiRoutes.apiToken),
      summary: 'Revoke a personal API token',
      tag: 'Account',
      access: 'authenticated',
      sessionOnly: true,
      params: idParams,
      response: { status: 204 },
      handler: async ({ params, auth, req }) => {
        await account.revokeToken(mustAuth(auth), params.id, req);
      },
    }),
    defineRoute({
      method: 'get',
      path: apiRoutes.securitySettings,
      summary: 'Workspace security settings',
      tag: 'Settings',
      access: ADMIN,
      response: { status: 200, schema: securitySettingsSchema },
      handler: async ({ auth }) => ({ body: await account.getSecurity(mustAuth(auth)) }),
    }),
    defineRoute({
      method: 'put',
      path: apiRoutes.securitySettings,
      summary: 'Require two-factor sign-in for every member',
      tag: 'Settings',
      access: ADMIN,
      sessionOnly: true,
      body: securitySettingsSchema,
      response: { status: 200, schema: securitySettingsSchema },
      handler: async ({ body, auth, req }) => ({
        body: await account.setSecurity(mustAuth(auth), body, req),
      }),
    }),
  ];
}
