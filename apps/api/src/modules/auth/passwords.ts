import { hash, verify } from '@node-rs/argon2';
import type { ApiConfig } from '../../config';

/** `Algorithm.Argon2id` (an ambient const enum, which isolated module compilation cannot import). */
const ARGON2ID = 2;

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(hash: string, password: string): Promise<boolean>;
  /** Spend the same effort as a real check when the account does not exist (no timing oracle). */
  verifyAgainstDummy(password: string): Promise<false>;
}

export async function createPasswordHasher(params: ApiConfig['password']): Promise<PasswordHasher> {
  const options = { algorithm: ARGON2ID, ...params };
  const dummyHash = await hash('timing-equalisation-dummy-password', options);
  return {
    hash: (password) => hash(password, options),
    verify: async (stored, password) => {
      try {
        return await verify(stored, password);
      } catch {
        return false;
      }
    },
    verifyAgainstDummy: async (password) => {
      await verify(dummyHash, password).catch(() => false);
      return false;
    },
  };
}
