import { generateMasterKey, Keyring } from '@triggerx/core';
import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { ensureIndexes } from '../indexes';
import { WorkspaceScopeError } from '../models';
import { rotateSecrets } from '../secrets';
import { type TestDatabase, createTestDatabase } from '../testing';
import {
  DuplicateProviderNameError,
  browserSessionAad,
  createRepositories,
  providerKeyAad,
  secretAad,
  totpAad,
  triggerWebhookAad,
} from './index';

let db: TestDatabase;
let repos: ReturnType<typeof createRepositories>;
let ctxA: { workspaceId: string };
let ctxB: { workspaceId: string };

const KEY_1 = generateMasterKey('one');
const KEY_2 = generateMasterKey('two');

function newConnection(
  ctx: { workspaceId: string },
  name: string,
  keyring?: Keyring,
  secret = 'sk-test-123456789',
) {
  const id = new Types.ObjectId();
  return {
    id,
    name,
    type: 'openai' as const,
    baseUrl: null,
    encryptedApiKey: keyring ? keyring.encrypt(secret, providerKeyAad(ctx.workspaceId, id)) : null,
    keyPreview: 'sk-…6789',
    defaultModel: 'gpt-test',
    defaultParams: { temperature: 0.2, maxTokens: null, topP: null },
    enabled: true,
    createdBy: null,
  };
}

beforeAll(async () => {
  db = await createTestDatabase(inject('mongoUri'), 'providers');
  await ensureIndexes(db);
  repos = createRepositories(db);
});

afterAll(async () => {
  await db.dropAndClose();
});

beforeEach(async () => {
  await Promise.all(Object.values(db.connection.collections).map((c) => c.deleteMany({})));
  const a = await db.models.Workspace.create({ name: 'A', slug: 'a' });
  const b = await db.models.Workspace.create({ name: 'B', slug: 'b' });
  ctxA = { workspaceId: a._id.toString() };
  ctxB = { workspaceId: b._id.toString() };
});

describe('provider connection repository', () => {
  it('never returns the encrypted key unless explicitly requested', async () => {
    const ring = Keyring.fromStrings(KEY_1);
    const created = await repos.providers.create(ctxA, newConnection(ctxA, 'Main', ring));
    expect(created.encryptedApiKey).toBeNull();
    const listed = await repos.providers.list(ctxA);
    expect(listed[0]).not.toHaveProperty('encryptedApiKey');
    expect(await repos.providers.get(ctxA, created._id.toString())).not.toHaveProperty('encryptedApiKey');
    const withSecret = await repos.providers.getWithSecret(ctxA, created._id.toString());
    expect(ring.decrypt(withSecret!.encryptedApiKey!, providerKeyAad(ctxA.workspaceId, created._id))).toBe(
      'sk-test-123456789',
    );
  });

  it('enforces case-insensitive unique names per workspace only', async () => {
    await repos.providers.create(ctxA, newConnection(ctxA, 'Main'));
    await expect(repos.providers.create(ctxA, newConnection(ctxA, 'MAIN'))).rejects.toBeInstanceOf(
      DuplicateProviderNameError,
    );
    await expect(repos.providers.create(ctxB, newConnection(ctxB, 'Main'))).resolves.toBeTruthy();
    const other = await repos.providers.create(ctxA, newConnection(ctxA, 'Other'));
    await expect(repos.providers.update(ctxA, other._id.toString(), { name: 'main' })).rejects.toBeInstanceOf(
      DuplicateProviderNameError,
    );
  });

  it('isolates workspaces for reads, updates and deletes', async () => {
    const created = await repos.providers.create(ctxA, newConnection(ctxA, 'Main'));
    const id = created._id.toString();
    expect(await repos.providers.list(ctxB)).toEqual([]);
    expect(await repos.providers.get(ctxB, id)).toBeNull();
    expect(await repos.providers.update(ctxB, id, { enabled: false })).toBeNull();
    expect(await repos.providers.remove(ctxB, id)).toBe(false);
    expect((await repos.providers.get(ctxA, id))?.enabled).toBe(true);
    await expect(db.models.ProviderConnection.find({ name: 'Main' })).rejects.toBeInstanceOf(
      WorkspaceScopeError,
    );
    expect(await repos.providers.remove(ctxA, id)).toBe(true);
  });

  it('validates parameters at the database layer', async () => {
    const bad = newConnection(ctxA, 'Bad');
    bad.defaultParams.temperature = 5;
    await expect(repos.providers.create(ctxA, bad)).rejects.toThrow(/temperature/);
    const created = await repos.providers.create(ctxA, newConnection(ctxA, 'Good'));
    await expect(
      repos.providers.update(ctxA, created._id.toString(), {
        defaultParams: { temperature: null, maxTokens: 0, topP: null },
      }),
    ).rejects.toThrow(/maxTokens/);
  });

  it('caches model lists', async () => {
    const created = await repos.providers.create(ctxA, newConnection(ctxA, 'Main'));
    const fetchedAt = new Date('2099-01-01T00:00:00Z');
    await repos.providers.setModelsCache(ctxA, created._id.toString(), [{ id: 'm1', name: 'M1' }], fetchedAt);
    const doc = await repos.providers.get(ctxA, created._id.toString());
    expect(doc?.modelsCache).toEqual({ models: [{ id: 'm1', name: 'M1' }], fetchedAt });
  });
});

