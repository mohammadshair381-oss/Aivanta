import { z } from 'zod';

export const webEnvSchema = z.object({
  VITE_API_URL: z.url().default('http://localhost:4000'),
  VITE_API_MODE: z.enum(['live', 'mock']).default('live'),
});

export type WebEnv = z.infer<typeof webEnvSchema>;

/**
 * Hosted builds (Vercel sets VERCEL=1) must name the API explicitly and use https: the address is
 * compiled into the bundle and its Content-Security-Policy, so a forgotten setting would silently
 * point the dashboard at localhost. Mock-mode builds (e.g. preview deployments) need no API.
 */
export function assertHostedBuildEnv(source: Record<string, string | undefined>): void {
  if (!source.VERCEL) return;
  if (parseWebEnv(source).VITE_API_MODE === 'mock') return;
  const apiUrl = source.VITE_API_URL?.trim();
  if (!apiUrl) {
    throw new Error(
      'VITE_API_URL must be set for Vercel builds (the API address, e.g. https://api.example.com). ' +
        'Preview deployments without an API can set VITE_API_MODE=mock instead.',
    );
  }
  if (new URL(apiUrl).protocol !== 'https:') {
    throw new Error('VITE_API_URL must use https for Vercel builds.');
  }
}

/** Validate `VITE_*` variables. Runs at build/dev-server start (vite.config.ts) and in the browser. */
export function parseWebEnv(source: Record<string, unknown>): WebEnv {
  const cleaned = Object.fromEntries(Object.entries(source).filter(([, v]) => v !== undefined && v !== ''));
  const result = webEnvSchema.safeParse(cleaned);
  if (result.success) return result.data;
  const lines = result.error.issues.map(
    (issue) => `  • ${String(issue.path[0] ?? '(root)')}: ${issue.message}`,
  );
  throw new Error(
    [
      `Invalid environment configuration for apps/web (${lines.length} problem(s)):`,
      ...lines,
      'See .env.example in the repository root.',
    ].join('\n'),
  );
}
