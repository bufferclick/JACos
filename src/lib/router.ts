/**
 * Path-based router (v0.2.3).
 *
 * JACos used hash URLs (`/user/foo`). Two things made that untenable:
 *  - shareable links got mangled by chat apps and by the `/#` join, and a
 *    reload was sometimes the only thing that put the app back on the right
 *    route;
 *  - a profile at `/u/<username>` is a *link*, not a fragment.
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
  | { name: 'mostplayed'; username?: string }
  /** /playlist/<slug>/raw — the plain-text snapshot you can copy out */
  | { name: 'playlistraw'; slug: string; owner?: string }
  | { name: 'localplaylist'; id: string }
  /** an old /playlist/<x> link: try the local playlist, then the public one */
  | { name: 'anyplaylist'; id: string }
  /** a JACos account playlist: /playlist/@owner/<playlist-id> */
  | { name: 'profileplaylist'; username: string; id: string }
  | { name: 'publicplaylist'; slug: string }
  | { name: 'account'; username: string; preview?: boolean }
  /** a SoundCloud track page: /soundcloud/<artist>/<track> */
  | { name: 'track'; permalink: string; track: string }
  /** one JACo's song: /<username>/<song> (kept separate from /u profiles) */
  | { name: 'jacosSong'; username: string; slug: string }
  /** someone's uploads: /u/<username>/songs */
  | { name: 'jacosSongs'; username: string }
  /** every song uploaded to JACo's: /songs */
  | { name: 'allsongs' }
  /** what changed, release by release: /changelog */
  | { name: 'changelog' }
  /** everyone you have hyped: /hyped */
  | { name: 'hyped' }
  /** who leads in plays, fame and hypes: /leaderboard */
  | { name: 'leaderboard' }
  /** a local-only diagnostic page for testing mobile playback methods */
  | { name: 'playbacklab' }
  /** the upload form */
  | { name: 'upload' }
  /** one unblock request, as its own page with the whole story on it */
  | { name: 'unblockrequest'; id: string }
  /** the owner's review queue / anyone's inbox */
  | { name: 'notifications'; username?: string; tab?: 'inbox' | 'unblock'; requestId?: string }
  /** the moderation panel: /u/<username>/mod */
  | { name: 'mod'; username: string }
  | { name: 'signin' }
  | { name: 'notfound' };

/** First path segments the app owns; bare usernames remain legacy profile URLs. */
export const RESERVED_FIRST = new Set([
  'soundcloud', 'user', 'u', 'playlist', 'playlists', 'resolve', 'search', 'likes', 'library',
  'recent', 'recently-played', 'most-played', 'mostplayed', 'account', 'signin', 'public', 'api', 'assets', 'static', 'settings', 'raw',
  'download', 'offline', 'sitemap', 'robots', 'favicon', 'og', 'manifest',
  'index', 'help', 'about', '_redirects', 'sw', 'workers', 'upload', 'notifications', 'mod', 'songs',
  'changelog', 'whats-new', 'request', 'hyped', 'leaderboard', 'playback-lab', 'playbacklab',
]);

/** Username rules: no spaces, lowercase letters, digits and `_` only. */
export const USERNAME_PATH_RE = /^[A-Za-z0-9][A-Za-z0-9_]{1,23}$/;

/** Build a canonical JACos profile URL, encoding each child path segment. */
export function jacosProfilePath(username: string, ...segments: string[]): string {
  const owner = encodeURIComponent(username.trim().toLowerCase());
  return `/u/${owner}${segments.map((segment) => `/${encodeURIComponent(segment)}`).join('')}`;
}

/** Parse a profile URL or one of its profile-scoped pages. */
function parseProfilePath(username: string, rest: string[]): Route | null {
  if (!USERNAME_PATH_RE.test(username)) return null;
  const owner = username.toLowerCase();
  if (rest.length === 0) return { name: 'account', username: owner };

  const child = rest[0].toLowerCase();
  if (child === 'mod' && rest.length === 1) return { name: 'mod', username: owner };
  if (child === 'songs' && rest.length === 1) return { name: 'jacosSongs', username: owner };
  if (child === 'preview' && rest.length === 1) return { name: 'account', username: owner, preview: true };
  if ((child === 'most-played' || child === 'mostplayed') && rest.length === 1) {
    return { name: 'mostplayed', username: owner };
  }
  if (child === 'notifications') {
    const tab = rest[1]?.toLowerCase();
    return {
      name: 'notifications',
      username: owner,
      tab: tab === 'inbox' || tab === 'unblock' ? tab : undefined,
      requestId: rest[2] === undefined ? undefined : decodeSafe(rest[2]),
    };
  }
  if (rest.length === 2 && rest[1].toLowerCase() === 'raw') {
    return { name: 'playlistraw', slug: rest[0].toLowerCase(), owner };
  }
  return null;
}

