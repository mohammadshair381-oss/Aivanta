// Artifact storage in an S3-compatible bucket (Amazon S3, Cloudflare R2, MinIO and others), so an
// API and a worker on different machines see the same screenshots and HTML snapshots.
// The bucket stays private: the API reads objects with its own credentials and streams them to
// signed-in members through its authorized download route. No public or presigned URLs are made.
// The endpoint is operator configuration (environment), not user input, so it does not go
// through the SSRF guard.
import {
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { type ArtifactStore, assertArtifactKey, isArtifactKey } from './storage';

export interface S3ArtifactStoreOptions {
  bucket: string;
  /** e.g. "us-east-1"; Cloudflare R2 uses "auto". */
  region: string;
  /** Custom endpoint for S3-compatible services, e.g. "https://<account>.r2.cloudflarestorage.com". */
  endpoint?: string;
  /** Path-style URLs (<endpoint>/<bucket>/<key>), needed by MinIO and some other services. */
  forcePathStyle?: boolean;
  accessKeyId: string;
  secretAccessKey: string;
  /** Optional folder inside the bucket, e.g. "aivanta/artifacts". */
  prefix?: string;
  /** Per-request timeout (default 60 s); connections time out after 5 s. */
  requestTimeoutMs?: number;
}

/** A storage request failed. The message names the operation and key, never credentials. */
export class ArtifactStorageError extends Error {
  constructor(
    readonly operation: 'put' | 'get' | 'delete' | 'list',
    readonly key: string,
    readonly statusCode: number | undefined,
    cause: unknown,
  ) {
    const reason = cause instanceof Error ? cause.name : 'Error';
    super(
      `Artifact storage ${operation} failed for "${key}": ${reason}${statusCode ? ` (HTTP ${statusCode})` : ''}`,
      { cause },
    );
    this.name = 'ArtifactStorageError';
  }
}

const CONTENT_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  html: 'text/html; charset=utf-8',
  json: 'application/json',
  txt: 'text/plain; charset=utf-8',
};

export function artifactContentType(key: string): string {
  const ext = key.slice(key.lastIndexOf('.') + 1).toLowerCase();
  return CONTENT_TYPES[ext] ?? 'application/octet-stream';
}

/** "a/b" or "a/b/" → "a/b/"; empty → "". Prefixes use the same safe characters as keys. */
export function normalizeArtifactPrefix(prefix: string | undefined): string {
  const trimmed = (prefix ?? '').replace(/^\/+|\/+$/g, '');
  if (!trimmed) return '';
  if (!isArtifactKey(trimmed)) throw new Error(`Invalid artifact storage prefix "${prefix ?? ''}"`);
  return `${trimmed}/`;
}

function statusOf(err: unknown): number | undefined {
  return (err as { $metadata?: { httpStatusCode?: number } } | null)?.$metadata?.httpStatusCode;
}

function isNotFound(err: unknown): boolean {
  const name = err instanceof Error ? err.name : '';
  return name === 'NoSuchKey' || name === 'NotFound' || statusOf(err) === 404;
}

export function createS3ArtifactStore(options: S3ArtifactStoreOptions): ArtifactStore & { destroy(): void } {
  const prefix = normalizeArtifactPrefix(options.prefix);
  const Bucket = options.bucket;
  const client = new S3Client({
    region: options.region,
    endpoint: options.endpoint,
    forcePathStyle: options.forcePathStyle ?? false,
    credentials: { accessKeyId: options.accessKeyId, secretAccessKey: options.secretAccessKey },
    maxAttempts: 3,
    // Checksums only where an operation requires them: several S3-compatible services reject the
    // newer default checksum headers.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    requestHandler: { connectionTimeout: 5_000, requestTimeout: options.requestTimeoutMs ?? 60_000 },
  });
  const objectKey = (key: string) => {
    assertArtifactKey(key);
    return `${prefix}${key}`;
  };

  return {
    async put(key, data) {
      const Key = objectKey(key);
      try {
        await client.send(
          new PutObjectCommand({
            Bucket,
            Key,
            Body: data,
            ContentLength: data.length,
            ContentType: artifactContentType(key),
            // Never rendered from the bucket, even if it were made public by mistake.
            ContentDisposition: 'attachment',
          }),
        );
      } catch (err) {
        throw new ArtifactStorageError('put', key, statusOf(err), err);
      }
      return { sizeBytes: data.length };
    },

    async get(key) {
      const Key = objectKey(key);
      try {
        const res = await client.send(new GetObjectCommand({ Bucket, Key }));
        if (!res.Body) return null;
        return Buffer.from(await res.Body.transformToByteArray());
      } catch (err) {
        if (isNotFound(err)) return null;
        throw new ArtifactStorageError('get', key, statusOf(err), err);
      }
    },

    async delete(key) {
      const Key = objectKey(key);
      try {
        await client.send(new DeleteObjectCommand({ Bucket, Key }));
      } catch (err) {
        // Already gone is the outcome we wanted (S3 itself answers 204 either way).
        if (isNotFound(err)) return;
        throw new ArtifactStorageError('delete', key, statusOf(err), err);
      }
    },

    async *list() {
      let ContinuationToken: string | undefined;
      do {
        let page;
        try {
          page = await client.send(
            new ListObjectsV2Command({ Bucket, Prefix: prefix || undefined, ContinuationToken }),
          );
        } catch (err) {
          throw new ArtifactStorageError('list', prefix || '/', statusOf(err), err);
        }
        for (const object of page.Contents ?? []) {
          const key = object.Key?.slice(prefix.length);
          if (key && object.Key?.startsWith(prefix) && isArtifactKey(key)) yield key;
        }
        ContinuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (ContinuationToken);
    },

    destroy: () => client.destroy(),
  };
}