describe('master key rotation (P4-04, P11-09)', () => {
  it('covers vault secrets, browser sessions, webhook credentials and TOTP secrets', async () => {
    const oldRing = Keyring.fromStrings(KEY_1);
    const native = db.connection.db!;
    const ws = new Types.ObjectId(ctxA.workspaceId);
    const ids = {
      secret: new Types.ObjectId(),
      session: new Types.ObjectId(),
      trigger: new Types.ObjectId(),
      user: new Types.ObjectId(),
    };
    await native.collection('secrets').insertOne({
      _id: ids.secret,
      workspaceId: ws,
      name: 'SMTP_PASSWORD',
      encryptedValue: oldRing.encrypt('smtp-pass', secretAad(ws, 'SMTP_PASSWORD')),
    });
    await native.collection('browserSessions').insertOne({
      _id: ids.session,
      workspaceId: ws,
      encryptedState: oldRing.encrypt('{"cookies":[]}', browserSessionAad(ws, ids.session)),
    });
    await native.collection('triggers').insertOne({
      _id: ids.trigger,
      workspaceId: ws,
      webhook: {
        encryptedToken: oldRing.encrypt('tok', triggerWebhookAad(ws, ids.trigger, 'token')),
        encryptedSecret: oldRing.encrypt('whsec_x', triggerWebhookAad(ws, ids.trigger, 'secret')),
      },
    });
    await native.collection('users').insertOne({
      _id: ids.user,
      email: 'totp@example.com',
      totpSecret: oldRing.encrypt('JBSWY3DPEHPK3PXP', totpAad(ids.user.toString())),
    });

    const report = await rotateSecrets(db, Keyring.fromStrings(KEY_2, [KEY_1]));
    expect(report).toEqual({ scanned: 5, rotated: 5, alreadyCurrent: 0, conflicts: 0, failed: [] });
    const onlyNew = Keyring.fromStrings(KEY_2);
    const secret = await native.collection('secrets').findOne({ _id: ids.secret });
    expect(onlyNew.decrypt(secret!.encryptedValue, secretAad(ws, 'SMTP_PASSWORD'))).toBe('smtp-pass');
    const session = await native.collection('browserSessions').findOne({ _id: ids.session });
    expect(onlyNew.decrypt(session!.encryptedState, browserSessionAad(ws, ids.session))).toBe(
      '{"cookies":[]}',
    );
    const trigger = await native.collection('triggers').findOne({ _id: ids.trigger });
    expect(
      onlyNew.decrypt(trigger!.webhook.encryptedToken, triggerWebhookAad(ws, ids.trigger, 'token')),
    ).toBe('tok');
    expect(
      onlyNew.decrypt(trigger!.webhook.encryptedSecret, triggerWebhookAad(ws, ids.trigger, 'secret')),
    ).toBe('whsec_x');
    const user = await native.collection('users').findOne({ _id: ids.user });
    expect(onlyNew.decrypt(user!.totpSecret, totpAad(ids.user.toString()))).toBe('JBSWY3DPEHPK3PXP');
    expect(await rotateSecrets(db, Keyring.fromStrings(KEY_2, [KEY_1]))).toMatchObject({
      rotated: 0,
      alreadyCurrent: 5,
    });
  });

  it('re-encrypts every secret under the new key and is idempotent', async () => {
    const oldRing = Keyring.fromStrings(KEY_1);
    const a = await repos.providers.create(ctxA, newConnection(ctxA, 'A1', oldRing, 'sk-aaaa-1111'));
    const b = await repos.providers.create(ctxB, newConnection(ctxB, 'B1', oldRing, 'sk-bbbb-2222'));
    await repos.providers.create(ctxA, newConnection(ctxA, 'Keyless'));

    const newRing = Keyring.fromStrings(KEY_2, [KEY_1]);
    const first = await rotateSecrets(db, newRing);
    expect(first).toEqual({ scanned: 2, rotated: 2, alreadyCurrent: 0, conflicts: 0, failed: [] });

    const onlyNew = Keyring.fromStrings(KEY_2);
    for (const [ctx, doc, secret] of [
      [ctxA, a, 'sk-aaaa-1111'],
      [ctxB, b, 'sk-bbbb-2222'],
    ] as const) {
      const stored = await repos.providers.getWithSecret(ctx, doc._id.toString());
      expect(onlyNew.keyIdOf(stored!.encryptedApiKey!)).toBe('two');
      expect(onlyNew.decrypt(stored!.encryptedApiKey!, providerKeyAad(ctx.workspaceId, doc._id))).toBe(
        secret,
      );
    }

    const second = await rotateSecrets(db, newRing);
    expect(second).toMatchObject({ scanned: 2, rotated: 0, alreadyCurrent: 2 });
  });

  it('reports records it cannot decrypt without touching them', async () => {
    const unknown = Keyring.fromStrings(generateMasterKey('lost'));
    const doc = await repos.providers.create(ctxA, newConnection(ctxA, 'Orphan', unknown));
    const report = await rotateSecrets(db, Keyring.fromStrings(KEY_2));
    expect(report.failed).toEqual([`providerConnections:${doc._id.toString()}`]);
    const stored = await repos.providers.getWithSecret(ctxA, doc._id.toString());
    expect(unknown.keyIdOf(stored!.encryptedApiKey!)).toBe('lost');
  });
});
