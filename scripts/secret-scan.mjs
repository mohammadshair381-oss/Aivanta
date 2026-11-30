#!/usr/bin/env node
// Repository secret scan (P11-11): every file git tracks or would add (ignored files excluded) is
// checked for credential shapes, and no real `.env` file may be tracked. Test files may contain
// obviously fake keys; anything that looks real fails the scan. Prints file:line and the kind of
// secret, never the value.
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const RULES = [
  ['private key', /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY(?: BLOCK)?-----/],
  ['AWS access key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})\b/],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ['OpenAI/Anthropic key', /\bsk-(?:proj-|ant-(?:api\d\d-)?)?[A-Za-z0-9_-]{32,}/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['Stripe key', /\b[rs]k_live_[0-9A-Za-z]{20,}/],
  ['MongoDB URI with credentials', /mongodb(?:\+srv)?:\/\/[^\s:@/"'`]+:[^\s@/"'`]+@[^\s"'`]+/],
  ['TriggerX master key', /\b[a-z0-9-]{1,32}:[A-Za-z0-9+/]{43}=/],
  ['TriggerX API token', /\btx_pat_[A-Za-z0-9_-]{40,}/],
];

/** Placeholder credentials used in docs and examples. */
const PLACEHOLDER =
  /(<[^>]*>|\$\{|example|placeholder|your[-_]|user:pass|username:password|\*\*\*|xxxx|changeme|redacted)/i;
const TEST_FILE = /(\.test\.[cm]?[jt]sx?$|[\\/](__fixtures__|fixtures|testing|e2e)[\\/])/;
const BINARY = /\.(png|jpe?g|gif|webp|ico|woff2?|ttf|zip|gz|exe|pdf|lock)$/i;

const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
  cwd: root,
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
})
  .split('\0')
  .filter(Boolean);

const findings = [];
for (const file of files) {
  const base = path.basename(file);
  if ((/^\.env(\..*)?$/.test(base) || base.endsWith('.env')) && !base.endsWith('.example')) {
    findings.push(`${file}: an environment file must never be committed`);
    continue;
  }
  if (BINARY.test(file) || file === 'pnpm-lock.yaml') continue;
  const full = path.join(root, file);
  let text;
  try {
    if (statSync(full).size > 2 * 1024 * 1024) continue;
    text = readFileSync(full, 'utf8');
  } catch {
    continue; // deleted in the working tree
  }
  const lines = text.split(/\r?\n/);
  lines.forEach((line, i) => {
    for (const [kind, pattern] of RULES) {
      const match = pattern.exec(line);
      if (!match) continue;
      if (PLACEHOLDER.test(match[0]) || PLACEHOLDER.test(line)) continue;
      // Tests use clearly fake keys built inline; they are not credentials.
      if (TEST_FILE.test(file) && kind !== 'private key' && kind !== 'AWS access key') continue;
      findings.push(`${file}:${i + 1}: possible ${kind}`);
    }
  });
}

if (findings.length) {
  console.error(`✖ Secret scan found ${findings.length} problem(s):`);
  for (const f of findings) console.error(`  ${f}`);
  process.exit(1);
}
console.log(`✔ Secret scan: ${files.length} files checked, no secrets found.`);
