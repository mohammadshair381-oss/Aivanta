import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { type Plugin, defineConfig, loadEnv } from 'vite';
import { contentSecurityPolicy, securityHeaders } from './src/csp.ts';
import { assertHostedBuildEnv, parseWebEnv } from './src/env.ts';

/** Production builds carry a Content-Security-Policy (P11-08); the dev server needs inline HMR code. */
function cspPlugin(apiUrl: string): Plugin {
  return {
    name: 'aivanta-csp',
    apply: 'build',
    // Right after <meta charset>, so the policy applies before any script or style is read.
    transformIndexHtml: (html) =>
      html.replace(
        /(<meta charset="UTF-8" \/>)/,
        [
          '$1',
          `    <meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy(apiUrl)}" />`,
          '    <meta name="referrer" content="no-referrer" />',
        ].join('\n'),
      ),
    // The same policy as response headers, for `pnpm start:web` (serve.mjs) and other servers.
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'security-headers.json',
        source: `${JSON.stringify(securityHeaders(apiUrl), null, 2)}\n`,
      });
    },
  };
}

const pickViteEnv = (source: NodeJS.ProcessEnv) =>
  Object.fromEntries(Object.entries(source).filter(([key]) => key.startsWith('VITE_')));

// The repository root holds the one local .env (shared with the API and worker); Vite only
// exposes its VITE_* values to the browser.
const ENV_DIR = path.resolve(import.meta.dirname, '../..');

export default defineConfig(({ mode }) => {
  // Fail fast with a readable message if VITE_* variables are invalid.
  const source = { ...loadEnv(mode, ENV_DIR, 'VITE_'), ...pickViteEnv(process.env) };
  const env = parseWebEnv(source);
  assertHostedBuildEnv({ ...source, VERCEL: process.env.VERCEL });

  return {
    plugins: [react(), tailwindcss(), cspPlugin(env.VITE_API_URL)],
    envDir: ENV_DIR,
    resolve: { alias: { '@': path.resolve(import.meta.dirname, './src') } },
    server: { host: 'localhost', port: 5173, strictPort: true },
    preview: { host: 'localhost', port: 4173, strictPort: true },
    build: {
      sourcemap: true,
      target: 'es2022',
      // Lazy chunks (CodeMirror, charts, mock API) are large by nature; the real budget —
      // initial JS ≤ 300 KB gzipped — is enforced by scripts/check-bundle.mjs after each build.
      chunkSizeWarningLimit: 800,
    },
  };
});
