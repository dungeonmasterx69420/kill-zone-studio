// Bundles the Electron main process (electron/main.ts + the server modules it loads) into
// dist-electron/main.mjs. The app page itself is built by vite.config.ts into dist/.
import { defineConfig } from 'vite';
import { builtinModules } from 'node:module';

export default defineConfig({
  publicDir: false, // public/ belongs to the app page build
  build: {
    outDir: 'dist-electron',
    emptyOutDir: true,
    target: 'node22',
    ssr: 'electron/main.ts',
    minify: false,
    sourcemap: false,
    rollupOptions: {
      external: ['electron', 'electron-updater', ...builtinModules, ...builtinModules.map((m) => `node:${m}`)],
      output: { format: 'es', entryFileNames: 'main.mjs', codeSplitting: false },
    },
  },
  ssr: { noExternal: true, external: ['electron', 'electron-updater'] },
});
