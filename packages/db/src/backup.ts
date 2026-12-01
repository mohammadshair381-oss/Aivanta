// Backup and restore (P11-12): a driver-level export of every collection as Extended JSON (one
// document per line, sorted by _id), each collection's index definitions, an optional copy of the
// artifacts folder, and a manifest with document counts and SHA-256 checksums. Restoring goes
// into an empty database only (it never overwrites or drops data) and verifies every checksum.
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import mongoose from 'mongoose';
import type { Database } from './connection';

const { EJSON } = mongoose.mongo.BSON;
type Document = Record<string, unknown>;

/** The backup format name keeps the TriggerX name for compatibility (docs/REBRAND.md): existing backups must stay restorable. */
export const BACKUP_FORMAT = 'triggerx-backup/1';

export interface CollectionManifest {
  name: string;
  count: number;
  /** SHA-256 over the collection file's lines (canonical EJSON, sorted by _id). */
  sha256: string;
  indexes: Array<{ key: Record<string, unknown>; name: string; [option: string]: unknown }>;
}

export interface BackupManifest {
  format: typeof BACKUP_FORMAT;
  createdAt: string;
  dbName: string;
  collections: CollectionManifest[];
  artifacts: { included: boolean; files: number };
}

/** Index options worth keeping (everything else is server metadata). */
const INDEX_OPTIONS = [
  'unique',
  'sparse',
  'expireAfterSeconds',
  'partialFilterExpression',
  'collation',
  'weights',
  'default_language',
  'language_override',
  'textIndexVersion',
  '2dsphereIndexVersion',
  'wildcardProjection',
] as const;

const fileFor = (dir: string, name: string) => path.join(dir, 'collections', `${name}.ejson`);

async function countFiles(dir: string): Promise<number> {
  let n = 0;
  for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    n += entry.isDirectory() ? await countFiles(path.join(dir, entry.name)) : 1;
  }
  return n;
}

function nativeDb(db: Database) {
  const native = db.connection.db;
  if (!native) throw new Error('The database is not connected');
  return native;
}

