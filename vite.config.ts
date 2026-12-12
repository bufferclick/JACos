import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { soundcloudDevBridge } from './scripts/devBridge';

export default defineConfig(({ command }) => ({
  // In dev/preview there is no Cloudflare edge, so a local /api/sc bridge
  // stands in for the Pages Function (same contract, same fallbacks).
  plugins: [react(), ...(command === 'build' ? [] : [soundcloudDevBridge()])],
  // Build stamp, surfaced in the footer / Settings → About so a stale deploy
  // can be told apart from an old version number.
  define: {
    __BUILD_TIME__: JSON.stringify(command === 'build' ? new Date().toISOString() : ''),
  },
  // Absolute base, deliberately.
  //
  // This was `./` "so the build works under any path". It does the opposite:
  // with relative URLs the browser resolves `./assets/index-<hash>.js` against
  // the *current* directory, so `/playlist/tests` asks for
  // `/playlist/assets/index-<hash>.js` — a 404, because `_redirects` rewrites
  // every unknown path to index.html and the server answers HTML for a script
  // request. The app never boots and the page stays empty.
  //
  // That is why a link "only worked when you had just navigated to it": a
  // client-side navigation reuses the JS already loaded, while a refresh or a
  // pasted URL has to fetch the bundle again — at the wrong path.
  base: '/',
  // The Arena preview proxies the app under an e2b.app subdomain; allow it.
  server: { host: '0.0.0.0', port: 5173, allowedHosts: true },
  preview: { host: '0.0.0.0', port: 4173, allowedHosts: true },
  build: {
    target: 'es2020',
    // One chunk per entry, no runtime `import()` chasing relative paths.
    assetsInlineLimit: 0,
  },
}));
