import { describe, expect, it } from 'vitest';
import { generateMasterKey, Keyring, maskSecret, parseMasterKey, SecretDecryptionError } from './crypto';

const KEY_A = generateMasterKey('a');
const KEY_B = generateMasterKey('b');

describe('secret encryption', () => {
  it('round-trips with a fresh IV per encryption', () => {
    const ring = Keyring.fromStrings(KEY_A);
    const one = ring.encrypt('sk-secret-value', 'conn:1');
    const two = ring.encrypt('sk-secret-value', 'conn:1');
    expect(one).not.toBe(two);
    expect(one.startsWith('v1.a.')).toBe(true);
    expect(one).not.toContain('sk-secret-value');
    expect(ring.decrypt(one, 'conn:1')).toBe('sk-secret-value');
  });

  it('rejects tampering and ciphertext moved to another record', () => {
    const ring = Keyring.fromStrings(KEY_A);
    const payload = ring.encrypt('value', 'conn:1');
    expect(() => ring.decrypt(payload, 'conn:2')).toThrow(SecretDecryptionError);
    const parts = payload.split('.');
    parts[4] = Buffer.from('other').toString('base64url');
    expect(() => ring.decrypt(parts.join('.'), 'conn:1')).toThrow(SecretDecryptionError);
    expect(() => ring.decrypt('garbage', 'conn:1')).toThrow(SecretDecryptionError);
  });

  it('decrypts with previous keys and rotates to the current key', () => {
    const old = Keyring.fromStrings(KEY_A);
    const payload = old.encrypt('value', 'conn:1');
    const rotated = Keyring.fromStrings(KEY_B, [KEY_A]);
    expect(rotated.needsRotation(payload)).toBe(true);
    const next = rotated.rotate(payload, 'conn:1');
    expect(rotated.keyIdOf(next)).toBe('b');
    expect(rotated.needsRotation(next)).toBe(false);
    expect(rotated.rotate(next, 'conn:1')).toBe(next);
    expect(Keyring.fromStrings(KEY_B).decrypt(next, 'conn:1')).toBe('value');
    expect(() => Keyring.fromStrings(KEY_B).decrypt(payload, 'conn:1')).toThrow(/unknown key "a"/);
  });

  it('validates master keys without echoing them', () => {
    expect(parseMasterKey(KEY_A).key).toHaveLength(32);
    expect(() => parseMasterKey('no-separator')).toThrow(/keyId/);
    expect(() => parseMasterKey('k1:c2hvcnQ=')).toThrow(/32 bytes/);
    try {
      parseMasterKey('k1:c2hvcnQ=');
    } catch (error) {
      expect(String(error)).not.toContain('c2hvcnQ=');
    }
  });

  it('masks secrets', () => {
    expect(maskSecret('sk-proj-1234567890abcd')).toBe('sk-…abcd');
    expect(maskSecret('short')).toBe('••••');
  });
});
