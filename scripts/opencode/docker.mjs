// The optional Docker runtime for OpenCode (ADR-039): `OPENCODE_RUNTIME=docker`.
//
// The container is unprivileged (all capabilities dropped, no new privileges), its root filesystem
// read-only, with CPU, memory and process limits. Its port is published on 127.0.0.1 only, the
// Docker socket is never mounted, and the only host folder it sees is OPENCODE_WORKSPACE_DIR, at
// /workspace. It receives exactly three values: OpenCode's server password, the model's API key
// (by default the one Aivanta stores, ADR-041) and OpenCode's config (model + permission rules). No database URI, master key or other secret.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import {
  OPENCODE_VERSION,
  checkSettings,
  fail,
  maskSecrets,
  openCodeConfig,
  resolveModelKey,
  root,
  settings,
  waitUntilReady,
} from './common.mjs';

const IMAGE = `aivanta-opencode:${OPENCODE_VERSION}`;
const CONTAINER = 'aivanta-opencode';
const CONTAINER_PORT = 4096;

function docker(args, options = {}) {
  return spawnSync('docker', args, { encoding: 'utf8', windowsHide: true, ...options });
}

function requireDocker() {
  const result = docker(['version', '--format', '{{.Server.Version}}']);
  if (result.error?.code === 'ENOENT') {
    fail(
      'Docker is not installed. Install Docker Desktop (it sets up WSL 2), start it, then run this again — or use the native runtime (OPENCODE_RUNTIME=native).',
    );
  }
  if (result.status !== 0)
    fail('Docker is installed but not running: start Docker Desktop, then run this again.');
  return result.stdout.trim();
}

function containerState() {
  const result = docker(['inspect', '--format', '{{.State.Status}}', CONTAINER]);
  return result.status === 0 ? result.stdout.trim() : null;
}

export function build() {
  requireDocker();
  console.log(`Building ${IMAGE} …`);
  const result = docker(['build', '--pull', '-t', IMAGE, path.join(root, 'deploy', 'opencode')], {
    stdio: 'inherit',
  });
  if (result.status !== 0) fail('The image did not build (see the output above).');
}

export async function start() {
  const values = settings();
  const { url, provider, workspace, port } = checkSettings(values);
  requireDocker();
  const state = containerState();
  if (state === 'running') {
    console.log(
      `${CONTAINER} is already running. Stop it first with \`pnpm opencode:stop\` to apply new settings.`,
    );
    return;
  }
  if (state) docker(['rm', CONTAINER]);
  if (docker(['image', 'inspect', IMAGE]).status !== 0) build();
  const key = await resolveModelKey(values, provider);

  const args = [
    'run',
    '--detach',
    '--name',
    CONTAINER,
    '--read-only',
    '--tmpfs',
    '/tmp:rw,nosuid,nodev,size=256m',
    '--tmpfs',
    '/home/agent:rw,nosuid,nodev,size=512m,uid=10001,gid=10001',
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges:true',
    '--cpus',
    values.OPENCODE_CPUS ?? '1',
    '--memory',
    values.OPENCODE_MEMORY ?? '1g',
    '--memory-swap',
    values.OPENCODE_MEMORY ?? '1g',
    '--pids-limit',
    '256',
    '--publish',
    `127.0.0.1:${port}:${CONTAINER_PORT}`,
    '--mount',
    `type=bind,source=${workspace},target=/workspace`,
    // Names only: Docker reads the values from this process's environment, so they never appear
    // on a command line (process lists). Like any container setting, `docker inspect` shows them
    // to whoever can run Docker on this machine.
    '--env',
    'OPENCODE_SERVER_PASSWORD',
    '--env',
    provider.keyVar,
    '--env',
    'OPENCODE_CONFIG_CONTENT',
    IMAGE,
  ];
  const result = docker(args, {
    env: {
      ...process.env,
      OPENCODE_SERVER_PASSWORD: values.OPENCODE_SERVER_PASSWORD,
      [provider.keyVar]: key.apiKey,
      OPENCODE_CONFIG_CONTENT: openCodeConfig(values),
    },
  });
  if (result.status !== 0) fail(`docker run failed: ${result.stderr.trim()}`);
  const version = await waitUntilReady(url, values.OPENCODE_SERVER_PASSWORD);
  if (!version) fail(`OpenCode did not answer at ${url.origin} within 60 s: see \`pnpm opencode:logs\`.`);
  console.log(`✔ OpenCode ${version} is running at ${url.origin} (Docker, model ${values.OPENCODE_MODEL})`);
  console.log(`  Model key: from ${key.source}`);
  console.log(`  Workspace: ${workspace} → /workspace (the only host folder it can see)`);
}

export function stop() {
  requireDocker();
  if (!containerState()) {
    console.log(`${CONTAINER} is not running.`);
    return;
  }
  docker(['stop', CONTAINER], { stdio: 'inherit' });
  docker(['rm', CONTAINER]);
  console.log(`✔ ${CONTAINER} stopped and removed (the workspace folder is untouched).`);
}

export async function status() {
  requireDocker();
  const state = containerState();
  console.log(`Runtime: docker · container ${CONTAINER}: ${state ?? 'not created'}`);
  const values = settings();
  if (state === 'running' && values.OPENCODE_URL && values.OPENCODE_SERVER_PASSWORD) {
    const version = await waitUntilReady(new URL(values.OPENCODE_URL), values.OPENCODE_SERVER_PASSWORD);
    console.log(
      version ? `OpenCode ${version} answers at ${values.OPENCODE_URL}` : 'OpenCode does not answer',
    );
  }
}

export function logs() {
  requireDocker();
  const result = docker(['logs', '--tail', '200', CONTAINER]);
  if (result.status !== 0) fail(result.stderr.trim() || `${CONTAINER} does not exist.`);
  process.stdout.write(maskSecrets(`${result.stdout}${result.stderr}`, settings()));
}
