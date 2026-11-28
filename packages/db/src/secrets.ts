// Master-key rotation (P4-04): re-encrypt every stored secret under the current key. Safe to re-run
// and to interrupt: each record is updated with compare-and-set, and records already on the current
// key are skipped.
import type { Keyring } from '@triggerx/core';
import type { Database } from './connection';
import { createProviderRepository, providerKeyAad } from './repositories/providers';

export interface RotationReport {
  scanned: number;
  rotated: number;
  alreadyCurrent: number;
  /** Records that changed concurrently; re-run to pick them up. */
  conflicts: number;
  /** Records that could not be decrypted with any configured key (IDs only, never values). */
  failed: string[];
}

export async function rotateSecrets(db: Database, keyring: Keyring): Promise<RotationReport> {
  const providers = createProviderRepository(db);
  const report: RotationReport = { scanned: 0, rotated: 0, alreadyCurrent: 0, conflicts: 0, failed: [] };
  for await (const doc of providers.allWithSecrets()) {
    report.scanned += 1;
    const payload = doc.encryptedApiKey;
    if (!payload) continue;
    if (!keyring.needsRotation(payload)) {
      report.alreadyCurrent += 1;
      continue;
    }
    let next: string;
    try {
      next = keyring.rotate(payload, providerKeyAad(doc.workspaceId, doc._id));
    } catch {
      report.failed.push(doc._id.toString());
      continue;
    }
    const ctx = { workspaceId: doc.workspaceId.toString() };
    if (await providers.replaceEncryptedKey(ctx, doc._id, payload, next)) report.rotated += 1;
    else report.conflicts += 1;
  }
  return report;
}
