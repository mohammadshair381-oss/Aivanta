import { defineConfig } from 'tsup';

// Bundle the app together with the workspace packages (which ship TypeScript source);
// third-party dependencies stay external and are installed from package.json.
export default defineConfig({
  entry: ['src/main.ts'],
  format: ['esm'],
  platform: 'node',
  target: 'node24',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  noExternal: [/^@triggerx\//],
});
