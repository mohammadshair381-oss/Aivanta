#!/usr/bin/env node
// Project-local, checksum-verified Node.js runtime (ADR-013).
//
// Node 24.15 crashes natively (0xC0000409) on Windows under the project's test load; 24.22.3 does not
// (ADR-012). When the system Node on Windows x64 is older than 24.22, the project scripts run tasks on a
// pinned Node kept in .cache/node — inside the project, nothing installed system-wide.
// Usage as a CLI: `pnpm setup:node` downloads and verifies the runtime.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PINNED_NODE_VERSION = '24.22.3';
const MINIMUM_SAFE = [24, 22];
const WIN_X64_ZIP_SHA256 = 'e612af99f626ab415ea225af6bce5c971feb448cb5cae250bb1c3fa50c5f7d9f';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cacheDir = path.join(root, '.cache', 'node');
const distName = `node-v${PINNED_NODE_VERSION}-win-x64`;
export const projectNodeDir = path.join(cacheDir, distName);

/** True when this host should use the pinned project runtime. */
export function needsProjectNode(version = process.versions.node) {
  if (process.platform !== 'win32' || process.arch !== 'x64') return false;
  const [major = 0, minor = 0] = version.split('.').map(Number);
  return major === MINIMUM_SAFE[0] && minor < MINIMUM_SAFE[1];
}

/** Download (once), verify the SHA-256 and extract the pinned runtime. Returns its directory. */
export async function ensureProjectNode() {
  const nodeExe = path.join(projectNodeDir, 'node.exe');
  if (fs.existsSync(nodeExe)) return projectNodeDir;

  fs.mkdirSync(cacheDir, { recursive: true });
  const url = `https://nodejs.org/dist/v${PINNED_NODE_VERSION}/${distName}.zip`;
  console.log(`ℹ Downloading Node.js ${PINNED_NODE_VERSION} into .cache/node (project-local) …`);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Download failed: HTTP ${response.status} for ${url}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== WIN_X64_ZIP_SHA256) {
    throw new Error(`Checksum mismatch for ${distName}.zip (expected ${WIN_X64_ZIP_SHA256}, got ${digest})`);
  }
  const zipPath = path.join(cacheDir, `${distName}.zip`);
  fs.writeFileSync(zipPath, bytes);
  // Windows 10+ ships bsdtar, which extracts zip archives (Git Bash's GNU tar cannot).
  const tarExe = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
  const result = spawnSync(tarExe, ['-xf', zipPath, '-C', cacheDir], { stdio: 'inherit' });
  fs.rmSync(zipPath, { force: true });
  if (result.status !== 0 || !fs.existsSync(nodeExe)) throw new Error(`Could not extract ${distName}.zip`);
  console.log(`✔ Node.js ${PINNED_NODE_VERSION} ready at .cache/node/${distName}`);
  return projectNodeDir;
}

/** Copy of `env` with `dir` prepended to PATH (Windows env keys are case-insensitive). */
export function withPathPrefix(env, dir) {
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  return { ...env, [key]: `${dir}${path.delimiter}${env[key] ?? ''}` };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.platform !== 'win32' || process.arch !== 'x64') {
    console.log('ℹ The pinned project runtime is only needed on Windows x64. Nothing to do.');
  } else {
    await ensureProjectNode();
  }
}
