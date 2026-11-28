import { z } from 'zod';

export interface EnvIssue {
  key: string;
  message: string;
}

/** Thrown when environment variables fail validation. The message lists every bad key. */
export class EnvValidationError extends Error {
  readonly issues: EnvIssue[];

  constructor(serviceName: string, issues: EnvIssue[]) {
    super(formatEnvIssues(serviceName, issues));
    this.name = 'EnvValidationError';
    this.issues = issues;
  }
}

export function formatEnvIssues(serviceName: string, issues: EnvIssue[]): string {
  const lines = issues.map((issue) => `  • ${issue.key}: ${issue.message}`);
  return [
    `Invalid environment configuration for ${serviceName} (${issues.length} problem${issues.length === 1 ? '' : 's'}):`,
    ...lines,
    `See the .env.example file for ${serviceName} for the expected variables.`,
  ].join('\n');
}

/**
 * Validate an env-like record against a zod schema.
 * Packages never read `process.env` themselves — the caller passes the source in.
 */
export function parseEnv<TSchema extends z.ZodType>(
  serviceName: string,
  schema: TSchema,
  source: Record<string, string | undefined>,
): z.infer<TSchema> {
  // Treat empty strings as "not set" so defaults apply and required keys are reported as missing.
  const cleaned = Object.fromEntries(
    Object.entries(source).filter(([, value]) => value !== undefined && value.trim() !== ''),
  );
  const result = schema.safeParse(cleaned);
  if (result.success) return result.data;

  const issues: EnvIssue[] = result.error.issues.map((issue) => {
    // Report the variable name; nested paths (e.g. one entry of a CSV list) go into the message.
    const key = issue.path.length > 0 ? String(issue.path[0]) : '(root)';
    const nested = issue.path.slice(1).map(String).join('.');
    const missing = issue.code === 'invalid_type' && cleaned[key] === undefined;
    const message = missing ? 'is required but not set' : issue.message;
    return { key, message: nested ? `[${nested}] ${message}` : message };
  });
  throw new EnvValidationError(serviceName, issues);
}

/** Common env helpers shared by app schemas. */
export const envHelpers = {
  port: (fallback: number) => z.coerce.number().int().min(0).max(65_535).default(fallback),
  positiveInt: (fallback: number) => z.coerce.number().int().positive().default(fallback),
  boolean: (fallback: boolean) => z.stringbool().default(fallback),
  logLevel: () => z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  nodeEnv: () => z.enum(['development', 'test', 'production']).default('development'),
  mongoUri: () =>
    z.string().refine((value) => /^mongodb(\+srv)?:\/\//.test(value), {
      message: 'must start with mongodb:// or mongodb+srv://',
    }),
  mongoDbName: (fallback: string) =>
    z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,63}$/, 'must be 1-63 characters: letters, digits, "_" or "-"')
      .default(fallback),
  csvUrls: (fallback: string) =>
    z
      .string()
      .default(fallback)
      .transform((value) =>
        value
          .split(',')
          .map((part) => part.trim())
          .filter(Boolean),
      )
      .pipe(z.array(z.url()).min(1)),
};
