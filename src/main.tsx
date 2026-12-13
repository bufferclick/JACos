import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
import './styles.css';
import App from './App';
import { applyTheme, getThemePref, paintStoredProfileTheme, paintStoredTheme, revealApp, watchSystemTheme } from './lib/theme';

// Legacy hash URLs (/#/likes) become real paths (/likes) once, silently, so
// old shared links keep working — and nothing ever writes a `#` again.
import { installLinkInterceptor, installPointerFocusGuard } from './lib/router';
import { registerServiceWorker } from './lib/pwa';
import { startUpdateWatch } from './lib/updateWatch';
import { initAccount } from './lib/account';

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
      '<div style="display:grid;place-items:center;min-height:60vh;font-family:Inter,system-ui,sans-serif;color:var(--orange,#ff5500);font-size:13px;letter-spacing:.08em;font-weight:800">[\\]</div>';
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
 * Theme first, paint second.
 *
 * The mode was always applied here, but the *tint* was not: it arrived with the
 * signed-in profile some hundreds of milliseconds later, so a refresh visibly
 * loaded the default colours and then changed. Two things fix that order —
 * the root is hidden until the theme exists (`data-booting`, removed on the
 * second frame), and the stored tint is repainted synchronously from the last
 * profile we saw, before anything is drawn.
 */
applyTheme(getThemePref());
/*
 * Which tint to start in: the profile in the address bar if it is one (a shared
 * link opens in the owner's colours, not yours), otherwise your own. Both are
 * cached locally, so this costs nothing and happens before the first frame.
 */
try {
  const first = (window.location.pathname.split('/').filter(Boolean)[0] ?? '').toLowerCase();
  const RESERVED = new Set([
    'soundcloud', 'user', 'u', 'playlist', 'playlists', 'resolve', 'search', 'likes', 'library',
    'recent', 'recently-played', 'most-played', 'mostplayed', 'account', 'signin', 'public', 'api',
    'assets', 'static', 'settings', 'raw', 'download', 'offline', 'sitemap', 'robots', 'favicon',
    'og', 'manifest', 'index', 'help', 'about', 'upload', 'notifications', 'mod', 'songs',
    'changelog', 'whats-new', 'request', 'hyped', 'leaderboard',
  ]);
  if (first && !RESERVED.has(first)) paintStoredProfileTheme(first);
  else paintStoredTheme();
} catch {
  paintStoredTheme();
}
watchSystemTheme();

installLinkInterceptor();
installPointerFocusGuard();
registerServiceWorker();
// never leave a tab on an old bundle: /version.json decides
startUpdateWatch();
void initAccount();

const container = document.getElementById('root');
if (!container) throw new Error('Missing #root element');

function bootFailed(err: unknown): void {
  // If React never mounts, the page is a grey rectangle and the user has no
  // way out. Always leave a visible, working reload instead.
  console.error('JACos failed to start:', err);
  container!.innerHTML = `
    <div style="max-width:560px;margin:18vh auto;padding:0 24px;font-family:Inter,system-ui,sans-serif;color:#e8e8e8">
      <h1 style="font-size:22px;margin:0 0 10px">JACo&rsquo;s could not start</h1>
      <p style="color:#a9a9a9;line-height:1.6;font-size:14px">This is usually a stale cached copy after an update. One reload fixes it — your likes and playlists are stored separately and are safe.</p>
      <button onclick="location.reload()" style="margin-top:14px;padding:10px 18px;border:0;border-radius:999px;background:#f50;color:#fff;font-weight:700;font-size:14px;cursor:pointer">Reload</button>
      <p style="margin-top:10px;color:#6f6f6f;font-size:12px">Still stuck? Open Settings → Reset connection, or clear this site&rsquo;s data.</p>
    </div>`;
}

try {
  createRoot(container).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
  // two frames: one for React's commit, one for the browser to style it, so the
  // first thing painted is already the finished theme
  requestAnimationFrame(() => requestAnimationFrame(revealApp));
} catch (err) {
  bootFailed(err);
  revealApp();
}

// A throw during the first render escapes the try above (React schedules it).
window.addEventListener('error', (event) => {
  if (!container.childElementCount) bootFailed(event.error ?? event.message);
});
