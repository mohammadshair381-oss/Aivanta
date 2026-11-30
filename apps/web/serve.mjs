#!/usr/bin/env node
// Production server for the built web app without containers (P12-01, P12-03): serves dist/ with
// the security headers the build wrote to dist/security-headers.json (CSP incl. frame-ancestors),
// long-lived caching for hashed assets and index.html for every app route. No dependencies.
// Put a TLS-terminating reverse proxy in front of it in production (see docs/DEPLOYMENT.md).
//   WEB_HOST (default 127.0.0.1), WEB_PORT (default 8080), WEB_DIST (default ./dist)
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

/** Start serving `dist`; resolves with the bound port and a close function. */
export async function startWebServer({ dist, host = '127.0.0.1', port = 8080 }) {
  const root = path.resolve(dist);
  const headers = JSON.parse(await readFile(path.join(root, 'security-headers.json'), 'utf8'));
  const index = path.join(root, 'index.html');

  const server = http.createServer(async (req, res) => {
    for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD' }).end();
      return;
    }
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://local').pathname);
    } catch {
      res.writeHead(400).end();
      return;
    }
    // Resolve inside dist only (no path traversal); unknown paths are app routes.
    let file = path.join(root, path.normalize(pathname));
    if (!file.startsWith(root + path.sep) && file !== root) file = index;
    const info = await stat(file).catch(() => null);
    const isAsset = info?.isFile() && pathname.startsWith('/assets/');
    if (!info?.isFile()) {
      if (pathname.startsWith('/assets/')) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not found');
        return;
      }
      file = index;
    }
    res.writeHead(200, {
      'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream',
      'cache-control': isAsset ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    createReadStream(file).pipe(res);
  });

  await new Promise((resolve, reject) => {
    server.once('error', (err) =>
      reject(
        err.code === 'EADDRINUSE'
          ? new Error(`Port ${port} on ${host} is already in use. Set WEB_PORT to a free port.`)
          : err,
      ),
    );
    server.listen(port, host, resolve);
  });
  const address = server.address();
  return {
    port: typeof address === 'object' && address ? address.port : port,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const host = process.env.WEB_HOST ?? '127.0.0.1';
  const port = Number(process.env.WEB_PORT ?? 8080);
  try {
    const { port: bound, close } = await startWebServer({
      dist: process.env.WEB_DIST ?? path.join(here, 'dist'),
      host,
      port,
    });
    console.log(`TriggerX web on http://${host}:${bound}`);
    const stop = () => void close().then(() => process.exit(0));
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    process.on('message', (m) => m?.type === 'shutdown' && stop());
  } catch (err) {
    console.error(`✖ ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
