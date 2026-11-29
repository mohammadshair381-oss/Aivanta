// Artifact storage (P9-06): screenshots, HTML snapshots and extracted data. A small interface so
// an object store (S3 and compatibles) can replace the local directory without touching callers.
import fs from 'node:fs';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

export interface ArtifactStore {
  /** Store `data` under `key` (e.g. "<workspace>/<run>/<artifact>.png"). */
  put(key: string, data: Buffer): Promise<{ sizeBytes: number }>;
  /** The stored bytes, or null when the object no longer exists. */
  get(key: string): Promise<Buffer | null>;
  delete(key: string): Promise<void>;
}

/** Keys are relative paths of safe segments: no "..", no absolute paths, no backslashes. */
export function assertArtifactKey(key: string): void {
  if (
    !/^[A-Za-z0-9_-]+(\/[A-Za-z0-9_.-]+)*$/.test(key) ||
    key.split('/').some((part) => part === '..' || part === '.')
  ) {
    throw new Error(`Invalid artifact key "${key}"`);
  }
}

/** Files under `rootDir` (the project's `.data/artifacts` by default in the apps). */
export function createLocalArtifactStore(rootDir: string): ArtifactStore {
  const root = path.resolve(rootDir);
  const fileFor = (key: string) => {
    assertArtifactKey(key);
    const file = path.resolve(root, ...key.split('/'));
    if (!file.startsWith(root + path.sep)) throw new Error(`Invalid artifact key "${key}"`);
    return file;
  };
  return {
    async put(key, data) {
      const file = fileFor(key);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, data);
      return { sizeBytes: (await stat(file)).size };
    },
    async get(key) {
      try {
        return await readFile(fileFor(key));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw err;
      }
    },
    async delete(key) {
      await rm(fileFor(key), { force: true });
    },
  };
}

/**
 * The repository root: the nearest folder at or above `start` holding pnpm-workspace.yaml (works
 * from source files and from bundles alike). Falls back to `start`.
 */
export function findWorkspaceRoot(start: string): string {
  for (let dir = path.resolve(start); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, 'pnpm-workspace.yaml'))) return dir;
    if (path.dirname(dir) === dir) return path.resolve(start);
  }
}
