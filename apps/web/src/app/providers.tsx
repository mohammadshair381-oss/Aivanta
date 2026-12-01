import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from 'next-themes';
import { type ReactNode, useState } from 'react';
import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ApiRequestError } from '@/lib/api/client';
import { getCsrfToken, notifySessionExpired } from '@/lib/api/session';

/** A 401 while we hold a session means the server-side session ended (expired or revoked). */
function detectExpiredSession(error: unknown) {
  if (error instanceof ApiRequestError && error.status === 401 && getCsrfToken() !== '')
    notifySessionExpired();
}

/** The storage key keeps the TriggerX name for compatibility (docs/REBRAND.md): browsers already hold each person's saved theme under it. */
export const THEME_STORAGE_KEY = 'triggerx-theme';

export function createQueryClient() {
  return new QueryClient({
    queryCache: new QueryCache({ onError: detectExpiredSession }),
    mutationCache: new MutationCache({ onError: detectExpiredSession }),
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        refetchOnWindowFocus: false,
        // Do not retry client errors (4xx); retry transient failures once.
        retry: (failureCount, error) =>
          !(error instanceof ApiRequestError && error.status >= 400 && error.status < 500) &&
          failureCount < 1,
      },
    },
  });
}

export function AppProviders({ children, queryClient }: { children: ReactNode; queryClient?: QueryClient }) {
  const [client] = useState(() => queryClient ?? createQueryClient());
  return (
    <ThemeProvider
      attribute="class"
      defaultTheme="system"
      enableSystem
      storageKey={THEME_STORAGE_KEY}
      disableTransitionOnChange
    >
      <QueryClientProvider client={client}>
        <TooltipProvider delayDuration={300}>
          {children}
          <Toaster richColors closeButton />
        </TooltipProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
}
