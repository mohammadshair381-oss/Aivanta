import { useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router';
import { ErrorState, PageSkeleton } from '@/components/common/states';
import { ApiRequestError } from '@/lib/api/client';
import { useMe } from '@/lib/api/hooks';
import { onSessionExpired } from '@/lib/api/session';

export const TWO_FACTOR_SETUP_PATH = '/settings/security';

/** Only `/`-relative paths are accepted as return targets (no open redirects). */
export function safeReturnTo(value: string | null): string | null {
  return value && value.startsWith('/') && !value.startsWith('//') && !value.startsWith('/\\') ? value : null;
}

/** Protects the app shell: unauthenticated visitors go to sign-in and come back afterwards. */
export function RequireAuth({ children }: { children: ReactNode }) {
  const me = useMe();
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const here = `${location.pathname}${location.search}`;

  useEffect(
    () =>
      onSessionExpired(() => {
        queryClient.clear();
        navigate(`/login?expired=1&returnTo=${encodeURIComponent(here)}`, { replace: true });
      }),
    [navigate, queryClient, here],
  );

  if (me.isPending) {
    return (
      <div className="mx-auto w-full max-w-7xl p-6">
        <PageSkeleton />
      </div>
    );
  }
  if (me.error) {
    if (me.error instanceof ApiRequestError && me.error.status === 401) {
      return (
        <Navigate to={here === '/' ? '/login' : `/login?returnTo=${encodeURIComponent(here)}`} replace />
      );
    }
    return (
      <div className="mx-auto w-full max-w-lg p-6">
        <ErrorState title="Could not load your session" error={me.error} onRetry={() => void me.refetch()} />
      </div>
    );
  }
  // Password accepted, second factor still missing (P11-07): finish signing in first.
  if (me.data.security.mfaPending) {
    return <Navigate to={`/login?step=code&returnTo=${encodeURIComponent(here)}`} replace />;
  }
  // The workspace requires 2FA and this account has none: only the setup page is available.
  if (me.data.security.twoFactorSetupRequired && location.pathname !== TWO_FACTOR_SETUP_PATH) {
    return <Navigate to={TWO_FACTOR_SETUP_PATH} replace />;
  }
  return children;
}
