// Shared settings for `pnpm opencode:*` (ADR-039, ADR-040, ADR-041). Settings come from the root .env
// (only the keys below are read; nothing else from that file is passed on) or the environment.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
/** The OpenCode version whose server API agent tasks were written and checked against. */
export const OPENCODE_VERSION = '2.4.2';

/**
 * Per OpenCode provider: the variable OpenCode reads its key from (checked on 2.4.2), the matching
 * Aivanta provider type (whose stored key is reused, ADR-041), and where to get a key.
 */
export const PROVIDERS = {
  google: {
    keyVar: 'GEMINI_API_KEY',
    aivantaType: 'gemini',
    name: 'Google Gemini',
    where: 'https://aistudio.google.com/apikey',
  },
  openai: {
    keyVar: 'OPENAI_API_KEY',
    aivantaType: 'openai',
    name: 'OpenAI',
    where: 'https://platform.openai.com/api-keys',
  },
  anthropic: {
    keyVar: 'ANTHROPIC_API_KEY',
    aivantaType: 'anthropic',
    name: 'Anthropic',
    where: 'https://console.anthropic.com/settings/keys',
  },
  openrouter: {
    keyVar: 'OPENROUTER_API_KEY',
    aivantaType: 'openrouter',
    name: 'OpenRouter',
    where: 'https://openrouter.ai/keys',
  },
};

/** The same deny-by-default rules the worker sets on every session (apps/worker/src/agents/agent-executor.ts). */
export const PERMISSIONS = [
  { action: '*', resource: '*', effect: 'deny' },
  ...['read', 'edit', 'write', 'list', 'glob', 'grep'].map((action) => ({
    action,
    resource: '*',
    effect: 'allow',
  })),
  ...['external_directory', 'shell', 'bash', 'webfetch', 'websearch', 'subagent', 'task', 'execute'].map(
    (action) => ({ action, resource: '*', effect: 'deny' }),
  ),
  // Design R-11: deny `edit` on absolute resources (paths outside the session folder), last.
  ...['*:*', '/*', '\\*'].map((resource) => ({ action: 'edit', resource, effect: 'deny' })),
];

const KEYS = [
  'OPENCODE_RUNTIME',
  'OPENCODE_URL',
  'OPENCODE_SERVER_PASSWORD',
  'OPENCODE_WORKSPACE_DIR',
  'OPENCODE_MODEL',
  'OPENCODE_MODEL_API_KEY',
  'OPENCODE_PROVIDER_CONNECTION',
  'OPENCODE_BIN',
  'OPENCODE_CPUS',
  'OPENCODE_MEMORY',
];

export function fail(message) {
  console.error(`✖ ${message}`);
  process.exit(1);
}

export function settings() {
  const envFile = path.join(root, '.env');
  const fromFile = existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')) : {};
  const values = {};
  for (const key of KEYS) values[key] = process.env[key] ?? fromFile[key];
  return values;
}

export function runtimeOf(values) {
  const runtime = values.OPENCODE_RUNTIME ?? 'native';
  if (runtime !== 'native' && runtime !== 'docker') fail('OPENCODE_RUNTIME must be "native" or "docker".');
  return runtime;
}

/** Checks every setting a start needs (the model key is resolved separately: resolveModelKey). */
export function checkSettings(values) {
  const url = values.OPENCODE_URL ? new URL(values.OPENCODE_URL) : null;
  if (!url || url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port) {
    fail('Set OPENCODE_URL in .env to http://127.0.0.1:<port>, e.g. http://127.0.0.1:4096');
  }
  if (!values.OPENCODE_SERVER_PASSWORD || values.OPENCODE_SERVER_PASSWORD.length < 16) {
    fail('Set OPENCODE_SERVER_PASSWORD in .env (at least 16 random characters).');
  }
  const [providerId, ...model] = (values.OPENCODE_MODEL ?? '').split('/');
  const provider = PROVIDERS[providerId ?? ''];
  if (!provider || model.length === 0) {
    fail(
      `Set OPENCODE_MODEL in .env to <provider>/<model>, e.g. google/gemini-3.5-flash-lite (providers: ${Object.keys(PROVIDERS).join(', ')}).`,
    );
  }
  const workspace = values.OPENCODE_WORKSPACE_DIR ? path.resolve(values.OPENCODE_WORKSPACE_DIR) : null;
  if (!workspace || !path.isAbsolute(values.OPENCODE_WORKSPACE_DIR)) {
    fail('Set OPENCODE_WORKSPACE_DIR in .env to an absolute folder, e.g. D:\\Aivanta-OpenCode-Test');
  }
  if (!existsSync(workspace) || !statSync(workspace).isDirectory())
    fail(`${workspace} does not exist: create it first.`);
  const inside = (child, parent) => child === parent || child.startsWith(parent + path.sep);
  if (path.parse(workspace).root === workspace) fail('OPENCODE_WORKSPACE_DIR cannot be a whole drive.');
  if (inside(workspace, root) || inside(root, workspace)) {
    fail('OPENCODE_WORKSPACE_DIR must be outside the Aivanta project folder (and not contain it).');
  }
  return { url, provider, workspace, port: url.port };
}

