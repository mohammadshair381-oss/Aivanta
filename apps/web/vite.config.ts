import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { type Plugin, defineConfig, loadEnv } from 'vite';
import { contentSecurityPolicy } from './src/csp.ts';
import { parseWebEnv } from './src/env.ts';

/** Production builds carry a Content-Security-Policy (P11-08); the dev server needs inline HMR code. */
function cspPlugin(apiUrl: string): Plugin {
  return {
    name: 'triggerx-csp',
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
  };
}

const pickViteEnv = (source: NodeJS.ProcessEnv) =>
  Object.fromEntries(Object.entries(source).filter(([key]) => key.startsWith('VITE_')));

export default defineConfig(({ mode }) => {
  // Fail fast with a readable message if VITE_* variables are invalid.
  const env = parseWebEnv({ ...loadEnv(mode, process.cwd(), 'VITE_'), ...pickViteEnv(process.env) });

  return {
    plugins: [react(), tailwindcss(), cspPlugin(env.VITE_API_URL)],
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
