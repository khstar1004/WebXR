import { defineConfig } from 'vite';
import basicSsl from '@vitejs/plugin-basic-ssl';

// WebXR requires a secure context, but `localhost` already counts as one --
// so plain HTTP is fine for the desktop preview and avoids a cert warning.
// Reaching the Quest over the LAN does need real HTTPS: `npm run dev:quest`.
export default defineConfig(({ mode }) => ({
  plugins: mode === 'quest' ? [basicSsl()] : [],
  server: { host: true, port: 5173 },
  build: {
    target: 'es2022',
    outDir: 'dist',
    // ...and no module-preload helper either. Vite emits `__vitePreload` into
    // the entry chunk and has every dynamically-imported chunk import it, which
    // re-creates exactly the cycle `manualChunks` above was added to break:
    // the entry is suspended on its top-level await, so the helper never
    // finishes evaluating, so the dynamic import never resolves. Splitting
    // three was necessary but not sufficient; this is the other half.
    modulePreload: false,
    rollupOptions: {
      output: {
        // Three must be its own chunk, not folded into the entry.
        //
        // `main.js` uses top-level await, so the entry chunk stays mid-
        // evaluation while it boots. Anything it `import()`s dynamically -- the
        // GLTF loader, the meshopt decoder -- pulls three in, and if three
        // lives in the entry chunk that dynamic import is waiting on a module
        // that is waiting on it. The production build deadlocked on a title
        // card; dev never showed it, because unbundled modules have no such
        // cycle. Splitting three breaks the cycle (and halves the entry).
        manualChunks(id) {
          // Core *and* addons. Naming only 'three' leaves the addons -- the
          // GLTF loader, the meshopt decoder -- in chunks of their own that
          // still carry an edge back to the entry, which is the cycle we are
          // trying to break. Folding them in costs ~70 kB that this app always
          // loads anyway and removes the last lazily-loaded chunk that could
          // depend on a module suspended on a top-level await.
          if (id.includes('node_modules/three')) return 'three';
          return undefined;
        },
      },
    },
  },
}));
