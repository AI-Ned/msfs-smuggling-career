import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';

// electron-vite externalizes `dependencies` (better-sqlite3, a native module
// that must stay external, and node-simconnect, a pure-JS CommonJS package that
// is require()d from node_modules at runtime) for main/preload and bundles everything else,
// including the @smuggler/* workspace packages (devDependencies, TS source).
// The preload therefore ends up as one self-contained CJS file, which is what a
// sandboxed preload needs. See https://electron-vite.org/guide/dependency-handling
export default defineConfig({
  main: {},
  preload: {},
  renderer: {
    plugins: [react()],
  },
});
