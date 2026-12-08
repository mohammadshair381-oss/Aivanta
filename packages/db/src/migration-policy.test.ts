// Owner decision 2026-12-05: migrations never run on API startup against a real database; the
// migrate command reports unless told `--apply`.
import { describe, expect, it } from 'vitest';
import { cliArgs, isLocalMongoUri, migrateCommandMode, startupMigrationPolicy } from './migration-policy';

describe('migration policy', () => {
  it('treats only this machine as local; Atlas and any other host as remote', () => {
    expect(isLocalMongoUri('mongodb://127.0.0.1:50123/test?replicaSet=rs')).toBe(true);
    expect(isLocalMongoUri('mongodb://localhost:27017,127.0.0.1:27018/x')).toBe(true);
    expect(isLocalMongoUri('mongodb://[::1]:27017/x')).toBe(true);
    expect(isLocalMongoUri('mongodb+srv://user:pass@cluster0.example.mongodb.net/aivanta')).toBe(false);
    expect(isLocalMongoUri('mongodb://user:pass@db.example.com:27017/aivanta')).toBe(false);
    expect(isLocalMongoUri('mongodb://127.0.0.1:27017,db.example.com:27017/x')).toBe(false);
    expect(isLocalMongoUri('not a uri')).toBe(false);
  });

  it('never migrates a remote database on API startup, whatever DB_AUTO_MIGRATE says', () => {
    const atlas = 'mongodb+srv://u:p@cluster0.example.mongodb.net/aivanta';
    expect(startupMigrationPolicy({ autoMigrate: undefined, uri: atlas })).toBe('off');
    expect(startupMigrationPolicy({ autoMigrate: false, uri: atlas })).toBe('off');
    expect(startupMigrationPolicy({ autoMigrate: true, uri: atlas })).toBe('refused');
    // The default is off even for a local database (development no longer migrates on its own).
    expect(startupMigrationPolicy({ autoMigrate: undefined, uri: 'mongodb://127.0.0.1:1/x' })).toBe('off');
    // Test harnesses (E2E, perf, soak) opt in on their in-memory databases.
    expect(startupMigrationPolicy({ autoMigrate: true, uri: 'mongodb://127.0.0.1:1/x' })).toBe('auto');
  });

  it('makes `pnpm db:migrate` a dry run unless --apply is given', () => {
    expect(migrateCommandMode(['node', 'migrate.ts'])).toBe('dry-run');
    expect(migrateCommandMode(['node', 'migrate.ts', '--dry-run'])).toBe('dry-run');
    expect(migrateCommandMode(['node', 'migrate.ts', '--', '--apply'])).toBe('apply');
    expect(migrateCommandMode(['node', 'migrate.ts', '--apply', '--dry-run'])).toBe('dry-run');
  });

  it('ignores a lone `--` passed through by pnpm (the db:backup folder bug)', () => {
    expect(cliArgs(['node', 'backup.ts', '--'])).toEqual([]);
    expect(cliArgs(['node', 'backup.ts', '--', 'D:\\backups\\x'])).toEqual(['D:\\backups\\x']);
  });
});
