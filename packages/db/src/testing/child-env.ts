/** Variables owned by TriggerX apps — removed so a child process sees only what a test sets. */
const APP_VARIABLE = /^(NODE_ENV|NODE_OPTIONS|LOG_|MONGODB_|API_|WORKER_|WEB_ORIGINS|SHUTDOWN_|HEARTBEAT_)/i;

/**
 * Environment for an app child process started by a test: the full parent environment
 * (Windows needs variables such as SystemRoot, whose spelling varies by shell and is
 * case-sensitive inside worker threads) minus TriggerX variables, plus the test's overrides.
 */
export function childProcessEnv(overrides: Record<string, string>): Record<string, string> {
  const base: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !APP_VARIABLE.test(key)) base[key] = value;
  }
  return { ...base, ...overrides };
}
