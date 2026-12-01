// S3-compatible artifact store against a small in-process S3 emulation on 127.0.0.1: the real
// SDK signs, addresses (path style, as for MinIO/R2) and parses responses; nothing leaves the host.
import { type IncomingMessage, type Server, type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  ArtifactStorageError,
  artifactContentType,
  createS3ArtifactStore,
  normalizeArtifactPrefix,
} from './storage-s3';

const BUCKET = 'test-bucket';
// Obviously fake credentials (not shaped like real AWS keys).
const ACCESS_KEY_ID = 'test-access-key-id';
const SECRET = 'test-secret-value-never-sent';
const PAGE_SIZE = 2;

interface Stored {
  body: Buffer;
  contentType?: string;
  disposition?: string;
}
interface Seen {
  method: string;
  url: string;
  authorization: string;
  raw: string;
}

const objects = new Map<string, Stored>();
const seen: Seen[] = [];
let denyKey: string | null = null;
let server: Server;
let endpoint = '';

const xml = (res: ServerResponse, status: number, body: string) => {
  res
    .writeHead(status, { 'Content-Type': 'application/xml' })
    .end(`<?xml version="1.0" encoding="UTF-8"?>${body}`);
};
const s3Error = (res: ServerResponse, status: number, code: string) =>
  xml(res, status, `<Error><Code>${code}</Code><Message>${code}</Message></Error>`);

async function handle(req: IncomingMessage, res: ServerResponse) {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const body = Buffer.concat(chunks);
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  seen.push({
    method: req.method ?? '',
    url: req.url ?? '',
    authorization: String(req.headers.authorization ?? ''),
    raw: `${req.url} ${JSON.stringify(req.headers)} ${body.toString('latin1')}`,
  });
  const [, bucket, ...rest] = url.pathname.split('/');
  const key = decodeURIComponent(rest.join('/'));
  if (bucket !== BUCKET) return s3Error(res, 404, 'NoSuchBucket');
  if (denyKey && key === denyKey) return s3Error(res, 403, 'AccessDenied');

  if (req.method === 'GET' && url.searchParams.get('list-type') === '2') {
    const prefix = url.searchParams.get('prefix') ?? '';
    const start = Number(url.searchParams.get('continuation-token') ?? 0);
    const all = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
    const page = all.slice(start, start + PAGE_SIZE);
    const more = start + PAGE_SIZE < all.length;
    return xml(
      res,
      200,
      `<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>${BUCKET}</Name>` +
        `<Prefix>${prefix}</Prefix><KeyCount>${page.length}</KeyCount><MaxKeys>${PAGE_SIZE}</MaxKeys>` +
        `<IsTruncated>${more}</IsTruncated>` +
        (more ? `<NextContinuationToken>${start + PAGE_SIZE}</NextContinuationToken>` : '') +
        page
          .map((k) => `<Contents><Key>${k}</Key><Size>${objects.get(k)?.body.length}</Size></Contents>`)
          .join('') +
        '</ListBucketResult>',
    );
  }
  if (req.method === 'PUT') {
    objects.set(key, {
      body,
      contentType: req.headers['content-type'],
      disposition: req.headers['content-disposition'],
    });
    return res.writeHead(200, { ETag: '"etag"' }).end();
  }
  if (req.method === 'GET') {
    const object = objects.get(key);
    if (!object) return s3Error(res, 404, 'NoSuchKey');
    return res
      .writeHead(200, {
        'Content-Type': object.contentType ?? 'application/octet-stream',
        'Content-Length': String(object.body.length),
      })
      .end(object.body);
  }
  if (req.method === 'DELETE') {
    objects.delete(key);
    return res.writeHead(204).end();
  }
  return s3Error(res, 405, 'MethodNotAllowed');
}

const makeStore = (prefix?: string) =>
  createS3ArtifactStore({
    bucket: BUCKET,
    region: 'auto',
    endpoint,
    forcePathStyle: true,
    accessKeyId: ACCESS_KEY_ID,
    secretAccessKey: SECRET,
    prefix,
    requestTimeoutMs: 5_000,
  });

