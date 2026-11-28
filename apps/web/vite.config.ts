import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';
import { parseWebEnv } from './src/env.ts';

export default defineConfig(({ mode }) => {
  // Fail fast with a readable message if VITE_* variables are invalid.
  parseWebEnv(loadEnv(mode, process.cwd(), 'VITE_'));

  return {
    plugins: [react(), tailwindcss()],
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
