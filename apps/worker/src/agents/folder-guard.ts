// Folder tasks (ADR-044, design §7.1): the rules the worker enforces on the host, whatever the
// agent does. The task's folder must be inside the allowed agent folder (checked on the real path,
// so links cannot escape); a copy of its files is taken before the agent starts; a write outside
// the folder fails the run; a failed run gets every file it changed back from that copy (files it
// created are kept and listed, never deleted); and the plan's checks are made on the host.
import { createHash } from 'node:crypto';
import { copyFile, lstat, mkdir, readFile, readdir, realpath, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { RunDoc } from '@aivanta/db';
import type { AgentFolderRun, FolderCheck } from '@aivanta/shared';
import { ExecutionError } from '../engine/executor';

/** Larger folders are refused: they could not be protected by a copy. */
export const SNAPSHOT_LIMITS = { files: 5_000, bytes: 200 * 1024 * 1024 };
/** Copies are kept this long for manual recovery, then removed by the retention job. */
export const SNAPSHOT_KEEP_MS = 7 * 86_400_000;

export interface SnapshotEntry {
  /** Relative path with forward slashes, as the user writes it. */
  relative: string;
  sha256: string;
}
/** Keyed by `keyOf(relative)`. */
export type Snapshot = Map<string, SnapshotEntry>;

const windows = process.platform === 'win32';
/** Windows paths ignore case. */
const keyOf = (relative: string) => (windows ? relative.toLowerCase() : relative);

export function isInside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === '' || (rel.split(path.sep)[0] !== '..' && !path.isAbsolute(rel));
}

async function sha256(file: string): Promise<string> {
  return createHash('sha256')
    .update(await readFile(file))
    .digest('hex');
}

const missing = (err: unknown) => (err as NodeJS.ErrnoException).code === 'ENOENT';

/**
 * The task's folder as a real path, after checking it exists, is a folder, and lies inside the
 * allowed agent folder (both resolved with realpath, so junctions and symlinks cannot escape).
 */
export async function resolveTaskFolder(allowedRoot: string, requested: string): Promise<string> {
  const root = await realpath(allowedRoot);
  let folder: string;
  try {
    folder = await realpath(requested);
  } catch {
    throw new ExecutionError('validation', `The folder ${requested} does not exist on this PC`, false);
  }
  if (!(await stat(folder)).isDirectory()) {
    throw new ExecutionError('validation', `${requested} is not a folder`, false);
  }
  if (!isInside(root, folder)) {
    throw new ExecutionError(
      'validation',
      `The folder ${requested} is outside the folder agents may use (${root}). Choose a folder inside it.`,
      false,
    );
  }
  return folder;
}

/** Every regular file under `folder` (links are not followed), as relative paths. */
async function listFiles(folder: string, limit: number): Promise<string[]> {
  const files: string[] = [];
  const walk = async (dir: string) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) {
        files.push(path.relative(folder, full));
        if (files.length > limit) return;
      }
    }
  };
  await walk(folder);
  return files;
}

/** Copy the folder's files to `copyDir` and record their hashes, before the agent starts. */
export async function snapshotFolder(folder: string, copyDir: string): Promise<Snapshot> {
  const files = await listFiles(folder, SNAPSHOT_LIMITS.files);
  let bytes = 0;
  for (const file of files) bytes += (await lstat(path.join(folder, file))).size;
  if (files.length > SNAPSHOT_LIMITS.files || bytes > SNAPSHOT_LIMITS.bytes) {
    throw new ExecutionError(
      'validation',
      `This folder is too large to protect (more than ${SNAPSHOT_LIMITS.files} files or 200 MB); choose a smaller folder`,
      false,
    );
  }
  const snapshot: Snapshot = new Map();
  for (const file of files) {
    const target = path.join(copyDir, file);
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(path.join(folder, file), target);
    const relative = file.split(path.sep).join('/');
    snapshot.set(keyOf(relative), { relative, sha256: await sha256(target) });
  }
  return snapshot;
}

/** Put back every file the run changed or removed; list (and keep) the files it created. */
export async function restoreFolder(
  folder: string,
  copyDir: string,
  snapshot: Snapshot,
): Promise<{ restored: string[]; created: string[] }> {
  const restored: string[] = [];
  for (const { relative, sha256: before } of snapshot.values()) {
    const file = path.join(folder, ...relative.split('/'));
    const now = await sha256(file).catch((err: unknown) => {
      if (missing(err)) return null;
      throw err;
    });
    if (now === before) continue;
    await mkdir(path.dirname(file), { recursive: true });
    await copyFile(path.join(copyDir, ...relative.split('/')), file);
    restored.push(relative);
  }
  const created = (await listFiles(folder, Number.MAX_SAFE_INTEGER))
    .map((file) => file.split(path.sep).join('/'))
    .filter((relative) => !snapshot.has(keyOf(relative)));
  return { restored, created };
}

/**
 * Where a write by the agent really landed: the real path of the file, or of its nearest existing
 * folder when the file is not there (a failed write), so links are resolved either way.
 */
export async function realTarget(file: string): Promise<string> {
  const rest: string[] = [];
  let current = path.resolve(file);
  for (;;) {
    try {
      return path.join(await realpath(current), ...rest.reverse());
    } catch (err) {
      if (!missing(err)) throw err;
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(file);
      rest.push(path.basename(current));
      current = parent;
    }
  }
}

