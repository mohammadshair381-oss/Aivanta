#!/usr/bin/env node
// Usage: node packages/config/boundaries/cli.mjs [rootDir]
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkBoundaries, formatViolations } from './check.mjs';

const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const rootDir = path.resolve(process.argv[2] ?? defaultRoot);

const { violations, workspaces, filesScanned } = checkBoundaries(rootDir);

if (violations.length > 0) {
  console.error(`Boundary check failed: ${violations.length} violation(s)\n${formatViolations(violations)}`);
  process.exit(1);
}

console.log(
  `Boundary check passed: ${workspaces.length} workspaces, ${filesScanned} source files, 0 violations.`,
);
