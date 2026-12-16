/**
 * JACos service worker — what makes "install as an app" and offline playback
 * real.
 *
 * Two jobs, nothing clever:
 *  1. Cache the app shell (HTML/JS/CSS/icons) so the installed app opens with
 *     no network, and serves an offline page for unknown routes.
 *  2. Leave audio alone. Track audio lives in Cache Storage under the player's
 *     own bucket (`jacos-audio-v1`), which the page manages and evicts. The
 *     worker must not intercept those requests or it would fight the player.
 *
 * Never cache /api/sc: an api-v2 answer is short-lived by design.
 *
 * The shell cache name carries a version (`jacos-v5-shell`). Bumping it on a
 * release is what actually evicts the previous app on activation: without the
 * bump, a browser that already had the app kept serving the HTML it cached the
 * first time and a deploy looked like it had not happened at all.
 */

const VERSION = 'jacos-v5';
const SHELL = `${VERSION}-shell`;
const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/favicon-192.png',
  '/favicon-512.png',
  '/favicon-maskable.png',
  '/apple-touch-icon.png',
  '/manifest.webmanifest',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL).then((cache) => cache.addAll(SHELL_ASSETS).catch(() => undefined)).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('jacos-v') && k !== SHELL).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
      .then(async () => {
        // tell every open page that the app it is holding is now out of date,
        // so it can offer a reload instead of quietly serving yesterday's code
        const clients = await self.clients.matchAll({ type: 'window' });
        for (const client of clients) client.postMessage('jacos:updated');
      }),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // SoundCloud CDN, Supabase: untouched
  if (url.pathname.startsWith('/api/')) return; // never cache the bridge
  if (url.pathname.startsWith('/src/') || url.pathname.includes('@vite')) return; // dev server

  // Navigation: network first (fresh build), fall back to the cached shell.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((res) => {
          // Only a real HTML 200 may become the shell. A 404 page (or an error
          // page from the CDN) cached as index.html used to leave the app on a
          // blank grey screen on every later visit. An *asset* path that answers
          // HTML is the SPA fallback catching a missing file — never the shell.
          const isAssetPath = /\.[a-z0-9]{2,5}$/i.test(url.pathname) && !/\/index\.html?$/i.test(url.pathname);
          if (isAssetPath) {
            // a missing bundle: drop any cached shell so the next load is clean
            event.waitUntil(caches.delete(SHELL).catch(() => undefined));
            return res;
          }
          if (res.ok && (res.headers.get('content-type') || '').includes('text/html')) {
            const copy = res.clone();
            caches.open(SHELL).then((c) => c.put('/index.html', copy)).catch(() => undefined);
          }
          return res;
        })
        .catch(async () => {
          const cached = await caches.match('/index.html');
          return cached ?? Response.error();
        }),
    );
    return;
  }

  // Static assets (hashed filenames): cache first, they never change.
  if (/\.(?:js|css|woff2?|svg|png|jpg|jpeg|webp|webmanifest)$/.test(url.pathname)) {
    event.respondWith(
      caches.match(request).then(
        (hit) =>
          hit ??
          fetch(request).then((res) => {
            if (res.ok) {
              const copy = res.clone();
              caches.open(SHELL).then((c) => c.put(request, copy)).catch(() => undefined);
            }
            return res;
          }),
      ),
    );
  }
});

/** Let the page clear the shell cache (Settings → clear everything). */
self.addEventListener('message', (event) => {
  if (event.data === 'jacos:clear-shell') {
    void caches.delete(SHELL);
  }
});
