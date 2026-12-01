import type { SVGProps } from 'react';
import { cn } from '@/lib/utils';

export const BRAND_NAME = 'Aivanta';
export const BRAND_TAGLINE = 'Your AI. Your workflows. Your schedule. Automatically.';

/**
 * The Aivanta mark: an "A" drawn as three connected nodes, the way work moves between AI steps.
 * Single-colour (`currentColor`) so it follows the theme; public/favicon.svg is the same drawing.
 */
export function BrandMark({ className, ...props }: SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={className}
      {...props}
    >
      <path d="M5 19 12 5l7 14M8 13h8" />
      <circle cx="12" cy="5" r="2.25" fill="currentColor" stroke="none" />
      <circle cx="5" cy="19" r="1.75" fill="currentColor" stroke="none" />
      <circle cx="19" cy="19" r="1.75" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** The mark on the primary tile, as used in the sidebar and on the sign-in pages. */
export function BrandTile({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        'flex aspect-square size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground',
        className,
      )}
    >
      <BrandMark className="size-5" />
    </span>
  );
}
