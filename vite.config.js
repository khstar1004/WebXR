import { defineConfig } from 'vite';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { attachParty } from './server/party.mjs';

// The multiplayer relay rides on Vite's own HTTP server, dev and preview
// alike, so two operators reach it on the same host and port as the page --
// through the LAN, through the funnel, whichever. Vite's HMR socket claims
// only upgrades that speak `vite-hmr`; the relay claims only `/party`.
const partyRelay = () => ({
  name: 'party-relay',
  configureServer(server) {
    if (server.httpServer) attachParty(server.httpServer, { log: (s) => server.config.logger.info(s) });
  },
  configurePreviewServer(server) {
    if (server.httpServer) attachParty(server.httpServer, { log: (s) => server.config.logger.info(s) });
  },
});

// WebXR requires a secure context, but `localhost` already counts as one --
// so plain HTTP is fine for the desktop preview and avoids a cert warning.
// Reaching the Quest over the LAN does need real HTTPS: `npm run dev:quest`.
export default defineConfig(({ mode }) => ({
  plugins: [partyRelay(), ...(mode === 'quest' ? [basicSsl()] : [])],
  server: {
    host: true,
    port: 5173,
    // Tailscale Funnel terminates TLS on `<node>.ts.net:443` and proxies to us
    // over plain HTTP, so the Host header arrives as the ts.net name. Vite 7
    // rejects unrecognised hosts by default ("Blocked request"), which is the
    // whole page, not just an asset. Allowing the suffix covers the node
    // getting renamed or the tailnet moving.
    allowedHosts: ['.ts.net'],
    // Funnel's public port is 443, but the dev server listens on 5173. Left
    // alone the HMR client dials wss://<node>.ts.net:5173, which nothing is
    // listening on from the public side -- the page loads and then hangs
    // retrying. Only pin this for the funnel mode; LAN and localhost want the
    // default, where client port and server port genuinely match.
    hmr: mode === 'funnel' ? { protocol: 'wss', clientPort: 443 } : undefined,
  },
  // The headset is better served the built bundle than the dev server: dev
  // hands out all 53 source modules as separate requests, and over a relayed
  // link that is 53 round trips before the first frame. The build collapses
  // them into two chunks. Same host allowance applies -- Funnel proxies here
  // too, and the port matches the dev server so the funnel config is unchanged.
  preview: {
    host: true,
    port: 5173,
    allowedHosts: ['.ts.net'],
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
    // `dist/` is served live (`vite preview`, `npm run party`) while it is
    // rebuilt. Emptying it first opens a few-second window in which a page
    // that just fetched index.html asks for a chunk that is gone -- on a
    // headset that surfaces as "로드 실패: /assets/index-….js" and looks like
    // a broken link. Leave old chunks in place; they cost disk, not correctness.
    emptyOutDir: false,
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
