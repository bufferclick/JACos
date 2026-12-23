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
 *   /u/<user>                   → profile name, bio, picture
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

import { coloursFromJpeg, dominantColour } from './_palette';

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
  'settings', 'raw', 'songs', 'upload', 'notifications', 'mod', 'changelog', 'whats-new', 'request', 'hyped', 'leaderboard',
  'soundcloud', 'user', 'u', 'resolve', 'sw', 'workers', 'index', 'help', 'about',
]);

interface Meta {
  title: string;
  description: string;
  image?: string | null;
  url: string;
  type?: 'website' | 'music.song' | 'profile' | 'article';
  audio?: string | null;
  /**
   * The bar down the left edge of the card — Discord reads `theme-color`.
   * Every page used to inherit the shell's SoundCloud orange, so a song with a
   * blue cover still previewed with an orange stripe: that mismatch is what
   * made these cards look like somebody else's site.
   */
  color?: string | null;
  extra?: [string, string][];
}

/** The site's own accent, for pages that have no picture to take a colour from. */
const SITE_COLOR = '#ff5500';

async function paletteFromImage(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, { headers: { 'user-agent': UA } });
    if (!res.ok) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    return dominantColour(coloursFromJpeg(bytes));
  } catch {
    return null;
  }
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
      const image = bigArtwork(song.artwork_url);
      /*
       * A song without a picture of its own still stands in for one thing: a
       * SoundCloud track somebody uploaded here to unblock. Its cover is that
       * track's cover — the reference track is stored on the profile — so the
       * card shows the song people were looking for, not a logo.
       */
      const borrowed = image ? null : await borrowedArtwork(env, song);
      void borrowed;
      /*
       * The card is the song: its picture, its length, the artist, and a bar
       * coloured from that picture. It used to be an orange JACo's banner with
       * a collage under it, on a cover that had nothing to do with orange.
       */
      const facts = [
        fmtDuration(song.duration_ms),
        `${song.plays ?? 0} play${song.plays === 1 ? '' : 's'}`,
        `${song.likes ?? 0} like${song.likes === 1 ? '' : 's'}`,
      ].filter(Boolean);
      return {
        title: `${song.title} by ${song.username}`,
        description: [song.description?.trim(), facts.join(' · '), "Play it on JACo's, free and ad-free."]
          .filter(Boolean)
          .join('\n')
          .slice(0, 320),
        image: image ?? borrowed?.image ?? null,
        color: (await colourOf(image ?? borrowed?.image)) ?? SITE_COLOR,
        url: url.toString(),
        type: 'music.song',
        audio: null,
        extra: [
          ['music:duration', String(Math.round((song.duration_ms ?? 0) / 1000))],
          ['music:musician', song.username],
        ],
      };
    }
  }

  /* ---- /u/<user> profiles, plus old bare /<user> profile links ---- */
  const canonicalProfile = lower === 'u' && segs.length === 2 && !!rest[0];
  const legacyProfile = segs.length === 1 && !RESERVED.has(lower);
  if (canonicalProfile || legacyProfile) {
    const username = canonicalProfile ? rest[0]! : head;
    const profile = await jacosProfile(username);
    if (profile) {
      /*
       * A profile card shows the person and what they have done — the picture
       * they chose, then the numbers. Its colour is their theme, so a profile
       * previewed in a chat is recognisably theirs before anyone opens it.
       */
      const stats = [
        `${profile.song_count ?? 0} song${profile.song_count === 1 ? '' : 's'}`,
        `${profile.fame ?? 0} fame`,
        `${profile.plays ?? 0} play${profile.plays === 1 ? '' : 's'}`,
        `${profile.hypes ?? 0} hype${profile.hypes === 1 ? '' : 's'}`,
      ];
      return {
        title: `${profile.display_name?.trim() || profile.username} (@${profile.username})`,
        description: [profile.bio?.trim(), stats.join(' · ')].filter(Boolean).join('\n').slice(0, 320),
        image: bigArtwork(profile.pfp_track?.artwork_url),
        color: themeColour(profile) ?? SITE_COLOR,
        url: new URL(`/u/${encodeURIComponent(profile.username.toLowerCase())}`, origin).toString(),
        type: 'profile',
        extra: [['profile:username', profile.username]],
      };
    }
    // Old bare-name links may still point to SoundCloud artists; /u is JACos-only.
    if (legacyProfile) {
      const user = await sc<SoundCloudUser>(env, `/resolve?url=${encodeURIComponent(`https://soundcloud.com/${head}`)}`);
      if (user && user.username) return userMeta(user, url);
    }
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

async function trackMeta(track: SoundCloudTrack, url: URL): Promise<Meta> {
  const artist = track.user?.username ?? 'SoundCloud';
  const duration = fmtDuration(track.duration);
  const image = bigArtwork(track.artwork_url);
  return {
    title: `${track.title} by ${artist}`,
    description:
      (track.description ?? '').trim().slice(0, 180) ||
      `Play ${track.title} by ${artist}${duration ? ` (${duration})` : ''} on JACo's — free and ad-free.`,
    image,
    color: (await colourOf(image)) ?? SITE_COLOR,
    url: url.toString(),
    type: 'music.song',
    extra: [
      ['music:duration', String(Math.round((track.duration ?? 0) / 1000))],
      ['music:musician', artist],
    ],
  };
}

async function userMeta(user: SoundCloudUser, url: URL): Promise<Meta> {
  const image = bigArtwork(user.avatar_url);
  return {
    title: `${user.username} on ${SITE}`,
    description:
      (user.description ?? '').trim().slice(0, 180) ||
      `${user.track_count ?? 0} track${user.track_count === 1 ? '' : 's'} · ${user.followers_count ?? 0} follower${user.followers_count === 1 ? '' : 's'} — streamed here, ad-free.`,
    image,
    color: (await colourOf(image)) ?? SITE_COLOR,
    url: url.toString(),
    type: 'profile',
    extra: [],
  };
}

interface JacosSongRow {
  title: string;
  username: string;
  description?: string | null;
  artwork_url?: string | null;
  duration_ms?: number | null;
  plays?: number | null;
  likes?: number | null;
  is_unblock?: boolean | null;
  /** the SoundCloud track this upload unblocks, when it is one */
  unblock_track_id?: number | null;
}

interface JacosProfileRow {
  username: string;
  display_name?: string | null;
  bio?: string | null;
  pfp_track?: { artwork_url?: string | null } | null;
  song_count?: number;
  fame?: number;
  plays?: number;
  hypes?: number;
  theme?: string | null;
  theme_custom?: string | null;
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

/**
 * The cover of the SoundCloud track a JACo's upload stands in for.
 *
 * An unblock is uploaded with whatever picture its uploader had liked — often
 * none — but the song it replaces has a real cover, and that is what a shared
 * link should show. `jacos_song` answers with the blocked track's id; SoundCloud
 * answers with its artwork.
 */
async function borrowedArtwork(env: Env, song: JacosSongRow): Promise<{ image: string | null } | null> {
  if (!song.unblock_track_id) return null;
  const track = await sc<SoundCloudTrack>(env, `/tracks/${song.unblock_track_id}`);
  const image = bigArtwork(track?.artwork_url);
  return image ? { image } : null;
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
  /*
   * The site's own card carries no image at all.
   *
   * It used to be a 1200x630 banner with the wordmark on a collage of the
   * user's artwork — the "orange card" that turned up under every link that
   * was not a song. A text card with the site's colour is the whole card; there
   * is nothing to make ugly.
   */
  return {
    title: "JACo's Soundcloud — free, ad-free SoundCloud",
    description:
      "The whole SoundCloud catalogue, free and ad-free, plus every song people uploaded to JACo's. Open source, no signup.",
    image: null,
    color: SITE_COLOR,
    url: url.toString(),
    type: 'website',
    extra: [],
  };
}

/** Colours are computed once per image URL; a cover can appear on many links. */
const colourCache = new Map<string, string | null>();

/** The dominant colour of a picture, or null when it cannot be read. */
async function colourOf(image: string | null | undefined): Promise<string | null> {
  if (!image) return null;
  if (colourCache.has(image)) return colourCache.get(image) ?? null;
  // a picture we do not host is not worth a cross-origin fetch on every share
  // only SoundCloud's own CDN is worth a fetch: it always answers, and it is
  // where every cover in this app comes from
  const picked = image.startsWith('https://i1.sndcdn.com/') || image.startsWith('https://i2.sndcdn.com/')
    ? await paletteFromImage(image)
    : null;
  colourCache.set(image, picked);
  return picked;
}

/** A profile's theme, as the one colour its card is drawn in. */
const THEME_SWATCH: Record<string, string> = {
  default: '#ff5500',
  orange: '#ff7a00',
  sunset: '#ff5a7a',
  violet: '#9b6bff',
  ocean: '#2fa8ff',
  forest: '#3ec98a',
  rose: '#e2559c',
  mono: '#8b8b8b',
};

function themeColour(profile: JacosProfileRow): string | null {
  if (profile.theme === 'custom' && /^#[0-9a-f]{6}$/i.test(profile.theme_custom ?? '')) {
    return (profile.theme_custom as string).toLowerCase();
  }
  return profile.theme ? THEME_SWATCH[profile.theme] ?? null : null;
}

function segs(pathname: string): string[] {
  try {
    return pathname.split('/').filter(Boolean).map((s) => decodeURIComponent(s));
  } catch {
    return pathname.split('/').filter(Boolean);
  }
}

/** A canonical /u/<name> or legacy bare profile path. */
function profileOnly(parts: string[]): boolean {
  return (parts.length === 1 && !RESERVED.has(parts[0].toLowerCase())) ||
    (parts.length === 2 && parts[0].toLowerCase() === 'u');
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
    // Discord's coloured bar down the left edge of the card
    ['theme-color', meta.color ?? SITE_COLOR],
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
  /*
   * A card with no picture must not inherit the shell's banner.
   *
   * The shell in index.html carries og:image /og.png, and injecting a card
   * without a picture used to leave that tag in place — so "a song with no
   * artwork" still previewed as the orange banner with the collage on it. Every
   * picture tag is stripped when the card has none, and the shell's own tags are
   * removed as well so nothing is left half-set.
   */
  out = out
    .replace(/<meta\s+property="og:image"[^>]*>\s*/g, '')
    .replace(/<meta\s+name="twitter:image"[^>]*>\s*/g, '')
    .replace(/<meta\s+property="og:image:(width|height|alt)"[^>]*>\s*/g, '');
  if (meta.image) {
    out = out.replace(
      '</head>',
      `<meta property="og:image" content="${escapeAttr(meta.image)}" />\n` +
        `<meta name="twitter:image" content="${escapeAttr(meta.image)}" />\n</head>`,
    );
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
