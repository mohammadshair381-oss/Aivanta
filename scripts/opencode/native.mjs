// The native Windows runtime for OpenCode (ADR-040, the default: `OPENCODE_RUNTIME=native`).
//
// Starts the installed OpenCode (`opencode serve`) as a background process on 127.0.0.1 only, with
// its server password, working in OPENCODE_WORKSPACE_DIR. It gets a clean environment: system
// basics plus its password, its config (model + permission rules) and the one model key (by
// default the key Aivanta already stores for that provider, ADR-041). Never the database URI, the
// master key or anything else from .env. Its home, config, data, cache and temp
// folders are redirected to .data/opencode in this project, so it neither reads your own OpenCode
// settings nor writes to your user profile.
//
// Not a security boundary: OpenCode runs as your Windows user. The workspace and the "file tools
// only" rules are enforced by OpenCode itself; nothing at the operating-system level stops it from
// reaching other folders or the network (see docs/SECURITY.md).
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  OPENCODE_VERSION,
  answers,
  checkSettings,
  fail,
  maskSecrets,
  openCodeConfig,
  resolveModelKey,
  root,
  settings,
  waitUntilReady,
} from './common.mjs';

const dataDir = path.join(root, '.data', 'opencode');
const stateFile = path.join(dataDir, 'server.json');
const logFile = path.join(dataDir, 'server.log');
const isWindows = process.platform === 'win32';

