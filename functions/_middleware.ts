/**
 * Cloudflare Pages Function — link previews for every JACo's URL.
 *
 * When a link is pasted into Discord, Slack, iMessage or a search engine, the
 * crawler asks for the page and reads `<meta>` tags. A single-page app answers
 * with the same generic shell for every route, so a song and a profile both
 * previewed as "JACo's Soundcloud" — which is why shared links looked dull.
 *
 * This Function runs *before* the static asset for any HTML request, asks
 * SoundCloud what the URL is, and injects real Open Graph tags into the shell:
 *
 *   /<user>/<song>              → song title, artist, artwork
 *   /soundcloud/<artist>/<track>→ same, resolved through SoundCloud
 *   /<user>                     → profile name, bio, picture
 *   /soundcloud/<artist>        → artist name, followers, picture
 *   anything else               → the site's own preview
 *
 * It always returns the app HTML — the tags are added, never replacing the page —
 * so a crawler that does not run JavaScript still gets a title it can show.
 *
 * About "play the song inside Discord": Discord's players (Spotify, YouTube)
 * work through a partner integration, not through a tag a website can set. What
 * a site *can* do is publish `og:audio`, which Discord does not render. So the
 * honest version of that request is: the embed shows the artwork, the title, the
 * artist and the length, and pressing it opens the song here. Nothing pretends
 * otherwise.
 */

interface Env {
  ASSETS: { fetch: (request: Request) => Promise<Response> };
  SOUNDCLOUD_CLIENT_ID?: string;
}

interface Ctx<E> {
  request: Request;
  env: E;
  next: () => Promise<Response>;
}

const SITE = "JACo's Soundcloud";
const API = 'https://api-v2.soundcloud.com';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

/** Path segments the app owns — a URL starting with one is not a profile. */
const RESERVED = new Set([
  'search', 'library', 'likes', 'playlists', 'playlist', 'recent', 'recently-played',
  'most-played', 'mostplayed', 'account', 'signin', 'public', 'api', 'assets', 'static',
  'settings', 'raw', 'songs', 'upload', 'notifications', 'mod', 'changelog', 'whats-new', 'request',
  'soundcloud', 'user', 'u', 'resolve', 'sw', 'workers', 'index', 'help', 'about',
]);

interface Meta {
  title: string;
  description: string;
  image?: string | null;
  url: string;
  type?: 'website' | 'music.song' | 'profile' | 'article';
  audio?: string | null;
  extra?: [string, string][];
}

let clientId: { id: string; expires: number } | null = null;

async function getClientId(env: Env): Promise<string | null> {
  if (env.SOUNDCLOUD_CLIENT_ID) return env.SOUNDCLOUD_CLIENT_ID;
  if (clientId && clientId.expires > Date.now()) return clientId.id;
  try {
    const html = await fetch('https://soundcloud.com/', {
      headers: { 'user-agent': UA, 'accept-language': 'en-US,en;q=0.9' },
    }).then((r) => r.text());
    const scripts = [...html.matchAll(/src="(https:\/\/a-v2\.sndcdn\.com\/assets\/[^"]+\.js)"/g)].map((m) => m[1]);
    for (const src of scripts.slice(-6)) {
      const js = await fetch(src, { headers: { 'user-agent': UA } }).then((r) => r.text());
      const found = /client_id\s*[:=]\s*"([A-Za-z0-9]{20,})"/.exec(js);
      if (found) {
        clientId = { id: found[1], expires: Date.now() + 30 * 60_000 };
        return found[1];
      }
    }
  } catch {
    /* fall through: the generic preview is still correct */
  }
  return null;
}

