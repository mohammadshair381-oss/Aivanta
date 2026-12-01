// Backup and restore (P11-12): export every collection with its indexes and the artifacts (through
// the ArtifactStore, local or S3), restore into a fresh database, and compare counts and checksums.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalArtifactStore, findWorkspaceRoot } from '@aivanta/core';
import mongoose, { Types } from 'mongoose';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { backupDatabase, readManifest, restoreDatabase } from './backup';
import { ensureIndexes } from './indexes';
import { createRepositories } from './repositories';
import { type TestDatabase, createTestDatabase } from './testing';

const root = path.join(
  findWorkspaceRoot(path.dirname(fileURLToPath(import.meta.url))),
  '.data',
  'test-backups',
  randomBytes(4).toString('hex'),
);
let source: TestDatabase;
let target: TestDatabase;

beforeAll(async () => {
  source = await createTestDatabase(inject('mongoUri'), 'backup_src');
  target = await createTestDatabase(inject('mongoUri'), 'backup_dst');
  await ensureIndexes(source);
});
afterAll(async () => {
  await source.dropAndClose();
  await target.dropAndClose();
  await fs.rm(root, { recursive: true, force: true });
});

describe('backup and restore (P11-12)', () => {
  it('round-trips documents, types, indexes and artifacts with matching checksums', async () => {
    const repos = createRepositories(source);
    const ws = await source.models.Workspace.create({ name: 'Main', slug: 'main' });
    await repos.settings.set({ workspaceId: ws._id.toString() }, 'security', { require2fa: true }, null);
    const native = source.connection.db!;
    await native.collection('runs').insertMany(
      Array.from({ length: 1_203 }, (_, i) => ({
        workspaceId: ws._id,
        idempotencyKey: `k${i}`,
        createdAt: new Date(Date.UTC(2026, 10, 1, 0, 0, i)),
        costMicroUsd: i,
        ratio: i / 7,
        big: mongoose.mongo.Long.fromString('9007199254740993'),
        bytes: new mongoose.mongo.Binary(Buffer.from([1, 2, 3])),
        nested: { id: new Types.ObjectId(), list: [1, 'two', null] },
      })),
    );
    // A collection without a Mongoose model (like the queue's) is backed up too.
    await native
      .collection('unmodelled')
      .insertOne({ _id: 'doc-1' as never, status: 'queued', availableAt: new Date(0) });
    const artifacts = path.join(root, 'artifacts-src');
    await fs.mkdir(path.join(artifacts, 'ws', 'run'), { recursive: true });
    await fs.writeFile(path.join(artifacts, 'ws', 'run', 'shot.png'), Buffer.from([137, 80, 78, 71]));
    await fs.writeFile(path.join(artifacts, 'ws', 'run', 'page.html'), '<p>snapshot</p>');

    const dir = path.join(root, 'backup');
    const manifest = await backupDatabase(source, { dir, artifacts: createLocalArtifactStore(artifacts) });
    expect(manifest.artifacts).toEqual({ included: true, files: 2 });
    const runs = manifest.collections.find((c) => c.name === 'runs');
    expect(runs?.count).toBe(1_203);
    expect(runs?.indexes.map((i) => i.name)).toEqual(
      expect.arrayContaining(['workspaceId_1_idempotencyKey_1']),
    );
    expect((await readManifest(dir)).collections).toHaveLength(manifest.collections.length);
    // A second backup into the same folder is refused rather than mixed in.
    await expect(backupDatabase(source, { dir })).rejects.toThrow(/not empty/);

    const restoredArtifacts = path.join(root, 'artifacts-dst');
    // An object already in the target store is kept, never overwritten.
    const restoredStore = createLocalArtifactStore(restoredArtifacts);
    await restoredStore.put('ws/run/shot.png', Buffer.from('keep'));
    const report = await restoreDatabase(target, { dir, artifacts: restoredStore, batchSize: 100 });
    expect(report.collections.every((c) => c.verified)).toBe(true);
    expect(report.collections.find((c) => c.name === 'runs')?.count).toBe(1_203);
    expect(report.artifacts).toBe(2);
    expect(await restoredStore.get('ws/run/shot.png')).toEqual(Buffer.from('keep'));
    expect((await restoredStore.get('ws/run/page.html'))?.toString()).toBe('<p>snapshot</p>');

    const restored = await target.connection.db!.collection('runs').findOne({ idempotencyKey: 'k42' });
    expect(restored?.createdAt).toBeInstanceOf(Date);
    expect(String(restored?.big)).toBe('9007199254740993');
    expect(restored?.nested.id).toBeInstanceOf(mongoose.mongo.ObjectId);
    const indexNames = (await target.connection.db!.collection('runs').indexes()).map((i) => i.name);
    expect(indexNames).toEqual(expect.arrayContaining(runs!.indexes.map((i) => i.name)));
    const unique = (await target.connection.db!.collection('runs').indexes()).find(
      (i) => i.name === 'workspaceId_1_idempotencyKey_1',
    );
    expect(unique?.unique).toBe(true);
    expect(await target.connection.db!.collection('unmodelled').countDocuments()).toBe(1);

    // Restoring again would mix data: it is refused before anything is written.
    await expect(restoreDatabase(target, { dir })).rejects.toThrow(/already has data/);
  });

  it('refuses a damaged backup', async () => {
    const dir = path.join(root, 'damaged');
    await backupDatabase(source, { dir });
    const file = path.join(dir, 'collections', 'runs.ejson');
    const text = await fs.readFile(file, 'utf8');
    await fs.writeFile(file, text.replace('"k1"', '"kX"'));
    const empty = await createTestDatabase(inject('mongoUri'), 'backup_dmg');
    try {
      await expect(restoreDatabase(empty, { dir })).rejects.toThrow(/checksum/);
      expect(await empty.connection.db!.collection('runs').countDocuments()).toBe(0);
    } finally {
      await empty.dropAndClose();
    }
  });
});
