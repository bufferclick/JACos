import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import pkg from './package.json';
import { soundcloudDevBridge } from './scripts/devBridge';

/**
 * `dist/version.json` — what the *server* is running, next to what this tab is
 * running.
 *
 * The app is a single-page bundle behind a service worker, so a browser that
 * already has it open keeps the old code until something tells it otherwise.
 * Shipping the number with the build means the page can ask "is what I have the
 * newest thing on the server?" every few minutes and offer a reload — instead of
 * someone seeing last week's version and assuming the deploy never happened.
 */
function versionFile(stamp: string): Plugin {
  return {
    name: 'jacos-version-json',
    apply: 'build',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: JSON.stringify({ version: pkg.version, builtAt: stamp }),
      });
    },
  };
}

/**
 * The version, written into the HTML by the build.
 *
 * `index.html` used to carry `JACos v0.7.0` as plain text, so it stopped being
 * true the moment `package.json` moved and quietly disagreed with the app for a
 * whole release. Anything a static file says about the version is now stamped
 * from one place.
 */
function versionHtml(): Plugin {
  return {
    name: 'jacos-version-html',
    transformIndexHtml(html) {
      return html
        .replace(/JACos v\d+\.\d+\.\d+/g, `JACos v${pkg.version}`)
        .replace('</head>', `  <meta name="jacos-version" content="${pkg.version}" />\n  </head>`);
    },
  };
}

export default defineConfig(({ command }) => {
  const stamp = command === 'build' ? new Date().toISOString() : '';

  return {
    // In dev/preview there is no Cloudflare edge, so a local /api/sc bridge
    // stands in for the Pages Function (same contract, same fallbacks).
    plugins: [
      react(),
      versionHtml(),
      ...(command === 'build' ? [versionFile(stamp)] : [soundcloudDevBridge()]),
    ],
    // Build stamp, surfaced in the footer / Settings → About so a stale deploy
    // can be told apart from an old version number.
    define: {
      __BUILD_TIME__: JSON.stringify(stamp),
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
  };
});