beforeAll(async () => {
  server = createServer((req, res) => {
    handle(req, res).catch(() => res.writeHead(500).end());
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});
beforeEach(() => {
  objects.clear();
  seen.length = 0;
  denyKey = null;
});

describe('S3-compatible artifact store', () => {
  it('stores, reads and deletes objects under the prefix with signed requests', async () => {
    const store = makeStore('aivanta/artifacts');
    try {
      const png = Buffer.from([137, 80, 78, 71, 1, 2, 3]);
      expect(await store.put('ws1/run1/shot.png', png)).toEqual({ sizeBytes: png.length });
      const stored = objects.get('aivanta/artifacts/ws1/run1/shot.png');
      expect(stored?.body).toEqual(png);
      expect(stored?.contentType).toBe('image/png');
      expect(stored?.disposition).toBe('attachment');

      expect(await store.get('ws1/run1/shot.png')).toEqual(png);
      await store.delete('ws1/run1/shot.png');
      expect(objects.size).toBe(0);
      expect(await store.get('ws1/run1/shot.png')).toBeNull();
      // Deleting what is already gone is not an error.
      await store.delete('ws1/run1/shot.png');

      expect(seen.length).toBeGreaterThanOrEqual(5);
      for (const request of seen) {
        expect(request.authorization).toMatch(
          new RegExp(`^AWS4-HMAC-SHA256 Credential=${ACCESS_KEY_ID}/\\d{8}/auto/s3/aws4_request`),
        );
        expect(request.raw).not.toContain(SECRET);
      }
    } finally {
      store.destroy();
    }
  });

  it('lists every key across pages, without the prefix and only inside it', async () => {
    const store = makeStore('p');
    try {
      for (const key of ['ws/r/1.png', 'ws/r/2.png', 'ws/r/3.html', 'ws/s/4.png', 'ws/s/5.png']) {
        await store.put(key, Buffer.from(key));
      }
      objects.set('other/ws/r/9.png', { body: Buffer.from('outside the prefix') });
      objects.set('p/bad key.png', { body: Buffer.from('not a valid key') });
      const keys: string[] = [];
      for await (const key of store.list()) keys.push(key);
      expect(keys).toEqual(['ws/r/1.png', 'ws/r/2.png', 'ws/r/3.html', 'ws/s/4.png', 'ws/s/5.png']);
      // Six objects under the prefix at two per page: three list requests.
      expect(seen.filter((r) => r.url.includes('list-type=2'))).toHaveLength(3);
    } finally {
      store.destroy();
    }
  });

  it('refuses unsafe keys before sending anything', async () => {
    const store = makeStore();
    try {
      for (const key of ['../x', 'a/../../x', '/abs', 'a\\b', '']) {
        await expect(store.put(key, Buffer.from('x')), key).rejects.toThrow('Invalid artifact key');
        await expect(store.get(key), key).rejects.toThrow('Invalid artifact key');
      }
      expect(seen).toEqual([]);
    } finally {
      store.destroy();
    }
  });

  it('reports storage failures without credentials', async () => {
    const store = makeStore();
    try {
      denyKey = 'ws/run/denied.png';
      const failure = await store.get('ws/run/denied.png').catch((err: unknown) => err);
      expect(failure).toBeInstanceOf(ArtifactStorageError);
      expect((failure as ArtifactStorageError).statusCode).toBe(403);
      expect((failure as Error).message).toBe(
        'Artifact storage get failed for "ws/run/denied.png": AccessDenied (HTTP 403)',
      );
      expect(JSON.stringify(failure)).not.toContain(SECRET);
      await expect(store.put('ws/run/denied.png', Buffer.from('x'))).rejects.toBeInstanceOf(
        ArtifactStorageError,
      );
    } finally {
      store.destroy();
    }
  });
});

describe('S3 store helpers', () => {
  it('derives content types from the key', () => {
    expect(artifactContentType('a/b/c.png')).toBe('image/png');
    expect(artifactContentType('a/b/c.html')).toBe('text/html; charset=utf-8');
    expect(artifactContentType('a/b/c.bin')).toBe('application/octet-stream');
  });

  it('normalises prefixes and rejects unsafe ones', () => {
    expect(normalizeArtifactPrefix(undefined)).toBe('');
    expect(normalizeArtifactPrefix('/aivanta/artifacts/')).toBe('aivanta/artifacts/');
    expect(() => normalizeArtifactPrefix('a/../b')).toThrow('Invalid artifact storage prefix');
  });
});
