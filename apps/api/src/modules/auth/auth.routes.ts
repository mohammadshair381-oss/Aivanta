import {
  apiRoutes,
  changePasswordRequestSchema,
  loginRequestSchema,
  loginSecondFactorSchema,
  meResponseSchema,
  registerRequestSchema,
  registrationStatusSchema,
  updateProfileRequestSchema,
} from '@triggerx/shared';
import { type AnyRoute, defineRoute, mustAuth } from '../../http/route';
import type { AuthService } from './auth.service';

export function authRoutes(auth: AuthService): AnyRoute[] {
  return [
    defineRoute({
      method: 'get',
      path: apiRoutes.auth.registration,
      summary: 'Whether sign-up is open, and whether the next account sets up the workspace',
      tag: 'Auth',
      access: 'public',
      response: { status: 200, schema: registrationStatusSchema },
      handler: async () => ({ body: await auth.registrationStatus() }),
    }),
    defineRoute({
      method: 'post',
      path: apiRoutes.auth.register,
      summary: 'Create an account and sign in (the first account becomes the workspace admin)',
      tag: 'Auth',
      access: 'public',
      rateLimit: 'auth',
      body: registerRequestSchema,
      response: { status: 201, schema: meResponseSchema },
      handler: async ({ body, req, res }) => ({ body: await auth.register(body, req, res) }),
    }),
    defineRoute({
      method: 'post',
      path: apiRoutes.auth.login,
      summary: 'Sign in with email and password',
      tag: 'Auth',
      access: 'public',
      rateLimit: 'auth',
      body: loginRequestSchema,
      response: { status: 200, schema: meResponseSchema },
      handler: async ({ body, req, res }) => ({ body: await auth.login(body, req, res) }),
    }),
    defineRoute({
      method: 'post',
      path: apiRoutes.auth.logout,
      summary: 'Sign out and invalidate the session',
      tag: 'Auth',
      access: 'authenticated',
      allow: ['mfa_pending', 'setup_pending'],
      sessionOnly: true,
      response: { status: 204 },
      handler: async ({ auth: caller, req, res }) => {
        await auth.logout(mustAuth(caller), req, res);
      },
    }),
    defineRoute({
      method: 'post',
      path: apiRoutes.loginSecondFactor,
      summary: 'Finish signing in with a code from the authenticator app or a recovery code',
      tag: 'Auth',
      access: 'authenticated',
      allow: ['mfa_pending'],
      sessionOnly: true,
      rateLimit: 'auth',
      body: loginSecondFactorSchema,
      response: { status: 200, schema: meResponseSchema },
      handler: async ({ body, auth: caller, req, res }) => ({
        body: await auth.loginSecondFactor(mustAuth(caller), body.code, req, res),
      }),
    }),
    defineRoute({
      method: 'get',
      path: apiRoutes.auth.me,
      summary: 'The signed-in user, their workspace and the CSRF token',
      tag: 'Auth',
      access: 'authenticated',
      allow: ['mfa_pending', 'setup_pending'],
      response: { status: 200, schema: meResponseSchema },
      handler: async ({ auth: caller }) => ({ body: await auth.me(mustAuth(caller)) }),
    }),
    defineRoute({
      method: 'patch',
      path: apiRoutes.profile,
      summary: 'Update your name and timezone',
      tag: 'Profile',
      access: 'authenticated',
      body: updateProfileRequestSchema,
      response: { status: 200, schema: meResponseSchema },
      handler: async ({ body, auth: caller, req }) => ({
        body: await auth.updateProfile(mustAuth(caller), body, req),
      }),
    }),
    defineRoute({
      method: 'post',
      path: apiRoutes.password,
      summary: 'Change your password (signs out your other sessions)',
      tag: 'Profile',
      access: 'authenticated',
      sessionOnly: true,
      rateLimit: 'auth',
      body: changePasswordRequestSchema,
      response: { status: 204 },
      handler: async ({ body, auth: caller, req }) => {
        await auth.changePassword(mustAuth(caller), body, req);
      },
    }),
  ];
}