/** The installed OpenCode: OPENCODE_BIN, the global npm install, or the PATH. */
function resolveBinary(values) {
  if (values.OPENCODE_BIN) {
    if (!existsSync(values.OPENCODE_BIN))
      fail(`OPENCODE_BIN points to ${values.OPENCODE_BIN}, which does not exist.`);
    return values.OPENCODE_BIN;
  }
  const npmGlobal =
    isWindows && process.env.APPDATA
      ? path.join(process.env.APPDATA, 'npm', 'node_modules', '@opencode', 'cli', 'bin', 'opencode.exe')
      : null;
  if (npmGlobal && existsSync(npmGlobal)) return npmGlobal;
  const which = spawnSync(isWindows ? 'where' : 'which', [isWindows ? 'opencode.exe' : 'opencode'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  const found = which.status === 0 ? which.stdout.split(/\r?\n/).find((line) => line.trim()) : null;
  if (found) return found.trim();
  return fail(
    `OpenCode is not installed. Install version ${OPENCODE_VERSION} (\`npm install -g @opencode/cli@${OPENCODE_VERSION}\`), or set OPENCODE_BIN to the path of opencode.exe.`,
  );
}

/** System basics plus OpenCode's own values; every folder it uses is inside .data/opencode. */
function childEnv(values, provider, apiKey) {
  const home = path.join(dataDir, 'home');
  const dirs = {
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
    XDG_CONFIG_HOME: path.join(dataDir, 'config'),
    XDG_DATA_HOME: path.join(dataDir, 'data'),
    XDG_CACHE_HOME: path.join(dataDir, 'cache'),
    XDG_STATE_HOME: path.join(dataDir, 'state'),
    TEMP: path.join(dataDir, 'tmp'),
    TMP: path.join(dataDir, 'tmp'),
    TMPDIR: path.join(dataDir, 'tmp'),
  };
  for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true });
  const env = {};
  for (const key of [
    'SystemRoot',
    'windir',
    'ComSpec',
    'PATHEXT',
    'SystemDrive',
    'PATH',
    'NUMBER_OF_PROCESSORS',
    'PROCESSOR_ARCHITECTURE',
    'OS',
  ]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return {
    ...env,
    ...dirs,
    OPENCODE_DISABLE_AUTOUPDATE: '1',
    // A config file in the workspace (which the agent can write) cannot change its rules.
    OPENCODE_DISABLE_PROJECT_CONFIG: '1',
    OPENCODE_DISABLE_CLAUDE_CODE: '1',
    // Only the configured model: no fallback to OpenCode's hosted free models.
    OPENCODE_DISABLE_FREE_MODELS: '1',
    OPENCODE_SERVER_PASSWORD: values.OPENCODE_SERVER_PASSWORD,
    OPENCODE_CONFIG_CONTENT: openCodeConfig(values),
    ...(apiKey ? { [provider.keyVar]: apiKey } : {}),
  };
}

function checkVersion(bin, env) {
  const result = spawnSync(bin, ['--version'], { encoding: 'utf8', windowsHide: true, env });
  const version = /(\d+\.\d+\.\d+)/.exec(`${result.stdout}${result.stderr}`)?.[1];
  if (!version) fail(`Could not read the version of ${bin}.`);
  const [major, minor] = version.split('.');
  const [wantMajor, wantMinor] = OPENCODE_VERSION.split('.');
  if (major !== wantMajor || minor !== wantMinor) {
    fail(
      `OpenCode ${version} is installed; agent tasks were built and checked against ${OPENCODE_VERSION}. Install it with \`npm install -g @opencode/cli@${OPENCODE_VERSION}\` (or point OPENCODE_BIN at a ${wantMajor}.${wantMinor}.x opencode.exe).`,
    );
  }
  return version;
}

function readState() {
  try {
    return JSON.parse(readFileSync(stateFile, 'utf8'));
  } catch {
    return null;
  }
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Only a process that is still OpenCode is stopped (process IDs are reused by Windows). */
function isOpenCode(pid) {
  if (!isWindows) return isAlive(pid);
  const result = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  return /opencode/i.test(result.stdout);
}

/** The addresses the server listens on, from the operating system (proves the localhost binding). */
function listeningAddresses(port) {
  if (!isWindows) return [];
  const result = spawnSync('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8', windowsHide: true });
  const lines = result.stdout.split(/\r?\n/).filter((line) => /LISTENING/.test(line));
  return lines
    .map((line) => line.trim().split(/\s+/))
    .filter((cols) => cols[1]?.endsWith(`:${port}`))
    .map((cols) => cols[1]);
}

function tail(file, lines = 200) {
  if (!existsSync(file)) return '';
  return readFileSync(file, 'utf8').split(/\r?\n/).slice(-lines).join('\n');
}

export async function start() {
  const values = settings();
  const { url, provider, workspace, port } = checkSettings(values);
  const bin = resolveBinary(values);
  const version = checkVersion(bin, childEnv(values, provider));

  const state = readState();
  if (state && isAlive(state.pid) && isOpenCode(state.pid)) {
    console.log(
      `OpenCode is already running (process ${state.pid}). Run \`pnpm opencode:stop\` first to apply new settings.`,
    );
    return;
  }
  const existing = await answers(url, values.OPENCODE_SERVER_PASSWORD);
  if (existing.ok || existing.status !== null) {
    fail(`Something already answers at ${url.origin}: stop it, or choose another port in OPENCODE_URL.`);
  }
  const key = await resolveModelKey(values, provider);
  const env = childEnv(values, provider, key.apiKey);

  const log = openSync(logFile, 'w');
  const child = spawn(
    bin,
    ['serve', '--hostname', '127.0.0.1', '--port', port, '--print-logs', '--log-level', 'info'],
    {
      cwd: workspace,
      env,
      detached: true,
      stdio: ['ignore', log, log],
      windowsHide: true,
    },
  );
  child.unref();
  writeFileSync(
    stateFile,
    JSON.stringify(
      {
        pid: child.pid,
        port,
        bin,
        version,
        workspace,
        model: values.OPENCODE_MODEL,
        keySource: key.source,
        startedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  );

  const ready = await waitUntilReady(url, values.OPENCODE_SERVER_PASSWORD, () => isAlive(child.pid));
  if (!ready) {
    console.error(maskSecrets(tail(logFile, 30), values, [key.apiKey]));
    fail(`OpenCode did not start (see the log above, or \`pnpm opencode:logs\`).`);
  }
  const addresses = listeningAddresses(port);
  console.log(
    `✔ OpenCode ${ready} is running natively at ${url.origin} (process ${child.pid}, model ${values.OPENCODE_MODEL})`,
  );
  if (addresses.length) console.log(`  Listening on: ${addresses.join(', ')} (this computer only)`);
  console.log(`  Model key: from ${key.source} (OpenCode receives it as ${provider.keyVar})`);
  const [, model] = values.OPENCODE_MODEL.split('/');
  if (key.connectionModel && key.connectionModel !== model) {
    console.log(`  Note: that connection's default model is ${key.connectionModel}; OpenCode uses ${model}.`);
  }
  console.log(`  Workspace: ${workspace} (a rule OpenCode follows, not an operating-system boundary)`);
  console.log(`  Its data and log: ${path.relative(root, dataDir)}`);
}

export async function stop() {
  const state = readState();
  if (!state) {
    console.log('OpenCode (native) is not running.');
    return;
  }
  if (isAlive(state.pid) && isOpenCode(state.pid)) {
    if (isWindows) {
      // /T stops the processes OpenCode started too.
      spawnSync('taskkill', ['/PID', String(state.pid), '/T', '/F'], { windowsHide: true });
    } else {
      process.kill(state.pid, 'SIGTERM');
    }
  }
  rmSync(stateFile, { force: true });
  const values = settings();
  for (let i = 0; i < 20; i += 1) {
    if (
      values.OPENCODE_URL &&
      (await answers(new URL(values.OPENCODE_URL), values.OPENCODE_SERVER_PASSWORD ?? '')).status === null
    )
      break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  console.log(`✔ OpenCode stopped (process ${state.pid}). The workspace folder is untouched.`);
}

export async function status() {
  const values = settings();
  const state = readState();
  const running = Boolean(state && isAlive(state.pid) && isOpenCode(state.pid));
  console.log(`Runtime: native · process ${running ? `${state.pid} running` : 'not running'}`);
  if (!running || !values.OPENCODE_URL) return;
  const url = new URL(values.OPENCODE_URL);
  const result = await answers(url, values.OPENCODE_SERVER_PASSWORD ?? '');
  console.log(
    result.ok
      ? `OpenCode ${result.version} answers at ${url.origin} (password accepted)`
      : `OpenCode does not answer at ${url.origin} (${result.status === 401 ? 'password refused' : 'no answer'})`,
  );
  const addresses = listeningAddresses(url.port);
  if (addresses.length) console.log(`Listening on: ${addresses.join(', ')}`);
  console.log(
    `Workspace: ${state.workspace} · model ${state.model ?? values.OPENCODE_MODEL} · model key from ${state.keySource ?? 'unknown'}`,
  );
}

/** OpenCode does not log its model key; a key from .env is masked here as well. */
export function logs() {
  if (!existsSync(logFile)) fail('No OpenCode log yet: start it with `pnpm opencode:start`.');
  process.stdout.write(`${maskSecrets(tail(logFile), settings())}\n`);
}

export function build() {
  console.log('Nothing to build for the native runtime: it uses the installed OpenCode.');
}
