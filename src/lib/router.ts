/**
 * Path-based router (v0.2.3).
 *
 * JACos used hash URLs (`/user/foo`). Two things made that untenable:
 *  - shareable links got mangled by chat apps and by the `/#` join, and a
 *    reload was sometimes the only thing that put the app back on the right
 *    route;
 *  - a profile at `jacos/<username>` is a *link*, not a fragment.
 *
 * So: real paths only. `history.pushState` for in-app navigation, `popstate`
 * for back/forward, and a tiny interceptor so plain `<a href="/likes">` links
 * navigate without a full page load. GitHub Pages / any static host gets the
 * SPA fallback from `public/_redirects`-style config.
 */

import { useEffect, useState } from 'react';

export type Route =
  | { name: 'home' }
  | { name: 'user'; permalink: string }
  | { name: 'playlist'; id: number }
  | { name: 'resolve'; scPath: string }
  | { name: 'search'; q: string }
  | { name: 'library' }
  | { name: 'likes' }
  | { name: 'playlists' }
  | { name: 'recent' }
  | { name: 'localplaylist'; id: string }
  | { name: 'publicplaylist'; slug: string }
  | { name: 'account'; username: string }
  | { name: 'signin' }
  | { name: 'notfound' };

/** First path segments the app owns; anything else is a `/<username>` profile. */
export const RESERVED_FIRST = new Set([
  'user', 'u', 'playlist', 'playlists', 'resolve', 'search', 'likes', 'library',
  'recent', 'account', 'signin', 'public', 'api', 'assets', 'static', 'settings',
  'download', 'offline', 'sitemap', 'robots', 'favicon', 'og', 'manifest',
  'index', 'help', 'about', '_redirects', 'sw', 'workers',
]);

/** Username rules: no spaces, letters/digits plus . _ - ? ! */
export const USERNAME_PATH_RE = /^[A-Za-z0-9][A-Za-z0-9._!?-]{1,23}$/;

export function parsePath(pathname: string): Route {
  const path = pathname.replace(/\/+$/, '') || '/';
  const segs = path.split('/').filter(Boolean).map((s) => decodeURIComponent(s));
  if (segs.length === 0) return { name: 'home' };

  const [head, ...rest] = segs;
  const lower = head.toLowerCase();

  if (lower === 'user' && rest[0]) return { name: 'user', permalink: rest[0] };
  if (lower === 'playlist' && rest[0] && /^\d+$/.test(rest[0])) return { name: 'playlist', id: Number(rest[0]) };
  if (lower === 'resolve' && rest.length > 0) return { name: 'resolve', scPath: rest.join('/') };
  if (lower === 'search') return { name: 'search', q: rest.join('/') };
  if (lower === 'library') return { name: 'library' };
  if (lower === 'likes') return { name: 'likes' };
  if (lower === 'recent' || lower === 'recently-played') return { name: 'recent' };
  if (lower === 'signin') return { name: 'signin' };
  if (lower === 'playlists' && rest[0]) return { name: 'localplaylist', id: rest[0] };
  if (lower === 'playlists') return { name: 'playlists' };
  if (lower === 'public' && rest[0]) return { name: 'publicplaylist', slug: rest[0].toLowerCase() };
  if (lower === 'account' && rest[0]) return { name: 'account', username: rest[0] };

  // /<username> — a JACos account (public playlist slugs share this space and
  // the page falls back from account → public playlist → SoundCloud profile).
  if (segs.length === 1 && !RESERVED_FIRST.has(lower) && USERNAME_PATH_RE.test(head)) {
    return { name: 'account', username: lower };
  }
  return { name: 'notfound' };
}

export function currentPath(): string {
  return window.location.pathname + window.location.search;
}

/** In-app navigation. Never produces a `#`. */
export function navigate(path: string, opts: { replace?: boolean } = {}): void {
  const target = path.startsWith('/') ? path : `/${path}`;
  if (target === currentPath()) return;
  if (opts.replace) window.history.replaceState(null, '', target);
  else window.history.pushState(null, '', target);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parsePath(window.location.pathname));
  useEffect(() => {
    const sync = () => setRoute(parsePath(window.location.pathname));
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [route]);
  return route;
}

/** Keep the document title in step with the route (nice for tabs/history). */
export function useDocumentTitle(title: string | null): void {
  useEffect(() => {
    const base = "JACo's Soundcloud";
    document.title = title ? `${title} · ${base}` : base;
  }, [title]);
}

/* -------------------------------------------------------------------------- */
/* Link interception                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Call once at boot: turns same-origin `<a href="/x">` clicks into pushState
 * navigation. Modified clicks (new tab, middle click) are left to the browser,
 * and hash links keep their native behaviour.
 */
export function installLinkInterceptor(): void {
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0) return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const anchor = (e.target as HTMLElement | null)?.closest('a');
    if (!anchor) return;
    const href = anchor.getAttribute('href');
    if (!href || anchor.target === '_blank' || anchor.hasAttribute('download')) return;
    if (href.startsWith('http') || href.startsWith('mailto:') || href.startsWith('#')) return;
    if (!href.startsWith('/')) return;
    e.preventDefault();
    navigate(href);
  });
}

/**
 * Ask the TopNav to open the settings modal (used by banners on pages and by
 * the account menu). Pass `'account'` to land on the account section.
 */
export function openSettings(section?: 'account'): void {
  window.dispatchEvent(new CustomEvent('jacos:open-settings', { detail: { section } }));
}

/** Ask the shell to open the sign-in sheet. */
export function openSignIn(): void {
  window.dispatchEvent(new CustomEvent('jacos:open-signin'));
}
