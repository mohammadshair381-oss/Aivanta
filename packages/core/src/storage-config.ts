// Artifact storage settings shared by the API, the worker and the db CLI. "local" keeps files in a
// folder (development, single-host Compose/PM2 deployments); "s3" keeps them in a private
// S3-compatible bucket, needed when the API and worker run on different machines (e.g. Render).
// Packages never read process.env: the apps parse these keys and pass the result in.
import { z } from 'zod';
import { envHelpers } from './env';
import { type ArtifactStore, createLocalArtifactStore, isArtifactKey } from './storage';
import { createS3ArtifactStore } from './storage-s3';

export const artifactStorageEnvShape = {
  /** "local" (files under ARTIFACTS_DIR) or "s3" (a private bucket the API and worker share). */
  ARTIFACTS_STORE: z.enum(['local', 's3']).default('local'),
  /** Folder for the local store (default: <project>/.data/artifacts). */
  ARTIFACTS_DIR: z.string().min(1).optional(),
  ARTIFACTS_S3_BUCKET: z
    .string()
    .regex(
      /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/,
      'must be a bucket name (3-63 lowercase letters, digits, "." or "-")',
    )
    .optional(),
  /** e.g. "us-east-1"; Cloudflare R2 uses "auto". */
  ARTIFACTS_S3_REGION: z
    .string()
    .regex(/^[a-z0-9-]{2,32}$/, 'must be a region such as "us-east-1" or "auto"')
    .optional(),
  /** Only for S3-compatible services (R2, MinIO, …); leave unset for Amazon S3. */
  ARTIFACTS_S3_ENDPOINT: z.url({ protocol: /^https?$/, message: 'must be an http(s) URL' }).optional(),
  ARTIFACTS_S3_ACCESS_KEY_ID: z.string().min(1).optional(),
  ARTIFACTS_S3_SECRET_ACCESS_KEY: z.string().min(1).optional(),
  /** Optional folder inside the bucket, e.g. "aivanta/artifacts". */
  ARTIFACTS_S3_PREFIX: z
    .string()
    .refine((value) => isArtifactKey(value.replace(/^\/+|\/+$/g, '')), {
      message: 'must be a path of letters, digits, "_", "-" and "." segments',
    })
    .optional(),
  /** Path-style addressing (<endpoint>/<bucket>/<key>), needed by MinIO and some other services. */
  ARTIFACTS_S3_FORCE_PATH_STYLE: envHelpers.boolean(false),
};

export type ArtifactStorageEnv = z.infer<z.ZodObject<typeof artifactStorageEnvShape>>;

const S3_REQUIRED = [
  'ARTIFACTS_S3_BUCKET',
  'ARTIFACTS_S3_REGION',
  'ARTIFACTS_S3_ACCESS_KEY_ID',
  'ARTIFACTS_S3_SECRET_ACCESS_KEY',
] as const;

/** Cross-field rules, for an app schema's superRefine. */
export function checkArtifactStorageEnv(
  env: ArtifactStorageEnv & { NODE_ENV?: string },
  ctx: z.RefinementCtx,
): void {
  if (env.ARTIFACTS_STORE !== 's3') return;
  for (const key of S3_REQUIRED) {
    if (!env[key])
      ctx.addIssue({ code: 'custom', path: [key], message: 'is required when ARTIFACTS_STORE=s3' });
  }
  if (env.NODE_ENV === 'production' && env.ARTIFACTS_S3_ENDPOINT?.startsWith('http:')) {
    ctx.addIssue({
      code: 'custom',
      path: ['ARTIFACTS_S3_ENDPOINT'],
      message: 'must use https in production',
    });
  }
}

/** The configured store, and a description for startup logs (never includes credentials). */
export function createArtifactStoreFromEnv(
  env: ArtifactStorageEnv,
  defaultDir: string,
): { store: ArtifactStore; description: string } {
  if (env.ARTIFACTS_STORE === 's3') {
    const {
      ARTIFACTS_S3_BUCKET,
      ARTIFACTS_S3_REGION,
      ARTIFACTS_S3_ACCESS_KEY_ID,
      ARTIFACTS_S3_SECRET_ACCESS_KEY,
    } = env;
    if (
      !ARTIFACTS_S3_BUCKET ||
      !ARTIFACTS_S3_REGION ||
      !ARTIFACTS_S3_ACCESS_KEY_ID ||
      !ARTIFACTS_S3_SECRET_ACCESS_KEY
    ) {
      throw new Error('ARTIFACTS_STORE=s3 needs the bucket, region and access key settings');
    }
    const store = createS3ArtifactStore({
      bucket: ARTIFACTS_S3_BUCKET,
      region: ARTIFACTS_S3_REGION,
      endpoint: env.ARTIFACTS_S3_ENDPOINT,
      forcePathStyle: env.ARTIFACTS_S3_FORCE_PATH_STYLE,
      accessKeyId: ARTIFACTS_S3_ACCESS_KEY_ID,
      secretAccessKey: ARTIFACTS_S3_SECRET_ACCESS_KEY,
      prefix: env.ARTIFACTS_S3_PREFIX,
    });
    const where = env.ARTIFACTS_S3_ENDPOINT ? new URL(env.ARTIFACTS_S3_ENDPOINT).host : 'Amazon S3';
    return { store, description: `s3 bucket "${ARTIFACTS_S3_BUCKET}" on ${where}` };
  }
  const dir = env.ARTIFACTS_DIR ?? defaultDir;
  return { store: createLocalArtifactStore(dir), description: `local folder ${dir}` };
}
