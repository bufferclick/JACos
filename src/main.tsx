import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke, isTauri } from '@tauri-apps/api/core';
import '@fontsource-variable/inter';
import './styles.css';
import App from './App';
import { applyTheme, getThemePref, holdCachedPaint, paintStoredProfileTheme, paintStoredTheme, revealApp, watchSystemTheme } from './lib/theme';

// Legacy hash URLs (/#/likes) become real paths (/likes) once, silently, so
// old shared links keep working — and nothing ever writes a `#` again.
import { installLinkInterceptor, installPointerFocusGuard } from './lib/router';
import { registerServiceWorker } from './lib/pwa';
import { startUpdateWatch } from './lib/updateWatch';
import { initAccount } from './lib/account';
import { loadStoredSession } from './lib/supabase';

// A recovery reload from an older build went to `?fresh=<timestamp>`; that
// query string is noise in the address bar and in shared links, so drop it.
try {
  const params = new URLSearchParams(window.location.search);
  if (params.has('fresh')) {
    params.delete('fresh');
    const q = params.toString();
    window.history.replaceState(null, '', window.location.pathname + (q ? `?${q}` : '') + window.location.hash);
  }
} catch {
  /* ignore */
}

// Say something immediately: the page is dark and empty until React paints,
// and an unexplained empty page is exactly what reads as "grey screen".
try {
  const boot = document.getElementById('root');
  if (boot && boot.childElementCount === 0) {
    boot.innerHTML =
      '<div data-jacos-boot-placeholder style="display:grid;place-items:center;min-height:60vh;font-family:Inter,system-ui,sans-serif;color:var(--orange,#ff5500);font-size:13px;letter-spacing:.08em;font-weight:800">[\\]</div>';
  }
} catch {
  /* ignore */
}

if (window.location.hash.startsWith('#/')) {
  const legacy = window.location.hash.slice(1);
  window.history.replaceState(null, '', legacy || '/');
} else if (window.location.hash === '#') {
  window.history.replaceState(null, '', window.location.pathname || '/');
}

/*
 * Read the session *before* anything asks who is signed in.
 *
 * `initAccount()` does this too, but asynchronously and after the first render,
 * so the very first pass through the app — the one that decides whose colours
 * to wear — saw "nobody signed in" and painted the default orange over the tint
 * this browser had stored. Restoring it here is the same localStorage read, on
 * the same tick as the first paint. If the token turns out to be stale,
 * `initAccount()` refreshes it or signs out, and the theme follows.
 */
loadStoredSession();

/*
 * Theme first, paint second.
 *
 * The mode was always applied here, and the *tint* was painted here too, but
 * from the last visit's cache rather than from an account we have read — the
 * session arrives a moment later. So:
 *
 *   1. the cache is painted synchronously, before the first frame;
 *   2. the hold keeps it from being stripped while the account loads — it is
 *      released by `loadMine()`, which is the first code that knows who is
 *      signed in;
 *   3. the root stays hidden until the paint is finished (`data-booting`,
 *      removed on the second frame).
 *
 * Which tint: the profile in the address bar if it is one (a shared link opens
 * in the owner's colours, not yours), otherwise your own.
 */
holdCachedPaint(true);
try {
  const parts = window.location.pathname.split('/').filter(Boolean);
  const first = (parts[0] ?? '').toLowerCase();
  const RESERVED = new Set([
    'soundcloud', 'user', 'u', 'playlist', 'playlists', 'resolve', 'search', 'likes', 'library',
    'recent', 'recently-played', 'most-played', 'mostplayed', 'account', 'signin', 'public', 'api',
    'assets', 'static', 'settings', 'raw', 'download', 'offline', 'sitemap', 'robots', 'favicon',
    'og', 'manifest', 'index', 'help', 'about', 'upload', 'notifications', 'mod', 'songs',
    'changelog', 'whats-new', 'request', 'hyped', 'leaderboard',
  ]);
  const profile = first === 'u' ? parts[1] : first && !RESERVED.has(first) ? parts[0] : undefined;
  if (profile) paintStoredProfileTheme(decodeURIComponent(profile));
  else paintStoredTheme();
} catch {
  paintStoredTheme();
}
applyTheme(getThemePref());
watchSystemTheme();

installLinkInterceptor();
installPointerFocusGuard();
if (!isTauri()) {
  registerServiceWorker();
  // Never leave a browser tab on an old bundle: /version.json decides.
  startUpdateWatch();
}
/*
 * Who the tint belongs to is decided by the App, not here: `loadMine()` releases
 * the hold when nobody is signed in (the cache is then a stranger's colour) and
 * when the signed-in profile has actually been read. Nothing else releases it.
 */
void initAccount();

const container = document.getElementById('root');
if (!container) throw new Error('Missing #root element');

function showDesktopWindow(): void {
  if (!isTauri()) return;
  void invoke('app_ready').catch((error) => console.error('Could not show the JACos startup error:', error));
}

function bootFailed(err: unknown): void {
  // If React never mounts, the page is a grey rectangle and the user has no
  // way out. Always leave a visible, working reload instead.
  console.error('JACos failed to start:', err);
  container!.innerHTML = `
    <div style="max-width:560px;margin:18vh auto;padding:0 24px;font-family:Inter,system-ui,sans-serif;color:#e8e8e8">
      <h1 style="font-size:22px;margin:0 0 10px">JACo&rsquo;s could not start</h1>
      <p style="color:#a9a9a9;line-height:1.6;font-size:14px">This is usually a stale cached copy after an update. One reload fixes it — signed-in library data is stored in your Supabase account.</p>
      <button onclick="location.reload()" style="margin-top:14px;padding:10px 18px;border:0;border-radius:999px;background:#f50;color:#fff;font-weight:700;font-size:14px;cursor:pointer">Reload</button>
      <p style="margin-top:10px;color:#6f6f6f;font-size:12px">Still stuck? Open Settings → Reset connection, or clear this site&rsquo;s data.</p>
    </div>`;
  revealApp();
  showDesktopWindow();
}

try {
  createRoot(container).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
  // A hidden Tauri WebView may pause requestAnimationFrame. Its first committed
  // React layout effect reveals the theme and tells Rust to show the window;
  // browsers can use the usual two-frame first-paint guard.
  if (!isTauri()) {
    requestAnimationFrame(() => requestAnimationFrame(() => revealApp()));
  }
} catch (err) {
  bootFailed(err);
}

// A throw during the first render escapes the try above (React schedules it).
window.addEventListener('error', (event) => {
  if (!container.childElementCount) bootFailed(event.error ?? event.message);
});