export async function backupDatabase(
  db: Database,
  options: { dir: string; artifactsDir?: string | null; now?: () => Date },
): Promise<BackupManifest> {
  const native = nativeDb(db);
  await fs.mkdir(path.join(options.dir, 'collections'), { recursive: true });
  const existing = await fs.readdir(path.join(options.dir, 'collections'));
  if (existing.length) throw new Error(`The backup folder ${options.dir} is not empty; choose a new one`);

  const collections: CollectionManifest[] = [];
  const infos = (await native.listCollections({ type: 'collection' }).toArray()).filter(
    (c) => !c.name.startsWith('system.'),
  );
  for (const { name } of infos.sort((a, b) => a.name.localeCompare(b.name))) {
    const collection = native.collection<Document>(name);
    const hash = createHash('sha256');
    const out = createWriteStream(fileFor(options.dir, name), { encoding: 'utf8' });
    let count = 0;
    for await (const doc of collection.find({}).sort({ _id: 1 })) {
      const line = EJSON.stringify(doc, { relaxed: false });
      hash.update(`${line}\n`);
      if (!out.write(`${line}\n`)) await new Promise<void>((resolve) => out.once('drain', () => resolve()));
      count += 1;
    }
    await new Promise<void>((resolve, reject) =>
      out.end((err?: Error | null) => (err ? reject(err) : resolve())),
    );
    const indexes = (await collection.indexes())
      .filter((ix) => ix.name !== '_id_')
      .map((ix) => {
        const kept: CollectionManifest['indexes'][number] = {
          key: ix.key as Record<string, unknown>,
          name: ix.name ?? '',
        };
        for (const option of INDEX_OPTIONS) {
          const value = (ix as Record<string, unknown>)[option];
          if (value !== undefined) kept[option] = value;
        }
        return kept;
      });
    collections.push({ name, count, sha256: hash.digest('hex'), indexes });
  }

  let artifacts = { included: false, files: 0 };
  if (options.artifactsDir) {
    const exists = await fs
      .stat(options.artifactsDir)
      .then((s) => s.isDirectory())
      .catch(() => false);
    if (exists) {
      await fs.cp(options.artifactsDir, path.join(options.dir, 'artifacts'), { recursive: true });
      artifacts = { included: true, files: await countFiles(path.join(options.dir, 'artifacts')) };
    }
  }

  const manifest: BackupManifest = {
    format: BACKUP_FORMAT,
    createdAt: (options.now?.() ?? new Date()).toISOString(),
    dbName: db.config.dbName,
    collections,
    artifacts,
  };
  await fs.writeFile(path.join(options.dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

export interface RestoreReport {
  collections: Array<{ name: string; count: number; verified: boolean }>;
  artifacts: number;
}

export async function readManifest(dir: string): Promise<BackupManifest> {
  const manifest = JSON.parse(await fs.readFile(path.join(dir, 'manifest.json'), 'utf8')) as BackupManifest;
  if (manifest.format !== BACKUP_FORMAT)
    throw new Error(`Unknown backup format "${String(manifest.format)}"`);
  return manifest;
}

/** Restore a backup into a database whose collections are all empty or absent. */
export async function restoreDatabase(
  db: Database,
  options: { dir: string; artifactsDir?: string | null; batchSize?: number },
): Promise<RestoreReport> {
  const native = nativeDb(db);
  const manifest = await readManifest(options.dir);
  const batchSize = options.batchSize ?? 500;

  // Check everything before writing anything: the files match the manifest and the target is empty.
  for (const c of manifest.collections) {
    const hash = createHash('sha256');
    let lines = 0;
    for await (const line of createInterface({ input: createReadStream(fileFor(options.dir, c.name)) })) {
      if (!line) continue;
      hash.update(`${line}\n`);
      lines += 1;
    }
    if (lines !== c.count || hash.digest('hex') !== c.sha256) {
      throw new Error(
        `The backup file for ${c.name} does not match its checksum; it is damaged or was edited`,
      );
    }
    if ((await native.collection(c.name).estimatedDocumentCount()) > 0) {
      throw new Error(`The target database already has data in ${c.name}; restore into an empty database`);
    }
  }

  const report: RestoreReport = { collections: [], artifacts: 0 };
  for (const c of manifest.collections) {
    const collection = native.collection<Document>(c.name);
    if (!(await native.listCollections({ name: c.name }).hasNext())) await native.createCollection(c.name);
    if (c.indexes.length) {
      await collection.createIndexes(c.indexes.map(({ key, ...rest }) => ({ key, ...rest }) as never));
    }
    let batch: Document[] = [];
    for await (const line of createInterface({ input: createReadStream(fileFor(options.dir, c.name)) })) {
      if (!line) continue;
      batch.push(EJSON.parse(line, { relaxed: false }) as Document);
      if (batch.length >= batchSize) {
        await collection.insertMany(batch, { ordered: true });
        batch = [];
      }
    }
    if (batch.length) await collection.insertMany(batch, { ordered: true });

    // Verify: the restored documents serialise to exactly the backed-up lines.
    const hash = createHash('sha256');
    let count = 0;
    for await (const doc of collection.find({}).sort({ _id: 1 })) {
      hash.update(`${EJSON.stringify(doc, { relaxed: false })}\n`);
      count += 1;
    }
    report.collections.push({
      name: c.name,
      count,
      verified: count === c.count && hash.digest('hex') === c.sha256,
    });
  }

  if (manifest.artifacts.included && options.artifactsDir) {
    await fs.mkdir(options.artifactsDir, { recursive: true });
    await fs.cp(path.join(options.dir, 'artifacts'), options.artifactsDir, {
      recursive: true,
      force: false,
      errorOnExist: false,
    });
    report.artifacts = manifest.artifacts.files;
  }
  return report;
}
