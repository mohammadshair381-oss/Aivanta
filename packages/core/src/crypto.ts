// Secret encryption at rest (P4-04): AES-256-GCM with a random 96-bit IV per record, a key ID in
// every payload so keys can rotate, and additional authenticated data (AAD) that binds a ciphertext
// to the record it belongs to (a value copied into another record fails to decrypt).
//
// Payload format: v1.<keyId>.<iv>.<tag>.<ciphertext>   (base64url parts)
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const VERSION = 'v1';
const KEY_BYTES = 32;
const IV_BYTES = 12;
const KEY_ID = /^[A-Za-z0-9_-]{1,32}$/;

export interface MasterKey {
  id: string;
  key: Buffer;
}

export class SecretDecryptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SecretDecryptionError';
  }
}

/** Parse `TRIGGERX_MASTER_KEY` (format `<keyId>:<base64 of 32 bytes>`). Never echoes the key. */
export function parseMasterKey(value: string): MasterKey {
  const separator = value.indexOf(':');
  const id = separator > 0 ? value.slice(0, separator) : '';
  const encoded = separator > 0 ? value.slice(separator + 1) : '';
  if (!KEY_ID.test(id)) {
    throw new Error(
      'Master key must look like "<keyId>:<base64 key>" with a key ID of 1-32 letters, digits, - or _',
    );
  }
  const key = Buffer.from(encoded, 'base64');
  if (key.length !== KEY_BYTES) {
    throw new Error(`Master key "${id}" must decode to exactly ${KEY_BYTES} bytes (got ${key.length})`);
  }
  return { id, key };
}

/** Generate a new master key string, e.g. for `pnpm secrets:generate-key`. */
export function generateMasterKey(
  id = `k${new Date().toISOString().slice(0, 10).replaceAll('-', '')}`,
): string {
  if (!KEY_ID.test(id)) throw new Error('Invalid key ID');
  return `${id}:${randomBytes(KEY_BYTES).toString('base64')}`;
}

const b64 = (buffer: Buffer) => buffer.toString('base64url');

/**
 * Holds the current key (used for new encryptions) and any previous keys (decrypt only), so a
 * rotation can re-encrypt records gradually without downtime.
 */
export class Keyring {
  readonly current: MasterKey;
  readonly #keys: Map<string, Buffer>;

  constructor(current: MasterKey, previous: readonly MasterKey[] = []) {
    this.current = current;
    this.#keys = new Map(previous.map((k) => [k.id, k.key]));
    this.#keys.set(current.id, current.key);
  }

  static fromStrings(current: string, previous: readonly string[] = []): Keyring {
    return new Keyring(
      parseMasterKey(current),
      previous.map((value) => parseMasterKey(value)),
    );
  }

  encrypt(plaintext: string, aad: string): string {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.current.key, iv);
    cipher.setAAD(Buffer.from(aad, 'utf8'));
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return [VERSION, this.current.id, b64(iv), b64(cipher.getAuthTag()), b64(ciphertext)].join('.');
  }

  decrypt(payload: string, aad: string): string {
    const parts = payload.split('.');
    if (parts.length !== 5 || parts[0] !== VERSION)
      throw new SecretDecryptionError('Unrecognized secret format');
    const [, keyId, iv, tag, ciphertext] = parts as [string, string, string, string, string];
    const key = this.#keys.get(keyId);
    if (!key) throw new SecretDecryptionError(`Secret was encrypted with unknown key "${keyId}"`);
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
      decipher.setAAD(Buffer.from(aad, 'utf8'));
      decipher.setAuthTag(Buffer.from(tag, 'base64url'));
      return Buffer.concat([
        decipher.update(Buffer.from(ciphertext, 'base64url')),
        decipher.final(),
      ]).toString('utf8');
    } catch {
      throw new SecretDecryptionError(
        'Secret could not be decrypted (wrong key, tampered data or wrong record)',
      );
    }
  }

  /** The key ID a payload was encrypted with. */
  keyIdOf(payload: string): string | null {
    const parts = payload.split('.');
    return parts.length === 5 && parts[0] === VERSION ? (parts[1] ?? null) : null;
  }

  needsRotation(payload: string): boolean {
    return this.keyIdOf(payload) !== this.current.id;
  }

  /** Re-encrypt under the current key (no-op when already current). */
  rotate(payload: string, aad: string): string {
    return this.needsRotation(payload) ? this.encrypt(this.decrypt(payload, aad), aad) : payload;
  }
}

/** Display form of a secret: enough to recognise it, never enough to use it (e.g. `sk-…abcd`). */
export function maskSecret(secret: string): string {
  if (secret.length < 12) return '••••';
  return `${secret.slice(0, 3)}…${secret.slice(-4)}`;
}
