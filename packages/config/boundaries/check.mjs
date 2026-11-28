// Architecture boundary checker (CLAUDE.md §2.3).
//
// Rules:
//  1. An app (apps/*) must not import or depend on another app.
//  2. A package (packages/*) must not import or depend on any app.
//  3. No workspace may reach into another workspace through a relative path;
//     cross-workspace imports must use the package name (and its public exports).
//  4. Only packages/queue may reference the `jobs` collection directly (§2.3 rule 8).
import fs from 'node:fs';
import path from 'node:path';

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);
const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'dist-e2e',
  'dist-e2e-live',
  'build',
  'coverage',
  '.turbo',
  '.cache',
  '.data',
  '__fixtures__',
  'test-results',
  'playwright-report',
]);
const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];
const QUEUE_PACKAGE = '@triggerx/queue';

/**
 * @typedef {{ name: string, kind: 'app' | 'package', dir: string, packageJson: Record<string, unknown> }} Workspace
 * @typedef {{ rule: string, workspace: string, file: string, line: number, detail: string }} Violation
 */

/**
 * @param {string} rootDir
 * @returns {Workspace[]}
 */
export function discoverWorkspaces(rootDir) {
  /** @type {Workspace[]} */
  const workspaces = [];
  for (const [group, kind] of /** @type {const} */ ([
    ['apps', 'app'],
    ['packages', 'package'],
  ])) {
    const groupDir = path.join(rootDir, group);
    if (!fs.existsSync(groupDir)) continue;
    for (const entry of fs.readdirSync(groupDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(groupDir, entry.name);
      const pkgPath = path.join(dir, 'package.json');
      if (!fs.existsSync(pkgPath)) continue;
      const packageJson = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      workspaces.push({ name: String(packageJson.name ?? entry.name), kind, dir, packageJson });
    }
  }
  return workspaces;
}

/**
 * @param {string} dir
 * @returns {string[]}
 */
function listSourceFiles(dir) {
  /** @type {string[]} */
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
      files.push(...listSourceFiles(path.join(dir, entry.name)));
    } else if (SOURCE_EXTENSIONS.has(path.extname(entry.name))) {
      files.push(path.join(dir, entry.name));
    }
  }
  return files;
}

const IMPORT_PATTERNS = [
  /\bimport\s+(?:type\s+)?(?:[\w*{}\s,$]+?\s+from\s+)?['"]([^'"]+)['"]/g,
  /\bexport\s+(?:type\s+)?(?:\*|\{[^}]*\})(?:\s+as\s+\w+)?\s+from\s+['"]([^'"]+)['"]/g,
  /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
];

/**
 * Extract module specifiers with their 1-based line numbers.
 * @param {string} source
 * @returns {{ specifier: string, line: number }[]}
 */
export function extractImports(source) {
  // Blank out comments (keep newlines so line numbers stay correct).
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`])\/\/.*$/gm, (m, p1) => p1 + ' '.repeat(m.length - p1.length));
  /** @type {{ specifier: string, line: number }[]} */
  const found = [];
  for (const pattern of IMPORT_PATTERNS) {
    for (const match of code.matchAll(pattern)) {
      const specifier = match[1];
      if (!specifier) continue;
      const line = code.slice(0, match.index).split('\n').length;
      found.push({ specifier, line });
    }
  }
  return found;
}

/**
 * @param {string} specifier
 * @returns {string}
 */
function packageNameOf(specifier) {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? specifier);
}

/**
 * @param {string} child
 * @param {string} parent
 */
function isInside(child, parent) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * @param {string} rootDir
 * @returns {{ violations: Violation[], workspaces: Workspace[], filesScanned: number }}
 */
export function checkBoundaries(rootDir) {
  const workspaces = discoverWorkspaces(rootDir);
  const byName = new Map(workspaces.map((w) => [w.name, w]));
  /** @type {Violation[]} */
  const violations = [];
  let filesScanned = 0;

  for (const ws of workspaces) {
    const rel = (/** @type {string} */ file) => path.relative(rootDir, file).split(path.sep).join('/');

    // package.json dependency declarations
    for (const field of DEPENDENCY_FIELDS) {
      const deps = /** @type {Record<string, string> | undefined} */ (ws.packageJson[field]);
      for (const depName of Object.keys(deps ?? {})) {
        const target = byName.get(depName);
        if (!target || target === ws || target.kind !== 'app') continue;
        violations.push({
          rule: ws.kind === 'app' ? 'app-depends-on-app' : 'package-depends-on-app',
          workspace: ws.name,
          file: rel(path.join(ws.dir, 'package.json')),
          line: 0,
          detail: `${field} declares app "${depName}"`,
        });
      }
    }

    // source imports
    for (const file of listSourceFiles(ws.dir)) {
      filesScanned += 1;
      const source = fs.readFileSync(file, 'utf8');

      for (const { specifier, line } of extractImports(source)) {
        if (specifier.startsWith('.')) {
          const resolved = path.resolve(path.dirname(file), specifier);
          const target = workspaces.find((w) => isInside(resolved, w.dir));
          if (!target || target === ws) continue;
          violations.push({
            rule: target.kind === 'app' ? `${ws.kind}-imports-app` : 'relative-cross-workspace-import',
            workspace: ws.name,
            file: rel(file),
            line,
            detail: `relative import "${specifier}" reaches into ${target.name}`,
          });
          continue;
        }
        const target = byName.get(packageNameOf(specifier));
        if (target && target !== ws && target.kind === 'app') {
          violations.push({
            rule: `${ws.kind}-imports-app`,
            workspace: ws.name,
            file: rel(file),
            line,
            detail: `imports app "${specifier}"`,
          });
        }
      }

      if (ws.name !== QUEUE_PACKAGE) {
        const lines = source.split('\n');
        lines.forEach((text, index) => {
          if (/collection\(\s*['"]jobs['"]\s*\)|\bmodel\(\s*['"]Job['"]/.test(text)) {
            violations.push({
              rule: 'jobs-collection-outside-queue',
              workspace: ws.name,
              file: rel(file),
              line: index + 1,
              detail: 'only @triggerx/queue may access the jobs collection directly',
            });
          }
        });
      }
    }
  }

  return { violations, workspaces, filesScanned };
}

/**
 * @param {Violation[]} violations
 * @returns {string}
 */
export function formatViolations(violations) {
  return violations
    .map((v) => `  ✖ [${v.rule}] ${v.file}${v.line ? `:${v.line}` : ''} (${v.workspace}) — ${v.detail}`)
    .join('\n');
}
