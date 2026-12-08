// Starts Playwright MCP for one website task with a minimal environment (ADR-046, design R-1).
// OpenCode hands MCP servers its whole environment, including its server password and model keys;
// none of that may reach the browser. This launcher keeps only what Windows and Chromium need,
// points temp and profile folders into the run's own folder, and forwards stdio to Playwright MCP.
//
// Usage (by OpenCode, configured by the worker): node mcp-launcher.mjs <run folder> <mcp args...>
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { browserEnvironment } from './mcp-env.mjs';

const [runDir, ...args] = process.argv.slice(2);
if (!runDir || !path.isAbsolute(runDir)) {
  process.stderr.write('mcp-launcher: the first argument must be the run folder (absolute path)\n');
  process.exit(2);
}
const tmp = path.join(runDir, 'tmp');
mkdirSync(tmp, { recursive: true });

const env = browserEnvironment(process.env, tmp);

const cli = path.join(
  path.dirname(createRequire(import.meta.url).resolve('@playwright/mcp/package.json')),
  'cli.js',
);
const child = spawn(process.execPath, [cli, ...args], { env, stdio: 'inherit', windowsHide: true });
const stop = () => child.kill();
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
process.on('exit', stop);
child.on('exit', (code) => process.exit(code ?? 0));
