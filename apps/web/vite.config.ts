import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';
import { parseWebEnv } from './src/env.ts';

export default defineConfig(({ mode }) => {
  // Fail fast with a readable message if VITE_* variables are invalid.
  parseWebEnv(loadEnv(mode, process.cwd(), 'VITE_'));

  return {
    plugins: [react()],
    server: { host: 'localhost', port: 5173, strictPort: true },
    preview: { host: 'localhost', port: 4173, strictPort: true },
    build: { sourcemap: true, target: 'es2022' },
  };
});
