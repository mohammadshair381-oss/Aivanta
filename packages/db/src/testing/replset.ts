// Test-only infrastructure (decision D1): a real `mongod` replica set via mongodb-memory-server.
// Binaries and data files stay inside the project (.cache/), never in the user profile.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MongoBinary, MongoMemoryReplSet } from 'mongodb-memory-server-core';

/** Same major/minor line as MongoDB Atlas clusters (8.0). */
export const MONGODB_TEST_VERSION = '8.0.34';

function findRepoRoot(start: string): string {
  let dir = start;
  while (!fs.existsSync(path.join(dir, 'pnpm-workspace.yaml'))) {
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error('Could not locate the TriggerX repository root');
    dir = parent;
  }
  return dir;
}

export const repoRoot = findRepoRoot(path.dirname(fileURLToPath(import.meta.url)));
export const mongoBinaryDir = path.join(repoRoot, '.cache', 'mongodb-binaries');

export interface TestReplSet {
  uri: string;
  stop(): Promise<void>;
}

const dataRoot = path.join(repoRoot, '.cache', 'mongodb-data');

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Remove data folders left behind by test runs whose process was killed before cleanup. */
async function removeStaleDataDirs(): Promise<void> {
  if (!fs.existsSync(dataRoot)) return;
  for (const name of fs.readdirSync(dataRoot)) {
    const pid = Number(/^rs-(\d+)-/.exec(name)?.[1]);
    if (pid && pid !== process.pid && !processIsAlive(pid)) {
      await rm(path.join(dataRoot, name), { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const BINARY_OPTIONS = { version: MONGODB_TEST_VERSION, downloadDir: mongoBinaryDir, checkMD5: true };

/**
 * Make sure the mongod binary is downloaded exactly once, even when several test processes
 * (db, api, worker suites run in parallel by Turborepo) start at the same time on a fresh clone.
 * Uses an atomic `mkdir` lock; a lock older than 15 minutes is treated as abandoned.
 */
export async function ensureMongoBinary(): Promise<string> {
  fs.mkdirSync(mongoBinaryDir, { recursive: true });
  const lockDir = path.join(mongoBinaryDir, `.download-${MONGODB_TEST_VERSION}.lock`);
  const deadline = Date.now() + 20 * 60_000;
  const tryAcquire = () => {
    try {
      fs.mkdirSync(lockDir);
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      return false;
    }
  };
  while (!tryAcquire()) {
    const lock = fs.statSync(lockDir, { throwIfNoEntry: false });
    if (lock && Date.now() - lock.mtimeMs > 15 * 60_000) fs.rmSync(lockDir, { recursive: true, force: true });
    if (Date.now() > deadline) throw new Error('Timed out waiting for the MongoDB test binary download lock');
    await sleep(500);
  }
  try {
    return await MongoBinary.getPath(BINARY_OPTIONS);
  } finally {
    fs.rmSync(lockDir, { recursive: true, force: true });
  }
}

/** Start a single-node replica set (transactions and change streams available, like Atlas). */
export async function startTestReplSet(): Promise<TestReplSet> {
  await removeStaleDataDirs();
  await ensureMongoBinary();
  const dbPath = path.join(dataRoot, `rs-${process.pid}-${randomBytes(4).toString('hex')}`);
  fs.mkdirSync(dbPath, { recursive: true });

  const replSet = await MongoMemoryReplSet.create({
    binary: BINARY_OPTIONS,
    replSet: { count: 1, storageEngine: 'wiredTiger' },
    instanceOpts: [{ dbPath }],
  });
  await replSet.waitUntilRunning();

  return {
    uri: replSet.getUri(),
    async stop() {
      await replSet.stop({ doCleanup: true, force: true });
      await rm(dbPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    },
  };
}
