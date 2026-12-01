// Artifact storage (P9-06): keys can never escape the store's folder.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { rm, writeFile } from 'node:fs/promises';
import { assertArtifactKey, createLocalArtifactStore, findWorkspaceRoot } from './storage';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = findWorkspaceRoot(here);
const dir = path.join(root, '.data', 'test-artifacts', `core-${Date.now()}`);

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('local artifact store', () => {
  it('stores, reads and deletes files by key', async () => {
    const store = createLocalArtifactStore(dir);
    expect(await store.put('ws1/run1/shot.png', Buffer.from('png'))).toEqual({ sizeBytes: 3 });
    expect((await store.get('ws1/run1/shot.png'))?.toString()).toBe('png');
    await store.delete('ws1/run1/shot.png');
    expect(await store.get('ws1/run1/shot.png')).toBeNull();
    await store.delete('ws1/run1/shot.png');
  });

  it('lists stored keys in order, skipping names that are not valid keys', async () => {
    const listDir = path.join(dir, 'list');
    const store = createLocalArtifactStore(listDir);
    const collect = async () => {
      const keys: string[] = [];
      for await (const key of store.list()) keys.push(key);
      return keys;
    };
    // A store whose folder does not exist yet is simply empty.
    expect(await collect()).toEqual([]);
    await store.put('ws2/run1/b.html', Buffer.from('<p>'));
    await store.put('ws1/run1/a.png', Buffer.from('png'));
    await store.put('ws1/run2/c.png', Buffer.from('png'));
    await writeFile(path.join(listDir, 'ws1', 'stray file.txt'), 'x');
    expect(await collect()).toEqual(['ws1/run1/a.png', 'ws1/run2/c.png', 'ws2/run1/b.html']);
  });

  it('rejects keys that could leave the folder', async () => {
    for (const key of ['../x', 'a/../../x', '/etc/passwd', 'a\\b', 'C:/x', 'a/./b', '', 'a//b']) {
      expect(() => assertArtifactKey(key), key).toThrow('Invalid artifact key');
    }
    await expect(createLocalArtifactStore(dir).get('../../package.json')).rejects.toThrow(
      'Invalid artifact key',
    );
  });

  it('finds the repository root from any folder inside it', () => {
    expect(findWorkspaceRoot(path.join(here, 'template'))).toBe(root);
    expect(path.basename(root)).not.toBe('src');
  });
});
