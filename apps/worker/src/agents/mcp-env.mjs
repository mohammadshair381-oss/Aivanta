// The environment Playwright MCP and its Chromium get for a website task (ADR-046, R-1): only what
// Windows and Chromium need, with temp and profile folders inside the run's own folder. Nothing
// else from OpenCode's environment (its server password, model keys, Aivanta settings) passes.

/** Copied when present (Windows reads names case-insensitively, so one PATH entry). */
export const KEPT_VARIABLES = ['SystemRoot', 'windir', 'PATH', 'PATHEXT', 'PLAYWRIGHT_BROWSERS_PATH'];

/**
 * @param {Record<string, string | undefined>} source the launcher's own environment
 * @param {string} tmp the run's temp folder
 * @returns {Record<string, string>}
 */
export function browserEnvironment(source, tmp) {
  /** @type {Record<string, string>} */
  const env = {
    TEMP: tmp,
    TMP: tmp,
    TMPDIR: tmp,
    LOCALAPPDATA: tmp,
    APPDATA: tmp,
    USERPROFILE: tmp,
    HOME: tmp,
  };
  for (const name of KEPT_VARIABLES) {
    const value = source[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}
