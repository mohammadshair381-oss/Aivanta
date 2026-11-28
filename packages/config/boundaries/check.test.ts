import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { checkBoundaries, extractImports } from './check.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name: string) => path.join(here, '__fixtures__', name);
const repoRoot = path.resolve(here, '..', '..', '..');

describe('extractImports', () => {
  it('finds static, re-export, dynamic and require specifiers with line numbers', () => {
    const source = [
      "import a from 'a';",
      "import type { B } from 'b';",
      "export * from 'c';",
      "const d = await import('d');",
      "const e = require('e');",
      "import 'f';",
      "// import g from 'g';",
      '/* import h from "h"; */',
    ].join('\n');
    expect(extractImports(source)).toEqual(
      expect.arrayContaining([
        { specifier: 'a', line: 1 },
        { specifier: 'b', line: 2 },
        { specifier: 'c', line: 3 },
        { specifier: 'd', line: 4 },
        { specifier: 'e', line: 5 },
        { specifier: 'f', line: 6 },
      ]),
    );
    const specifiers = extractImports(source).map((i) => i.specifier);
    expect(specifiers).not.toContain('g');
    expect(specifiers).not.toContain('h');
  });
});

describe('checkBoundaries', () => {
  it('passes a clean workspace (including commented-out imports)', () => {
    const result = checkBoundaries(fixture('clean'));
    expect(result.workspaces).toHaveLength(3);
    expect(result.violations).toEqual([]);
  });

  it('catches every deliberate violation', () => {
    const { violations } = checkBoundaries(fixture('violations'));
    const summary = violations.map((v) => `${v.rule} ${v.file}`).sort();
    expect(summary).toEqual(
      [
        'app-depends-on-app apps/beta/package.json',
        'app-imports-app apps/alpha/src/index.ts',
        'app-imports-app apps/alpha/src/index.ts',
        'jobs-collection-outside-queue packages/lib/src/index.ts',
        'package-imports-app packages/lib/src/index.ts',
        'package-imports-app packages/other/src/index.ts',
        'relative-cross-workspace-import packages/other/src/index.ts',
      ].sort(),
    );
  });

  it('allows @triggerx/queue to access the jobs collection', () => {
    const { violations } = checkBoundaries(fixture('violations'));
    expect(violations.filter((v) => v.workspace === '@triggerx/queue')).toEqual([]);
  });

  it('reports zero violations for the real TriggerX repository', () => {
    const { violations, workspaces } = checkBoundaries(repoRoot);
    expect(workspaces.length).toBeGreaterThanOrEqual(8);
    expect(violations).toEqual([]);
  });
});
