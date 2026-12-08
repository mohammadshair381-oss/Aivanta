// When database migrations may run (owner decision 2026-12-05, after migration 0004 was applied
// to the development database by a restarting dev API). Migrations change real data, so on a real
// database they run only through the explicit command `pnpm db:migrate -- --apply`, after the
// owner has seen the backup, the dry run and the risks. Never on API startup or restart.

/** Every host of a mongodb:// URI is this machine (the in-memory and local test databases). */
export function isLocalMongoUri(uri: string): boolean {
  const match = /^mongodb:\/\/(?:[^@/]*@)?([^/?]+)/i.exec(uri.trim());
  if (!match?.[1]) return false; // mongodb+srv:// (Atlas) and anything unparsable count as remote
  return match[1].split(',').every((hostPort) => {
    const host = hostPort.startsWith('[') ? hostPort.slice(1, hostPort.indexOf(']')) : hostPort.split(':')[0];
    return host === 'localhost' || host === '127.0.0.1' || host === '::1';
  });
}

export type StartupMigrationPolicy =
  /** A local test database with DB_AUTO_MIGRATE=true: migrate and sync indexes (test harnesses). */
  | 'auto'
  /** Never migrate; warn that DB_AUTO_MIGRATE was set but is ignored for this database. */
  | 'refused'
  /** Never migrate (the default). */
  | 'off';

/** What the API does at startup. A remote database (Atlas) is never migrated automatically. */
export function startupMigrationPolicy(input: {
  autoMigrate: boolean | undefined;
  uri: string;
}): StartupMigrationPolicy {
  if (!input.autoMigrate) return 'off';
  return isLocalMongoUri(input.uri) ? 'auto' : 'refused';
}

/** `pnpm db:migrate` reports by default; only `--apply` writes. */
export function migrateCommandMode(argv: readonly string[]): 'dry-run' | 'apply' {
  return argv.includes('--apply') && !argv.includes('--dry-run') ? 'apply' : 'dry-run';
}

/** CLI arguments without a lone `--` that pnpm may pass through. */
export const cliArgs = (argv: readonly string[]) => argv.slice(2).filter((arg) => arg !== '--');
