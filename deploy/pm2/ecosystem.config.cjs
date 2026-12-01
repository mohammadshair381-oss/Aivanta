// PM2 process file for a non-container host (P12-03). Nothing installs PM2 for you; see
// docs/DEPLOYMENT.md ("Without containers"). From the repository root, after `pnpm build`:
//   pm2 start deploy/pm2/ecosystem.config.cjs
// The API and the worker read the repository root .env (copy .env.example); the web server reads
// WEB_* below.
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const app = (name, dir, script, extra = {}) => ({
  name,
  cwd: path.join(root, dir),
  script,
  // cwd is the app folder, so this is the repository root .env.
  node_args: '--env-file-if-exists=../../.env',
  exec_mode: 'fork',
  autorestart: true,
  // Exponential back-off between crash restarts (100 ms doubling up to 15 s).
  exp_backoff_restart_delay: 100,
  max_restarts: 50,
  // Windows does not deliver SIGTERM reliably: PM2 sends {type:'shutdown'} over IPC instead,
  // which the API, the worker and the web server handle with a graceful stop.
  shutdown_with_message: true,
  merge_logs: true,
  time: true,
  ...extra,
});

module.exports = {
  apps: [
    app('aivanta-api', 'apps/api', 'dist/main.js', { kill_timeout: 20_000 }),
    // Add more worker entries (with distinct WORKER_ID values) to run several workers on one host.
    app('aivanta-worker', 'apps/worker', 'dist/main.js', {
      kill_timeout: 45_000,
      // Recycle a worker whose memory keeps growing (the built-in supervisor does the same).
      max_memory_restart: '768M',
    }),
    app('aivanta-web', 'apps/web', 'serve.mjs', {
      node_args: '',
      env: { WEB_HOST: '127.0.0.1', WEB_PORT: '8080' },
    }),
  ],
};
