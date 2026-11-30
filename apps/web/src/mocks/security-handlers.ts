// Mock-mode emulation of account security (Phase 11): sessions, two-factor sign-in (the mock
// accepts code 123456), personal API tokens and the workspace 2FA requirement.
import {
  type MeResponse,
  type User,
  apiRoutes,
  createApiTokenSchema,
  disableTwoFactorSchema,
  enableTwoFactorSchema,
  loginSecondFactorSchema,
  regenerateRecoveryCodesSchema,
  routePattern,
  securitySettingsSchema,
} from '@triggerx/shared';
import { http, HttpResponse } from 'msw';
import type { MockFixtures } from './fixtures';
import { MOCK_TOTP_CODE } from './monitoring-fixtures';
import { errorResponse, validationError } from './responses';

export interface SessionControls {
  me: () => MeResponse;
  user: () => User | null;
  mfaPending: () => boolean;
  completeMfa: () => void;
}

interface Context {
  data: MockFixtures;
  at: (path: string) => string;
  wait: () => Promise<unknown>;
  session: SessionControls;
}

const MOCK_SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const recoveryCodes = () => Array.from({ length: 10 }, (_, i) => `mock${i}-code${i}`);

export function securityHandlers({ data, at, wait, session }: Context) {
  const sec = data.security;
  const usedRecovery = new Set<string>();
  const body = async (request: Request) => request.json().catch(() => null);

  return [
    http.post(at(apiRoutes.loginSecondFactor), async ({ request }) => {
      await wait();
      if (!session.mfaPending())
        return errorResponse(400, 'bad_request', 'There is no sign-in waiting for a code');
      const parsed = loginSecondFactorSchema.safeParse(await body(request));
      if (!parsed.success) return validationError(parsed.error);
      const code = parsed.data.code;
      const ok = code === MOCK_TOTP_CODE || (recoveryCodes().includes(code) && !usedRecovery.has(code));
      if (!ok) return errorResponse(400, 'bad_request', 'That code is not valid');
      if (code !== MOCK_TOTP_CODE) usedRecovery.add(code);
      session.completeMfa();
      return HttpResponse.json(session.me());
    }),

    http.get(at(apiRoutes.mySessions), async () => {
      await wait();
      return HttpResponse.json({ items: sec.sessions });
    }),
    http.delete(at(apiRoutes.myOtherSessions), async () => {
      await wait();
      sec.sessions = sec.sessions.filter((s) => s.current);
      return new HttpResponse(null, { status: 204 });
    }),
    http.delete(at(routePattern(apiRoutes.mySession)), async ({ params }) => {
      await wait();
      const before = sec.sessions.length;
      sec.sessions = sec.sessions.filter((s) => s.id !== params.id);
      return sec.sessions.length < before
        ? new HttpResponse(null, { status: 204 })
        : errorResponse(404, 'not_found', 'Session not found');
    }),

    http.get(at(apiRoutes.twoFactor), async () => {
      await wait();
      const id = session.user()?.id ?? '';
      const enabled = sec.twoFactorUsers.has(id);
      return HttpResponse.json({
        enabled,
        enabledAt: enabled ? new Date(Date.now() - 20 * 86_400_000).toISOString() : null,
        recoveryCodesLeft: enabled ? 10 - usedRecovery.size : 0,
        requiredByWorkspace: sec.require2fa,
      });
    }),
    http.post(at(apiRoutes.twoFactorSetup), async () => {
      await wait();
      const user = session.user();
      if (user && sec.twoFactorUsers.has(user.id))
        return errorResponse(409, 'conflict', 'Two-factor sign-in is already on; turn it off first');
      return HttpResponse.json({
        secret: MOCK_SECRET,
        otpauthUrl: `otpauth://totp/TriggerX:${encodeURIComponent(user?.email ?? '')}?secret=${MOCK_SECRET}&issuer=TriggerX`,
      });
    }),
    http.post(at(apiRoutes.twoFactorEnable), async ({ request }) => {
      await wait();
      const parsed = enableTwoFactorSchema.safeParse(await body(request));
      if (!parsed.success) return validationError(parsed.error);
      if (parsed.data.code !== MOCK_TOTP_CODE)
        return errorResponse(
          400,
          'bad_request',
          'That code does not match; check the time on your phone and try again',
        );
      const user = session.user();
      if (user) sec.twoFactorUsers.add(user.id);
      usedRecovery.clear();
      return HttpResponse.json({ recoveryCodes: recoveryCodes() });
    }),
    http.post(at(apiRoutes.twoFactorDisable), async ({ request }) => {
      await wait();
      const parsed = disableTwoFactorSchema.safeParse(await body(request));
      if (!parsed.success) return validationError(parsed.error);
      if (sec.require2fa)
        return errorResponse(
          409,
          'conflict',
          'Your workspace requires two-factor sign-in, so it cannot be turned off',
        );
      const user = session.user();
      if (user) sec.twoFactorUsers.delete(user.id);
      return new HttpResponse(null, { status: 204 });
    }),
    http.post(at(apiRoutes.twoFactorRecoveryCodes), async ({ request }) => {
      await wait();
      const parsed = regenerateRecoveryCodesSchema.safeParse(await body(request));
      if (!parsed.success) return validationError(parsed.error);
      if (parsed.data.code !== MOCK_TOTP_CODE)
        return errorResponse(400, 'bad_request', 'That code is not valid');
      usedRecovery.clear();
      return HttpResponse.json({ recoveryCodes: recoveryCodes() });
    }),

    http.get(at(apiRoutes.apiTokens), async () => {
      await wait();
      return HttpResponse.json({ items: sec.tokens });
    }),
    http.post(at(apiRoutes.apiTokens), async ({ request }) => {
      await wait();
      const parsed = createApiTokenSchema.safeParse(await body(request));
      if (!parsed.success) return validationError(parsed.error);
      const secret = Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) =>
        b.toString(16).padStart(2, '0'),
      ).join('');
      const now = Date.now();
      const item = {
        id: `tok_${now.toString(36)}`,
        name: parsed.data.name,
        prefix: `tx_pat_${secret.slice(0, 4)}`,
        scopes: [...new Set(parsed.data.scopes)],
        expiresAt: parsed.data.expiresInDays
          ? new Date(now + parsed.data.expiresInDays * 86_400_000).toISOString()
          : null,
        revokedAt: null,
        lastUsedAt: null,
        createdAt: new Date(now).toISOString(),
      };
      sec.tokens.unshift(item);
      return HttpResponse.json({ token: `tx_pat_${secret}`, item }, { status: 201 });
    }),
    http.delete(at(routePattern(apiRoutes.apiToken)), async ({ params }) => {
      await wait();
      const token = sec.tokens.find((t) => t.id === params.id && !t.revokedAt);
      if (!token) return errorResponse(404, 'not_found', 'API token not found (or already revoked)');
      token.revokedAt = new Date().toISOString();
      return new HttpResponse(null, { status: 204 });
    }),

    http.get(at(apiRoutes.securitySettings), async () => {
      await wait();
      return HttpResponse.json({ require2fa: sec.require2fa });
    }),
    http.put(at(apiRoutes.securitySettings), async ({ request }) => {
      await wait();
      const parsed = securitySettingsSchema.safeParse(await body(request));
      if (!parsed.success) return validationError(parsed.error);
      sec.require2fa = parsed.data.require2fa;
      return HttpResponse.json(parsed.data);
    }),
  ];
}
