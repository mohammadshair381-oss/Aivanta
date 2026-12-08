import { Keyring, generateMasterKey } from '@aivanta/core';
import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { ensureIndexes } from './indexes';
import { ProviderKeyError, shareProviderKey } from './provider-key';
import {
  DEFAULT_WORKSPACE_SLUG,
  type Repositories,
  createRepositories,
  providerKeyAad,
} from './repositories';
import { type TestDatabase, createTestDatabase } from './testing';

let db: TestDatabase;
let repos: Repositories;
let ctx: { workspaceId: string };
const keyring = Keyring.fromStrings(generateMasterKey('one'));

async function addConnection(name: string, type: 'gemini' | 'openai', secret: string, enabled = true) {
  const id = new Types.ObjectId();
  await repos.providers.create(ctx, {
    id,
    name,
    type,
    baseUrl: null,
    encryptedApiKey: keyring.encrypt(secret, providerKeyAad(ctx.workspaceId, id)),
    keyPreview: 'AQ.…test',
    defaultModel: 'gemini-3.5-flash-lite',
    defaultParams: { temperature: null, maxTokens: null, topP: null },
    enabled,
    createdBy: null,
  });
  return id.toString();
}

beforeAll(async () => {
  db = await createTestDatabase(inject('mongoUri'), 'provider_key');
  await ensureIndexes(db);
  repos = createRepositories(db);
});

afterAll(async () => {
  await db.dropAndClose();
});

beforeEach(async () => {
  await Promise.all(Object.values(db.connection.collections).map((c) => c.deleteMany({})));
  const workspace = await db.models.Workspace.create({ name: 'Default', slug: DEFAULT_WORKSPACE_SLUG });
  ctx = { workspaceId: workspace._id.toString() };
});

describe('shareProviderKey (ADR-041)', () => {
  it('decrypts the only enabled connection of the type and audits the handover, without the key', async () => {
    const id = await addConnection('nalin', 'gemini', 'gemini-secret-key-123');
    await addConnection('Other', 'openai', 'openai-secret');
    await addConnection('Old', 'gemini', 'old-secret', false);

    const shared = await shareProviderKey(repos, keyring, { type: 'gemini', purpose: 'opencode' });
    expect(shared).toEqual({
      connectionId: id,
      connectionName: 'nalin',
      defaultModel: 'gemini-3.5-flash-lite',
      apiKey: 'gemini-secret-key-123',
    });
    const [event] = await repos.audit.list(ctx, { action: 'provider.key_shared' });
    expect(event).toMatchObject({ targetId: id, outcome: 'success', metadata: { purpose: 'opencode' } });
    expect(JSON.stringify(event)).not.toContain('gemini-secret-key-123');
  });

  it('needs a name when several connections match, and matches it case-insensitively', async () => {
    await addConnection('Work', 'gemini', 'work-key');
    await addConnection('Home', 'gemini', 'home-key');
    await expect(shareProviderKey(repos, keyring, { type: 'gemini', purpose: 'opencode' })).rejects.toThrow(
      /several enabled gemini connections \("Home", "Work"\): name one in OPENCODE_PROVIDER_CONNECTION/,
    );
    const shared = await shareProviderKey(repos, keyring, {
      type: 'gemini',
      name: 'home',
      purpose: 'opencode',
    });
    expect(shared.apiKey).toBe('home-key');
  });

  it('explains what is missing', async () => {
    await expect(shareProviderKey(repos, keyring, { type: 'gemini', purpose: 'opencode' })).rejects.toThrow(
      ProviderKeyError,
    );
    await addConnection('nalin', 'gemini', 'k');
    await expect(
      shareProviderKey(repos, keyring, { type: 'gemini', name: 'missing', purpose: 'opencode' }),
    ).rejects.toThrow('No enabled gemini connection named "missing"');
    await db.models.Workspace.deleteMany({});
    await expect(shareProviderKey(repos, keyring, { type: 'gemini', purpose: 'opencode' })).rejects.toThrow(
      'Aivanta has no workspace yet',
    );
  });

  it('fails without revealing anything when the master key is wrong', async () => {
    await addConnection('nalin', 'gemini', 'gemini-secret-key-123');
    const other = Keyring.fromStrings(generateMasterKey('one'));
    const error = await shareProviderKey(repos, other, { type: 'gemini', purpose: 'opencode' }).then(
      () => new Error('expected a failure'),
      (err: unknown) => err as Error,
    );
    expect(error.message).toMatch(/could not be decrypted/);
    expect(error.message).not.toContain('gemini-secret-key-123');
    expect(await repos.audit.list(ctx, { action: 'provider.key_shared' })).toHaveLength(0);
  });
});