async function sc<T>(env: Env, path: string): Promise<T | null> {
  const id = await getClientId(env);
  if (!id) return null;
  try {
    const res = await fetch(`${API}${path}${path.includes('?') ? '&' : '?'}client_id=${id}`, {
      headers: { 'user-agent': UA, accept: 'application/json', referer: 'https://soundcloud.com/' },
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

/** SoundCloud serves several artwork sizes from one URL by editing the file name. */
function bigArtwork(url?: string | null): string | null {
  if (!url) return null;
  return url.replace(/-large\.|-t\d+x\d+\./, '-t500x500.');
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function fmtDuration(ms?: number | null): string {
  if (!ms || ms < 0) return '';
  const total = Math.round(ms / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** Build the preview for one URL, or null when the built-in one should stay. */
async function describe(env: Env, url: URL): Promise<Meta | null> {
  const segs = url.pathname.split('/').filter(Boolean).map((s) => decodeURIComponent(s));
  if (segs.length === 0) return null;

  const origin = url.origin;
  const [head, ...rest] = segs;
  const lower = head.toLowerCase();

  /* ---- /soundcloud/<artist>[/<track>] ---- */
  if (lower === 'soundcloud' && rest[0]) {
    const artist = rest[0];
    if (rest[1]) {
      const track = await sc<SoundCloudTrack>(
        env,
        `/resolve?url=${encodeURIComponent(`https://soundcloud.com/${artist}/${rest[1]}`)}`,
      );
      if (track && track.title) return trackMeta(track, url);
    }
    const user = await sc<SoundCloudUser>(env, `/resolve?url=${encodeURIComponent(`https://soundcloud.com/${artist}`)}`);
    if (user && user.username) return userMeta(user, url);
    return null;
  }

  /* ---- /<user>/<song> — one of our uploads ---- */
  if (segs.length === 2 && !RESERVED.has(lower) && rest[0] !== 'songs' && rest[0] !== 'mod') {
    const song = await jacosSong(head, rest[0]);
    if (song) {
      return {
        title: `${song.title} by ${song.username} — ${SITE}`,
        description: song.description?.trim() || `A song uploaded to JACo's by ${song.username}.`,
        image: bigArtwork(song.artwork_url) ?? fallbackImage(url),
        url: url.toString(),
        type: 'music.song',
        audio: null,
        extra: [
          ['music:duration', String(Math.round((song.duration_ms ?? 0) / 1000))],
          ['music:musician', song.username],
          ['og:site_name', SITE],
        ],
      };
    }
  }

  /* ---- /soundcloud/<artist> (already handled) and /<user> profiles ---- */
  if (segs.length === 1 && !RESERVED.has(lower)) {
    const profile = await jacosProfile(head);
    if (profile) {
      return {
        title: `${profile.display_name?.trim() || profile.username} (@${profile.username}) — ${SITE}`,
        description:
          profile.bio?.trim() ||
          `${profile.song_count ?? 0} song${profile.song_count === 1 ? '' : 's'} on JACo's · ${profile.fame ?? 0} fame · ${profile.plays ?? 0} plays.`,
        image: bigArtwork(profile.pfp_track?.artwork_url) ?? fallbackImage(url),
        url: url.toString(),
        type: 'profile',
        extra: [
          ['profile:username', profile.username],
          ['og:site_name', SITE],
        ],
      };
    }
    // a JACo's profile that does not exist yet may still be a SoundCloud artist
    const user = await sc<SoundCloudUser>(env, `/resolve?url=${encodeURIComponent(`https://soundcloud.com/${head}`)}`);
    if (user && user.username) return userMeta(user, url);
  }

  return null;
}

interface SoundCloudTrack {
  title?: string;
  description?: string;
  artwork_url?: string;
  duration?: number;
  user?: { username?: string };
  permalink_url?: string;
  playback_count?: number;
}

interface SoundCloudUser {
  username?: string;
  description?: string;
  avatar_url?: string;
  followers_count?: number;
  track_count?: number;
  permalink_url?: string;
}

function trackMeta(track: SoundCloudTrack, url: URL): Meta {
  const artist = track.user?.username ?? 'SoundCloud';
  const duration = fmtDuration(track.duration);
  return {
    title: `${track.title} by ${artist} — ${SITE}`,
    description:
      (track.description ?? '').trim().slice(0, 180) ||
      `Play ${track.title} by ${artist}${duration ? ` (${duration})` : ''} on JACo's — free and ad-free.`,
    image: bigArtwork(track.artwork_url) ?? fallbackImage(url),
    url: url.toString(),
    type: 'music.song',
    extra: [
      ['music:duration', String(Math.round((track.duration ?? 0) / 1000))],
      ['music:musician', artist],
      ['og:site_name', SITE],
    ],
  };
}

function userMeta(user: SoundCloudUser, url: URL): Meta {
  return {
    title: `${user.username} on ${SITE}`,
    description:
      (user.description ?? '').trim().slice(0, 180) ||
      `${user.track_count ?? 0} track${user.track_count === 1 ? '' : 's'} · ${user.followers_count ?? 0} follower${user.followers_count === 1 ? '' : 's'} — streamed here, ad-free.`,
    image: bigArtwork(user.avatar_url) ?? fallbackImage(url),
    url: url.toString(),
    type: 'profile',
    extra: [['og:site_name', SITE]],
  };
}

interface JacosSongRow {
  title: string;
  username: string;
  description?: string | null;
  artwork_url?: string | null;
  duration_ms?: number | null;
}

interface JacosProfileRow {
  username: string;
  display_name?: string | null;
  bio?: string | null;
  pfp_track?: { artwork_url?: string | null } | null;
  song_count?: number;
  fame?: number;
  plays?: number;
}

/**
 * Ask the app's own data for a JACo's song or profile.
 *
 * These are the same public RPCs the browser calls, with the same publishable
 * key that is already shipped in the client bundle — nothing secret is added to
 * the edge. A failure here is not an error: the generic preview stands.
 */
const SUPABASE_URL = 'https://kxnpxckpgmlzxrotisvo.supabase.co';
const SUPABASE_KEY = 'sb_publishable_DH5EuZnq-xLg99EmC5l8wg_SFeYWbj3';

async function rpc<T>(name: string, body: Record<string, unknown>): Promise<T | null> {
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_KEY,
        authorization: `Bearer ${SUPABASE_KEY}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

async function jacosSong(username: string, slug: string): Promise<JacosSongRow | null> {
  const row = await rpc<JacosSongRow>('jacos_song', { p_username: username.toLowerCase(), p_slug: slug.toLowerCase() });
  return row && row.title ? row : null;
}

async function jacosProfile(username: string): Promise<JacosProfileRow | null> {
  const row = await rpc<JacosProfileRow>('jacos_public_profile', { p_username: username.toLowerCase() });
  return row && row.username ? row : null;
}

/**
 * The site's own card — what / , /songs , /search and every route we do not
 * describe should look like in a chat app. Discord caches aggressively, so the
 * tags have to be right on the *first* fetch.
 */
function siteMeta(url: URL): Meta {
  return {
    title: "JACo's Soundcloud — free, ad-free SoundCloud",
    description:
      "The whole SoundCloud catalogue, free and ad-free, plus every song people uploaded to JACo's. Open source, no signup.",
    image: `${url.origin}/og.png`,
    url: url.toString(),
    type: 'website',
    extra: [
      ['og:site_name', SITE],
      ['twitter:card', 'summary_large_image'],
    ],
  };
}

/**
 * A song or a profile with no artwork still needs *an* image, and a plain link
 * card is exactly what looked bad. The chromatic logo is the fallback.
 */
function fallbackImage(url: URL): string {
  return `${url.origin}/og.png`;
}

function segs(pathname: string): string[] {
  try {
    return pathname.split('/').filter(Boolean).map((s) => decodeURIComponent(s));
  } catch {
    return pathname.split('/').filter(Boolean);
  }
}

/** A one-segment path that is not one of the app's own routes: a profile. */
function profileOnly(parts: string[]): boolean {
  return parts.length === 1 && !RESERVED.has(parts[0].toLowerCase());
}

function withoutPicture(meta: Meta): Meta {
  return { ...meta, image: null, extra: (meta.extra ?? []).filter(([k]) => !k.startsWith('twitter:image')) };
}

function inject(html: string, meta: Meta): string {
  const tags: [string, string][] = [
    ['og:title', meta.title],
    ['og:description', meta.description],
    ['og:type', meta.type ?? 'website'],
    ['og:url', meta.url],
    ['og:site_name', SITE],
    ['twitter:card', 'summary_large_image'],
    ['twitter:title', meta.title],
    ['twitter:description', meta.description],
    ...(meta.image
      ? ([
          ['og:image', meta.image],
          ['og:image:width', '1200'],
          ['og:image:height', '630'],
          ['og:image:alt', meta.title],
          ['twitter:image', meta.image],
        ] as [string, string][])
      : []),
    ...(meta.extra ?? []),
  ];

  // Replace the tags the shell already has, then the title, then append the rest.
  let out = html;
  // a card with no picture must not inherit the shell's banner
  if (!meta.image) {
    out = out
      .replace(/<meta\s+property="og:image"[^>]*>\s*/g, '')
      .replace(/<meta\s+name="twitter:image"[^>]*>\s*/g, '')
      .replace(/<meta\s+property="og:image:(width|height|alt)"[^>]*>\s*/g, '');
  }
  for (const [property, content] of tags) {
    const safe = escapeAttr(content);
    const attr = property.startsWith('twitter:') ? 'name' : 'property';
    const existing = new RegExp(`<meta\s+${attr}="${property}"\s+content="[^"]*"\s*/?>`);
    if (existing.test(out)) out = out.replace(existing, `<meta ${attr}="${property}" content="${safe}" />`);
    else out = out.replace('</head>', `<meta ${attr}="${property}" content="${safe}" />\n</head>`);
  }
  out = out.replace(/<title>[^<]*<\/title>/, `<title>${escapeAttr(meta.title)}</title>`);
  return out;
}

export const onRequest = async (ctx: Ctx<Env>): Promise<Response> => {
  const url = new URL(ctx.request.url);
  const method = ctx.request.method;
  const isCrawlerOrPage =
    (method === 'GET' || method === 'HEAD') &&
    (ctx.request.headers.get('accept') ?? '').includes('text/html');

  if (!isCrawlerOrPage) return ctx.next();

  const described = await describe(ctx.env, url).catch(() => null);
  const response = await ctx.next();
  /*
   * The home page and a profile preview WITHOUT a picture.
   *
   * Discord's own card supplies a site icon, so an extra 1200x630 banner above
   * the text reads as clutter, and the site card (a logo on it) is exactly what
   * the request asked to drop. A song keeps its artwork, because the artwork is
   * the point of a song. `og:image` is omitted entirely for these two rather
   * than pointed at a transparent pixel, so nothing is left half-set.
   */
  const meta = described ?? siteMeta(url);
  const withoutImage =
    !segs(url.pathname).length ? withoutPicture(meta) : profileOnly(segs(url.pathname)) ? withoutPicture(meta) : meta;

  const type = response.headers.get('content-type') ?? '';
  if (!type.includes('text/html')) return response;

  const html = await response.text();
  const body = inject(html, withoutImage);
  return new Response(body, {
    status: response.status,
    headers: {
      ...Object.fromEntries(response.headers),
      'content-type': 'text/html; charset=utf-8',
      // previews can change when a song is renamed; a short cache is enough
      'cache-control': 'public, max-age=300',
    },
  });
};
