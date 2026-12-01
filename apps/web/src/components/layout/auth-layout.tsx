import { Suspense } from 'react';
import { Outlet } from 'react-router';
import { BRAND_NAME, BRAND_TAGLINE, BrandTile } from '@/components/brand/brand';
import { PageSkeleton } from '@/components/common/states';
import { ThemeToggle } from './theme-toggle';

export function AuthLayout() {
  return (
    <div className="flex min-h-svh flex-col bg-muted/40">
      <header className="flex items-center justify-between p-4">
        <div className="flex items-center gap-2 font-semibold tracking-tight">
          <BrandTile />
          {BRAND_NAME}
        </div>
        <ThemeToggle />
      </header>
      <main className="flex flex-1 items-start justify-center px-4 py-8 sm:items-center">
        <div className="w-full max-w-sm">
          <Suspense fallback={<PageSkeleton />}>
            <Outlet />
          </Suspense>
        </div>
      </main>
      <footer className="px-4 pb-6 text-center text-xs text-muted-foreground">{BRAND_TAGLINE}</footer>
    </div>
  );
}
