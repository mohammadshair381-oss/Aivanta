import { z } from 'zod';

export const webEnvSchema = z.object({
  VITE_API_URL: z.url().default('http://localhost:4000'),
  VITE_API_MODE: z.enum(['live', 'mock']).default('live'),
});

export type WebEnv = z.infer<typeof webEnvSchema>;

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
      'See apps/web/.env.example.',
    ].join('\n'),
  );
}
