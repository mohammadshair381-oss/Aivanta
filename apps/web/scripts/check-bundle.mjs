#!/usr/bin/env node
// Enforces the initial-JS budget (P2-11 / P12-10): the entry script plus every chunk that
// index.html preloads must be ≤ 300 KB gzipped. Lazy route chunks are not counted.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const BUDGET_BYTES = 300 * 1024;
const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');

const files = new Set();
for (const match of html.matchAll(/<script[^>]+type="module"[^>]+src="([^"]+)"/g)) files.add(match[1]);
for (const match of html.matchAll(/<link[^>]+rel="modulepreload"[^>]+href="([^"]+)"/g)) files.add(match[1]);
if (files.size === 0) {
  console.error('✖ check-bundle: no entry script found in dist/index.html');
  process.exit(1);
}

let total = 0;
const rows = [...files].map((file) => {
  const bytes = gzipSync(fs.readFileSync(path.join(dist, file.replace(/^\//, '')))).length;
  total += bytes;
  return `  ${(bytes / 1024).toFixed(1).padStart(7)} KB  ${file}`;
});

const summary = `initial JS ${(total / 1024).toFixed(1)} KB gzipped (budget ${BUDGET_BYTES / 1024} KB)`;
if (total > BUDGET_BYTES) {
  console.error(`✖ check-bundle: ${summary}\n${rows.join('\n')}`);
  process.exit(1);
}
console.log(`✔ check-bundle: ${summary}\n${rows.join('\n')}`);
