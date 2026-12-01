import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { type EnvValidationError, parseEnv } from './env';
import {
  artifactStorageEnvShape,
  checkArtifactStorageEnv,
  createArtifactStoreFromEnv,
} from './storage-config';

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    ...artifactStorageEnvShape,
  })
  .superRefine(checkArtifactStorageEnv);
const load = (source: Record<string, string>) => parseEnv('test', schema, source);
const issueKeys = (source: Record<string, string>) => {
  try {
    load(source);
    return [];
  } catch (err) {
    return (err as EnvValidationError).issues.map((i) => i.key).sort();
  }
};

const s3 = {
  ARTIFACTS_STORE: 's3',
  ARTIFACTS_S3_BUCKET: 'aivanta-artifacts',
  ARTIFACTS_S3_REGION: 'auto',
  ARTIFACTS_S3_ENDPOINT: 'https://example-account.r2.cloudflarestorage.com',
  ARTIFACTS_S3_ACCESS_KEY_ID: 'test-access-key-id',
  ARTIFACTS_S3_SECRET_ACCESS_KEY: 'test-secret-value',
};

describe('artifact storage settings', () => {
  it('defaults to the local folder', () => {
    const env = load({});
    expect(env.ARTIFACTS_STORE).toBe('local');
    const { description } = createArtifactStoreFromEnv(env, path.join('x', 'artifacts'));
    expect(description).toBe(`local folder ${path.join('x', 'artifacts')}`);
  });

  it('requires the bucket, region and keys for s3', () => {
    expect(issueKeys({ ARTIFACTS_STORE: 's3' })).toEqual([
      'ARTIFACTS_S3_ACCESS_KEY_ID',
      'ARTIFACTS_S3_BUCKET',
      'ARTIFACTS_S3_REGION',
      'ARTIFACTS_S3_SECRET_ACCESS_KEY',
    ]);
    expect(issueKeys(s3)).toEqual([]);
  });

  it('rejects malformed values and plain http in production', () => {
    expect(
      issueKeys({
        ...s3,
        ARTIFACTS_S3_BUCKET: 'Bad_Bucket',
        ARTIFACTS_S3_PREFIX: 'a/../b',
        ARTIFACTS_S3_ENDPOINT: 'ftp://x',
      }),
    ).toEqual(['ARTIFACTS_S3_BUCKET', 'ARTIFACTS_S3_ENDPOINT', 'ARTIFACTS_S3_PREFIX']);
    expect(issueKeys({ ...s3, ARTIFACTS_S3_ENDPOINT: 'http://minio.internal:9000' })).toEqual([]);
    expect(
      issueKeys({ ...s3, NODE_ENV: 'production', ARTIFACTS_S3_ENDPOINT: 'http://minio.internal:9000' }),
    ).toEqual(['ARTIFACTS_S3_ENDPOINT']);
  });

  it('builds the s3 store and describes it without credentials', () => {
    const { store, description } = createArtifactStoreFromEnv(load(s3), 'unused');
    expect(description).toBe('s3 bucket "aivanta-artifacts" on example-account.r2.cloudflarestorage.com');
    expect(description).not.toContain('test-secret-value');
    expect(description).not.toContain('test-access-key-id');
    (store as unknown as { destroy(): void }).destroy();
  });
});