export function parsePath(pathname: string): Route {
  // A trailing slash is a normal thing to type and used to fall through the
  // one-segment rules into `notfound` — which rendered nothing. Trim it (and
  // any decoded %20 etc.) before matching anything.
  const cleaned = decodeSafe(pathname).replace(/\/+$/, '') || '/';
  const segs = cleaned.split('/').filter(Boolean).map((s) => decodeSafe(s).trim()).filter(Boolean);
  if (segs.length === 0) return { name: 'home' };

  const [head, ...rest] = segs;
  const lower = head.toLowerCase();

  // Canonical JACos profiles live below /u; /user remains SoundCloud-compatible.
  if (lower === 'u') {
    const profile = rest[0] ? parseProfilePath(rest[0], rest.slice(1)) : null;
    return profile ?? { name: 'notfound' };
  }
  if (lower === 'user' && rest[0]) return { name: 'user', permalink: rest[0] };
  if (lower === 'playlist' && rest[0] && /^\d+$/.test(rest[0])) return { name: 'playlist', id: Number(rest[0]) };
  if (lower === 'resolve' && rest.length > 0) return { name: 'resolve', scPath: rest.join('/') };
  if (lower === 'search') return { name: 'search', q: rest.join('/') };
  if (lower === 'library') return { name: 'library' };
  // /songs — every song uploaded to JACo's. `songs` is in RESERVED_FIRST so the
  // path was reserved *and* unmatched, which is exactly a 404: the rail link and
  // the "your songs" link both landed on it.
  if (lower === 'songs' && !rest[0]) return { name: 'allsongs' };
  if (lower === 'likes') return { name: 'likes' };
  if (lower === 'recent' || lower === 'recently-played') return { name: 'recent' };
  // /most-played is shorthand; the canonical URL is /u/<username>/most-played,
  // so this route carries whoever is signed in.
  if ((lower === 'most-played' || lower === 'mostplayed') && !rest[0]) return { name: 'mostplayed' };
  if ((lower === 'most-played' || lower === 'mostplayed') && rest[0]) {
    return { name: 'mostplayed', username: rest[0].toLowerCase() };
  }
  if (lower === 'signin') return { name: 'signin' };
  if ((lower === 'changelog' || lower === 'whats-new') && !rest[0]) return { name: 'changelog' };
  if (lower === 'hyped' && !rest[0]) return { name: 'hyped' };
  if (lower === 'leaderboard' && !rest[0]) return { name: 'leaderboard' };
  if ((lower === 'playback-lab' || lower === 'playbacklab') && !rest[0]) return { name: 'playbacklab' };
  if (lower === 'upload') return { name: 'upload' };
  // /request/<id> — the page an "unblock request" notification opens
  if (lower === 'request' && rest[0]) return { name: 'unblockrequest', id: rest[0] };
  /*
   * `/notifications` — and the two lists it holds, as real addresses:
   * `/notifications/inbox` and `/notifications/unblock`. A tab that only
   * existed in component state could not be linked to, so "open the hunt" and
   * "this one notification is about a request" both need a path.
   */
  if (lower === 'notifications') {
    const tab = rest[0] === 'inbox' || rest[0] === 'unblock' ? (rest[0] as 'inbox' | 'unblock') : undefined;
    const requestId = rest[1] === undefined ? undefined : decodeSafe(rest[1]);
    return { name: 'notifications', tab, requestId };
  }
  // SoundCloud playlists: /playlist/<soundcloud id>
  // JACos playlists:     /playlist/<local id>   (ids that aren't numbers are local)
  if (lower === 'playlist' && rest[0]) {
    // Account playlists are scoped by owner so anyone can open them without
    // confusing them with a same-named local or published playlist.
    if (rest.length === 2 && rest[0].startsWith('@') && rest[0].length > 1) {
      return { name: 'profileplaylist', username: rest[0].slice(1).toLowerCase(), id: rest[1] };
    }
    const id = rest[0];
    // /playlist/<slug>/raw — the copyable snapshot of a JACos playlist
    if (rest[1] === 'raw') return { name: 'playlistraw', slug: id.toLowerCase() };
    // MusicBrainz-style 2^53 ids are numeric too; only <= 10 digits are soundcloud.
    if (/^\d+$/.test(id) && id.length >= 8 && id.length <= 10) return { name: 'playlist', id: Number(id) };
    // Anything else is a JACos slug. `anyplaylist` lets the page decide between
    // a local playlist and a published one, so an old link never 404s.
    return { name: 'anyplaylist', id: id.toLowerCase() };
  }
  if (lower === 'playlist') return { name: 'playlists' };
  // old links: /playlists/<local id>
  if (lower === 'playlists' && rest[0]) return { name: 'localplaylist', id: rest[0] };
  if (lower === 'playlists') return { name: 'playlists' };
  // /public/<slug> is only kept alive for old links; the canonical JACos
  // playlist URL is /playlist/<slug>, and `/public/x` is rewritten there.
  if (lower === 'public' && rest[0]) return { name: 'anyplaylist', id: rest[0].toLowerCase() };
  if (lower === 'account' && rest[0]) return { name: 'account', username: rest[0] };

  // /soundcloud/<artist>            → the artist's profile
  // /soundcloud/<artist>/<track>    → one track page, exactly like SoundCloud
  if (lower === 'soundcloud' && rest[0]) {
    const permalink = rest[0];
    if (rest[1] && rest.length === 2) return { name: 'track', permalink, track: rest[1] };
    return { name: 'user', permalink };
  }

  // Legacy profile URLs still resolve, then canonicalize to /u/<username>.
  // Only reserved profile suffixes are treated as pages here; /<user>/<song>
  // remains the permanent JACo's song URL.
  const legacyProfile = parseProfilePath(head, rest);
  if (legacyProfile) return legacyProfile;

  // /<username>/<song> — JACo's songs keep their original public URLs.
  if (segs.length === 2 && !RESERVED_FIRST.has(lower) && USERNAME_PATH_RE.test(head)) {
    return { name: 'jacosSong', username: lower, slug: rest[0] };
  }
  return { name: 'notfound' };
}

function decodeSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Canonical URL for a SoundCloud artist. */
export function soundcloudArtistPath(permalink: string): string {
  return `/soundcloud/${encodeURIComponent(permalink)}`;
}

/** Canonical URL for one SoundCloud track. */
export function soundcloudTrackPath(permalink: string | undefined | null, trackSlug: string): string {
  const artist = (permalink ?? '').replace(/^\/+|\/+$/g, '');
  return artist ? `/soundcloud/${artist}/${encodeURIComponent(trackSlug)}` : `/soundcloud/${encodeURIComponent(trackSlug)}`;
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

/**
 * parsePath can never throw: a malformed URL, a broken decode or an unexpected
 * shape falls back to `home`. A router that throws takes the whole app with it,
 * which is exactly how a stray character in the address bar became a grey page.
 */
function safeParse(pathname: string): Route {
  try {
    return parsePath(pathname || '/');
  } catch {
    return { name: 'home' };
  }
}

/**
 * The URL a route should *show*, when the one in the bar is a shorthand or an
 * old form. Rewriting with replaceState keeps refresh/back honest: the address
 * you see is the one that resolves, and nothing is tempored with.
 */
function canonicalPath(route: Route, pathname: string): string | null {
  const cleaned = pathname.replace(/\/+$/, '') || '/';
  if (/^\/(public)\/.+/.test(cleaned)) {
    return cleaned.replace(/^\/public\//, '/playlist/');
  }
  if (route.name === 'account') {
    return jacosProfilePath(route.username, ...(route.preview ? ['preview'] : []));
  }
  if (route.name === 'mostplayed' && route.username) {
    return jacosProfilePath(route.username, 'most-played');
  }
  if (route.name === 'mod' || route.name === 'jacosSongs') {
    return jacosProfilePath(route.username, route.name === 'mod' ? 'mod' : 'songs');
  }
  if (route.name === 'notifications' && route.username) {
    const segments = ['notifications'];
    if (route.tab) segments.push(route.tab);
    if (route.tab && route.requestId) segments.push(route.requestId);
    return jacosProfilePath(route.username, ...segments);
  }
  if (route.name === 'playlistraw' && route.owner) {
    return jacosProfilePath(route.owner, route.slug, 'raw');
  }
  // `/most-played` → `/u/<you>/most-played` is handled by the page, which
  // knows who is signed in (the router must not import the account store).
  return null;
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => safeParse(window.location.pathname));
  useEffect(() => {
    const sync = () => setRoute(safeParse(window.location.pathname));
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);
  useEffect(() => {
    const next = canonicalPath(route, window.location.pathname);
    if (next && next !== window.location.pathname) {
      window.history.replaceState(null, '', next + window.location.search + window.location.hash);
      setRoute(safeParse(next));
    }
  }, [route]);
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
 * Call once at boot.
 *
 * Keyboard hygiene: pressing Space (or Enter) after a mouse click re-activates
 * whatever was clicked — after dragging the timeline, Space "pressed" the seek
 * slider again instead of playing. Blurring the element on a *pointer* press
 * fixes that without touching real keyboard focus, and `:focus-visible` keeps
 * rings for actual keyboard users.
 */
export function installPointerFocusGuard(): void {
  document.addEventListener(
    'pointerdown',
    (e) => {
      const el = (e.target as HTMLElement | null)?.closest<HTMLElement>(
        'button, [role="tab"], input, a, summary',
      );
      if (!el) return;
      el.setAttribute('data-pointer-focus', '');
    },
    { capture: true, passive: true },
  );
  document.addEventListener(
    'pointerup',
    (e) => {
      if (e.pointerType === 'mouse') return; // mouse: let :focus-visible decide
      const el = (e.target as HTMLElement | null)?.closest<HTMLElement>('button, [role="tab"], input');
      el?.blur?.();
    },
    { capture: true, passive: true },
  );
}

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

/** Ask the shell to open the *profile* settings sheet (not app settings). */
export function openProfileSettings(): void {
  window.dispatchEvent(new CustomEvent('jacos:open-profile'));
}

/** Ask the shell to open the sign-in sheet. */
export function openSignIn(): void {
  window.dispatchEvent(new CustomEvent('jacos:open-signin'));
}
