/** IANA timezone names for timezone pickers ("UTC" alone where the browser cannot list them). */
export const TIMEZONES: readonly string[] = (() => {
  try {
    return Intl.supportedValuesOf('timeZone');
  } catch {
    return ['UTC'];
  }
})();

/** The browser's own timezone, used as the default for new schedules. */
export const localTimezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