/** The plan's checks, made by the worker on the host folder. Returns one line per check. */
export async function checkFolder(
  folder: string,
  checks: FolderCheck[],
  snapshot: Snapshot,
  startedAt: Date,
): Promise<string[]> {
  const verdicts: string[] = [];
  for (const check of checks) {
    const file = path.resolve(folder, ...check.path.split('/'));
    if (!isInside(folder, file)) {
      throw new ExecutionError('validation', `The check path ${check.path} is outside the folder`, false);
    }
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) {
      throw new ExecutionError(
        'validation',
        `Aivanta checked: ${check.path} does not exist in the folder`,
        false,
      );
    }
    if (check.type === 'file_changed') {
      const before = snapshot.get(keyOf(check.path));
      const changed = !before || before.sha256 !== (await sha256(file));
      // Allow for file systems that store modification times in whole seconds.
      if (!changed || info.mtime.getTime() < startedAt.getTime() - 2_000) {
        throw new ExecutionError(
          'validation',
          `Aivanta checked: ${check.path} was not changed during this run`,
          false,
        );
      }
      verdicts.push(
        `Verified by Aivanta: ${check.path} was ${before ? 'updated' : 'created'} during this run.`,
      );
    } else if (check.type === 'file_contains') {
      if (!(await readFile(file, 'utf8')).includes(check.text)) {
        throw new ExecutionError(
          'validation',
          `Aivanta checked: ${check.path} does not contain ${JSON.stringify(check.text.slice(0, 120))}`,
          false,
        );
      }
      verdicts.push(`Verified by Aivanta: ${check.path} contains the expected text.`);
    } else {
      verdicts.push(`Verified by Aivanta: ${check.path} exists.`);
    }
  }
  return verdicts;
}

/** Remove copies older than `SNAPSHOT_KEEP_MS` (the retention job); returns how many. */
export async function pruneSnapshots(dir: string, now: Date): Promise<number> {
  let removed = 0;
  const entries = await readdir(dir, { withFileTypes: true }).catch((err: unknown) => {
    if (missing(err)) return [];
    throw err;
  });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const full = path.join(dir, entry.name);
    if (now.getTime() - (await stat(full)).mtime.getTime() > SNAPSHOT_KEEP_MS) {
      await rm(full, { recursive: true, force: true });
      removed += 1;
    }
  }
  return removed;
}

/** The prompt of a folder task: its rules, the plan's steps and limits, then the instruction. */
export function folderPrompt(
  instruction: string,
  folder: string,
  plan: Pick<AgentFolderRun, 'steps' | 'constraints'>,
): string {
  return [
    `Your workspace is the folder ${folder}. Work only inside it: never read or change anything outside it.`,
    'Use your file tools to actually carry out the task: do not only describe the steps.',
    'You may create files, and overwrite files that already exist, inside this folder. Never delete or',
    'rename files. You cannot run shell commands or use the web. When you are done, reply with a short',
    'summary of what you did.',
    ...(plan.steps.length ? ['', 'Plan:', ...plan.steps.map((s, i) => `${i + 1}. ${s}`)] : []),
    ...(plan.constraints.length ? ['', 'Limits:', ...plan.constraints.map((c) => `- ${c}`)] : []),
    '',
    'Task:',
    instruction,
  ].join('\n');
}

/** Tools that only read: everything else that names a path is treated as a write. */
const READ_ONLY_TOOLS = new Set(['read', 'list', 'glob', 'grep']);

/** The path a tool call wrote to, if it names one. */
export function writtenPath(name: string, input: unknown): string | null {
  if (READ_ONLY_TOOLS.has(name) || !input || typeof input !== 'object') return null;
  const fields = input as Record<string, unknown>;
  const value = [fields.filePath, fields.path].find((v) => typeof v === 'string');
  return typeof value === 'string' ? value : null;
}

/** The run broke a folder rule: it is stopped and its changes are undone. */
export class OutsideWriteError extends ExecutionError {
  constructor(readonly target: string) {
    super('validation', `The agent wrote outside the authorized folder: ${target}`, false);
  }
}

/** After a failed folder run: restore changed files, list created ones, flag outside writes. */
export async function undoFolderRun(
  guarded: { host: string; copyDir: string; snapshot: Snapshot },
  error: unknown,
  deps: {
    run: Pick<RunDoc, '_id' | 'workspaceId'>;
    flag?:
      | ((run: Pick<RunDoc, '_id' | 'workspaceId'>, message: string, path: string) => Promise<void>)
      | undefined;
    note: (level: 'info' | 'warn' | 'error', message: string) => Promise<void>;
  },
) {
  const { note } = deps;
  if (error instanceof OutsideWriteError && deps.flag) {
    await deps.flag(deps.run, error.message, error.target).catch(() => undefined);
  }
  try {
    const { restored, created } = await restoreFolder(guarded.host, guarded.copyDir, guarded.snapshot);
    const list = (files: string[]) =>
      files.slice(0, 20).join(', ') + (files.length > 20 ? ` and ${files.length - 20} more` : '');
    await note(
      'warn',
      restored.length
        ? `The run failed, so ${restored.length} changed file${restored.length === 1 ? ' was' : 's were'} restored from the copy made before it: ${list(restored)}`
        : 'The run failed; no existing file had been changed',
    );
    if (created.length) {
      await note('warn', `Files the run created were kept: ${list(created)}`);
    }
  } catch (restoreError) {
    await note(
      'error',
      `Could not restore the folder automatically (${restoreError instanceof Error ? restoreError.message : String(restoreError)}); the copy made before the run is in ${guarded.copyDir}`,
    );
  }
}
