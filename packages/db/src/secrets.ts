// Master-key rotation (P4-04, P11-09): re-encrypt every stored secret under the current key —
// provider API keys, vault secrets, browser session profiles, webhook credentials, TOTP secrets
// and publishing account tokens. Safe to re-run and to interrupt: each field is updated with compare-and-set, and values
// already on the current key are skipped.
import type { Keyring } from '@aivanta/core';
import type { Types } from 'mongoose';
import type { Database } from './connection';
import { browserSessionAad, secretAad } from './repositories/browser';
import { totpAad } from './repositories/identity';
import { providerKeyAad } from './repositories/providers';
import { publishingTokenAad } from './repositories/social';
import { triggerWebhookAad } from './repositories/triggers';

export interface RotationReport {
  scanned: number;
  rotated: number;
  alreadyCurrent: number;
  /** Records that changed concurrently; re-run to pick them up. */
  conflicts: number;
  /** Records that could not be decrypted with any configured key (collection:id only, never values). */
  failed: string[];
}

interface EncryptedDoc {
  _id: Types.ObjectId;
  workspaceId?: Types.ObjectId;
  name?: string;
  [key: string]: unknown;
}

/** Every encrypted field, with the associated data it was encrypted under. */
export const ENCRYPTED_FIELDS: ReadonlyArray<{
  collection: string;
  path: string;
  aad: (doc: EncryptedDoc) => string;
}> = [
  {
    collection: 'providerConnections',
    path: 'encryptedApiKey',
    aad: (d) => providerKeyAad(d.workspaceId!, d._id),
  },
  { collection: 'secrets', path: 'encryptedValue', aad: (d) => secretAad(d.workspaceId!, d.name ?? '') },
  {
    collection: 'browserSessions',
    path: 'encryptedState',
    aad: (d) => browserSessionAad(d.workspaceId!, d._id),
  },
  {
    collection: 'triggers',
    path: 'webhook.encryptedToken',
    aad: (d) => triggerWebhookAad(d.workspaceId!, d._id, 'token'),
  },
  {
    collection: 'triggers',
    path: 'webhook.encryptedSecret',
    aad: (d) => triggerWebhookAad(d.workspaceId!, d._id, 'secret'),
  },
  { collection: 'users', path: 'totpSecret', aad: (d) => totpAad(d._id.toString()) },
  {
    collection: 'publishingAccounts',
    path: 'encryptedAccessToken',
    aad: (d) => publishingTokenAad(d.workspaceId!, d._id),
  },
];

const valueAt = (doc: EncryptedDoc, path: string): unknown =>
  path
    .split('.')
    .reduce<unknown>(
      (v, key) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[key] : undefined),
      doc,
    );

export async function rotateSecrets(db: Database, keyring: Keyring): Promise<RotationReport> {
  const report: RotationReport = { scanned: 0, rotated: 0, alreadyCurrent: 0, conflicts: 0, failed: [] };
  const native = db.connection.db;
  if (!native) throw new Error('The database is not connected');
  for (const field of ENCRYPTED_FIELDS) {
    const collection = native.collection<EncryptedDoc>(field.collection);
    const cursor = collection.find(
      { [field.path]: { $type: 'string' } },
      { projection: { _id: 1, workspaceId: 1, name: 1, [field.path]: 1 } },
    );
    for await (const doc of cursor) {
      report.scanned += 1;
      const payload = valueAt(doc, field.path);
      if (typeof payload !== 'string') continue;
      if (!keyring.needsRotation(payload)) {
        report.alreadyCurrent += 1;
        continue;
      }
      let next: string;
      try {
        next = keyring.rotate(payload, field.aad(doc));
      } catch {
        report.failed.push(`${field.collection}:${doc._id.toString()}`);
        continue;
      }
      const result = await collection.updateOne(
        { _id: doc._id, [field.path]: payload },
        { $set: { [field.path]: next } },
      );
      if (result.modifiedCount === 1) report.rotated += 1;
      else report.conflicts += 1;
    }
  }
  return report;
}
