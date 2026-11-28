import { CSRF_HEADER, apiRoutes } from '@triggerx/shared';
import { screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it } from 'vitest';
import { apiRequestVoid } from '@/lib/api/client';
import { useUsers } from '@/lib/api/hooks';
import { setCsrfToken } from '@/lib/api/session';
import { renderRoutes } from '@/test/render';
import { apiUrl, server } from '@/test/server';
import { RequireAuth, safeReturnTo } from './require-auth';

afterEach(() => setCsrfToken(''));

const unauthorized = () =>
  HttpResponse.json(
    { error: { code: 'unauthorized', message: 'Sign in to continue', requestId: 'r1' } },
    { status: 401 },
  );

function UsersProbe() {
  const users = useUsers();
  return <p>{users.data ? `members: ${users.data.items.length}` : 'loading members'}</p>;
}

const routes = (protectedElement: React.ReactNode) => [
  { path: '/login', element: <p>Login page</p> },
  { path: '/settings/users', element: <RequireAuth>{protectedElement}</RequireAuth> },
];

describe('RequireAuth', () => {
  it('renders the protected page for a signed-in user', async () => {
    renderRoutes(routes(<p>Secret page</p>), '/settings/users');
    expect(await screen.findByText('Secret page')).toBeTruthy();
  });

  it('sends anonymous visitors to sign-in with a return path', async () => {
    server.use(http.get(apiUrl(apiRoutes.auth.me), unauthorized));
    const { router } = renderRoutes(routes(<p>Secret page</p>), '/settings/users?tab=1');
    expect(await screen.findByText('Login page')).toBeTruthy();
    expect(router.state.location.search).toBe(`?returnTo=${encodeURIComponent('/settings/users?tab=1')}`);
    expect(screen.queryByText('Secret page')).toBeNull();
  });

  it('treats a 401 from any request after sign-in as an expired session', async () => {
    server.use(http.get(apiUrl(apiRoutes.users), unauthorized));
    const { router } = renderRoutes(routes(<UsersProbe />), '/settings/users');
    expect(await screen.findByText('Login page')).toBeTruthy();
    await waitFor(() => expect(router.state.location.search).toContain('expired=1'));
    expect(router.state.location.search).toContain(encodeURIComponent('/settings/users'));
  });
});

describe('safeReturnTo', () => {
  it('only accepts same-site relative paths', () => {
    expect(safeReturnTo('/runs?status=failed')).toBe('/runs?status=failed');
    for (const unsafe of [
      '//evil.example',
      '/\\evil.example',
      'https://evil.example',
      'javascript:alert(1)',
      '',
      null,
    ]) {
      expect(safeReturnTo(unsafe)).toBeNull();
    }
  });
});

describe('CSRF header', () => {
  it('is sent on state-changing requests', async () => {
    const seen: Record<string, string | null> = {};
    server.use(
      http.post(apiUrl(apiRoutes.auth.logout), ({ request }) => {
        seen.post = request.headers.get(CSRF_HEADER);
        return new HttpResponse(null, { status: 204 });
      }),
    );
    setCsrfToken('token-from-session-response');
    await apiRequestVoid(apiRoutes.auth.logout, { method: 'POST' });
    expect(seen.post).toBe('token-from-session-response');
  });
});