/**
 * Decrypts the stored key of an Aivanta provider connection in a short-lived helper
 * (packages/db/src/cli/opencode-key.ts). Only the helper sees the database URI and the master key;
 * the key comes back over the IPC channel, never through a terminal, file or log.
 */
function keyFromAivanta(type, connectionName) {
  return new Promise((resolve) => {
    const dbPackage = path.join(root, 'packages', 'db');
    const helper = spawn(
      process.execPath,
      [
        `--env-file-if-exists=${path.join(root, '.env')}`,
        '--import',
        'tsx',
        path.join(dbPackage, 'src', 'cli', 'opencode-key.ts'),
        type,
        connectionName ?? '',
      ],
      { cwd: dbPackage, stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true },
    );
    let reply = null;
    let stderr = '';
    helper.on('message', (message) => {
      reply = message;
    });
    helper.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    helper.on('error', (err) => resolve({ ok: false, error: err.message }));
    helper.on('close', () =>
      resolve(reply ?? { ok: false, error: stderr.trim().split(/\r?\n/).at(-1) || 'no answer' }),
    );
  });
}

/**
 * The model key OpenCode gets: OPENCODE_MODEL_API_KEY when set, otherwise the key Aivanta already
 * stores for this provider (the connection named in OPENCODE_PROVIDER_CONNECTION, or the only one).
 */
export async function resolveModelKey(values, provider) {
  if (values.OPENCODE_MODEL_API_KEY) {
    return { apiKey: values.OPENCODE_MODEL_API_KEY, source: 'OPENCODE_MODEL_API_KEY in .env' };
  }
  const reply = await keyFromAivanta(provider.aivantaType, values.OPENCODE_PROVIDER_CONNECTION);
  if (!reply.ok) {
    fail(
      [
        `OpenCode needs a ${provider.name} key for ${values.OPENCODE_MODEL}, and Aivanta's could not be reused: ${reply.error}`,
        `  Fix that, or put a ${provider.name} key in the root .env as OPENCODE_MODEL_API_KEY=<key> (get one at ${provider.where}).`,
      ].join('\n'),
    );
  }
  return {
    apiKey: reply.apiKey,
    source: `Aivanta's ${provider.name} connection "${reply.connectionName}"`,
    connectionModel: reply.defaultModel,
  };
}

/** OpenCode's config: the model and the permission rules. */
export function openCodeConfig(values) {
  return JSON.stringify({
    $schema: 'https://opencode.ai/config.json',
    model: values.OPENCODE_MODEL,
    permissions: PERMISSIONS,
  });
}

export async function answers(url, password) {
  const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`;
  try {
    const response = await fetch(new URL('/api/info', url), {
      headers: { authorization },
      signal: AbortSignal.timeout(2_000),
    });
    if (response.ok) return { ok: true, version: (await response.json()).version };
    return { ok: false, status: response.status };
  } catch {
    return { ok: false, status: null };
  }
}

export async function waitUntilReady(url, password, isAlive = () => true) {
  for (let i = 0; i < 60; i += 1) {
    const result = await answers(url, password);
    if (result.ok) return result.version;
    if (result.status === 401)
      fail('OpenCode is up but refused the password: is another server on this port?');
    if (!isAlive()) return null;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  return null;
}

export function maskSecrets(text, values, extra = []) {
  let masked = text;
  for (const secret of [values.OPENCODE_SERVER_PASSWORD, values.OPENCODE_MODEL_API_KEY, ...extra]) {
    if (secret) masked = masked.split(secret).join('[redacted]');
  }
  return masked;
}
