/**
 * Raw playlist text — the "dev mode" interchange format.
 *
 * A JACoS playlist can be written out as plain text and pasted back in. The
 * text carries what a playlist actually *is*: the ordered list of track ids,
 * plus enough metadata to render the list before SoundCloud answers. Nothing in
 * here expires — no media URLs, no auth tokens, no device ids — so a raw block
 * pasted into a file, a chat, or another JACoS install still rebuilds the same
 * playlist, in the same order, after any number of updates or a full data wipe.
 *
 * Two shapes are accepted on the way in:
 *
 *   1. The human block (what `/playlist/<slug>/raw` shows):
 *
 *        # JACoS playlist
 *        name: Summer mix
 *        slug: my-playlist
 *        id: lp-mxkoxcqk-8r4tk
 *
 *        1. el sonata (an interlude for the parasitic) — wifiskeleton — 1:02 — 1876005432
 *
 *   2. That same text with a JSON body instead (a hand-written or exported
 *      snapshot), which is what `toJSON` produces.
 *
 * Parsing is deliberately forgiving: a bare list of ids or SoundCloud track
 * links works too, because that is what someone would actually paste.
 */
import type { SCTrack } from './soundcloud';

export interface RawTrack {
  id: number;
  title: string;
  /** Duration in milliseconds, matching the SoundCloud track shape. */
  duration: number;
  artist: string;
  artwork_url: string | null;
  permalink_url: string | null;
}

export interface RawPlaylist {
  name: string;
  slug?: string;
  id?: string;
  tracks: RawTrack[];
}

/** `1:02`, `1:02:03` or plain seconds → milliseconds. */
export function parseDuration(text: string): number {
  const t = text.trim();
  if (!t) return 0;
  if (/^\d+$/.test(t)) return Number(t) * 1000;
  const parts = t.split(':').map((p) => Number(p.trim()));
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  return parts.reduce((acc, n) => acc * 60 + n, 0) * 1000;
}

export function formatDuration(milliseconds: number): string {
  const s = Math.max(0, Math.round((milliseconds || 0) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

/** The copyable text for a playlist: header + one numbered line per track. */
export function toRaw(name: string, tracks: RawTrack[], meta: { slug?: string; id?: string } = {}): string {
  const lines: string[] = ['# JACoS playlist', `name: ${name}`];
  if (meta.slug) lines.push(`slug: ${meta.slug}`);
  if (meta.id) lines.push(`id: ${meta.id}`);
  lines.push(`tracks: ${tracks.length}`, '');
  tracks.forEach((t, i) => {
    const parts = [t.title || 'Untitled', t.artist || 'Unknown artist', formatDuration(t.duration), String(t.id)];
    lines.push(`${i + 1}. ${parts.join(' — ')}`);
  });
  return `${lines.join('\n')}\n`;
}

/** JSON body for tools; same fields, same order, so either can be pasted back. */
export function toJSON(name: string, tracks: RawTrack[], meta: { slug?: string; id?: string } = {}): string {
  return `${JSON.stringify({ name, ...meta, tracks }, null, 2)}\n`;
}

function trackFromAny(
  t: Partial<RawTrack> & {
    id?: unknown;
    duration_ms?: unknown;
    username?: unknown;
    user?: { username?: unknown };
  },
): RawTrack | null {
  const id = Number(t.id);
  if (!Number.isFinite(id)) return null;
  const permalinkUrl = typeof t.permalink_url === 'string' ? t.permalink_url : null;
  if (id === 0 && !permalinkUrl) return null;
  const durationValue = t.duration_ms == null ? Number(t.duration) : Number(t.duration_ms);
  const artist =
    (typeof t.artist === 'string' && t.artist.trim() ? t.artist.trim() : null) ??
    (typeof t.username === 'string' && t.username.trim() ? t.username.trim() : null) ??
    (typeof t.user?.username === 'string' && t.user.username.trim() ? t.user.username.trim() : 'Unknown artist');
  return {
    id,
    title: typeof t.title === 'string' && t.title.trim() ? t.title.trim() : `Track ${id}`,
    duration: Number.isFinite(durationValue) ? durationValue : 0,
    artist,
    artwork_url: typeof t.artwork_url === 'string' ? t.artwork_url : null,
    permalink_url: permalinkUrl,
  };
}

/** Read a SoundCloud/soundcloud-ish URL into an id + guessed permalink. */
function idFromUrl(url: string): number | null {
  // `/tracks/<id>` is the only numeric form; anything else is a permalink, and
  // a permalink needs the API to become a track (see `resolveRawPermalinks`)
  const numeric = /\/tracks\/(\d+)/i.exec(url);
  if (numeric) return Number(numeric[1]);
  return null;
}

/** The artist part of a soundcloud URL: soundcloud.com/<artist>/<track>. */
function artistFromUrl(url: string): string {
  const m = /soundcloud\.com\/([^/?#]+)/i.exec(url);
  return m ? decodeURIComponent(m[1]) : 'Unknown artist';
}

/**
 * Parse whatever was pasted. Returns null only when nothing at all could be
 * read — an empty playlist is a valid result.
 */
export function parseRaw(input: string): RawPlaylist | null {
  const text = (input ?? '').trim();
  if (!text) return null;

  // 1. JSON (an object with tracks, or a bare array of tracks)
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      const data = JSON.parse(text) as unknown;
      const obj = Array.isArray(data) ? { name: '', tracks: data } : (data as Record<string, unknown>);
      const list = Array.isArray(obj.tracks) ? obj.tracks : [];
      const tracks = list
        .map((t) => trackFromAny(t as Partial<RawTrack>))
        .filter((t): t is RawTrack => !!t);
      if (tracks.length === 0 && list.length > 0) return null;
      return {
        name: typeof obj.name === 'string' ? obj.name : '',
        slug: typeof obj.slug === 'string' ? obj.slug : undefined,
        id: typeof obj.id === 'string' ? obj.id : undefined,
        tracks,
      };
    } catch {
      /* not JSON after all — fall through to the line format */
    }
  }

  let name = '';
  let slug: string | undefined;
  let id: string | undefined;
  const tracks: RawTrack[] = [];

  for (const line of text.split(/\r?\n/)) {
    const row = line.trim();
    if (!row || row.startsWith('#') || row.startsWith('//')) continue;

    const kv = /^(name|slug|id|tracks|title)\s*:\s*(.+)$/i.exec(row);
    if (kv) {
      const key = kv[1].toLowerCase();
      const value = kv[2].trim();
      if (key === 'name' || key === 'title') name = value;
      else if (key === 'slug') slug = value.toLowerCase();
      else if (key === 'id' && value.startsWith('lp-')) id = value;
      continue;
    }

    // "1. title — artist — 1:02 — 1876005432"
    const numbered = /^(?:\d+\s*[.)]\s*)?(.+)$/.exec(row);
    if (!numbered) continue;
    const body = numbered[1].trim();

    // a bare id or a bare track URL on its own line
    if (/^\d{4,}$/.test(body)) {
      tracks.push({ id: Number(body), title: `Track ${body}`, duration: 0, artist: 'Unknown artist', artwork_url: null, permalink_url: null });
      continue;
    }
    const isUrl = /^https?:\/\//i.test(body);
    if (isUrl) {
      const urlId = idFromUrl(body);
      // A permalink URL carries no id we can read offline. Keep it with id 0 so
      // the caller can resolve it against SoundCloud and keep the pasted order.
      const guess = /\/([a-z0-9-]+)\/?$/i.exec(body)?.[1] ?? 'track';
      tracks.push({
        id: urlId ?? 0,
        title: guess.replace(/-/g, ' '),
        duration: 0,
        artist: artistFromUrl(body),
        artwork_url: null,
        permalink_url: body,
      });
      continue;
    }

    const cols = body.split(/\s+[—–|-]\s+/).map((c) => c.trim());
    // the id is the last column when it is a number
    const last = cols[cols.length - 1];
    if (!/^\d{4,}$/.test(last)) {
      // no id at all: a title line we cannot resolve. Ignore rather than fail
      // the whole paste — the header may still be readable.
      continue;
    }
    const trackId = Number(last);
    const rest = cols.slice(0, -1);
    const durIdx = rest.findIndex((c) => /^\d{1,2}(:\d{2}){1,2}$/.test(c));
    const duration = durIdx >= 0 ? parseDuration(rest[durIdx]) : 0;
    const withoutDur = rest.filter((_, i) => i !== durIdx);
    const title = withoutDur[0] || `Track ${trackId}`;
    const artist = withoutDur.slice(1).join(' — ') || 'Unknown artist';
    tracks.push({ id: trackId, title, duration, artist, artwork_url: null, permalink_url: null });
  }

  if (!name && tracks.length === 0) return null;
  return { name: name || 'Pasted playlist', slug, id, tracks };
}

/**
 * Turn pasted permalinks into real tracks.
 *
 * A pasted `soundcloud.com/<artist>/<track>` line has no id until SoundCloud
 * resolves it, so those rows used to be dropped (or kept as id-0 ghosts with
 * no artwork and a dead artist link). Resolving them up front makes a pasted
 * list indistinguishable from one built by clicking.
 */
export async function resolveRawTracks(
  rows: RawTrack[],
  resolve: (url: string) => Promise<SCTrack | null>,
): Promise<SCTrack[]> {
  const out: SCTrack[] = [];
  for (const row of rows) {
    if (row.id > 0) {
      out.push(rawToSCTrack(row));
      continue;
    }
    if (!row.permalink_url) continue;
    const hit = await resolve(row.permalink_url).catch(() => null);
    if (hit) {
      // a real track: real title, real artwork, real artist page
      out.push(hit);
      continue;
    }
    out.push(rawToSCTrack(row));
  }
  return out;
}

/** Raw snapshot → the SCTrack shape the rest of the app speaks. */
export function rawToSCTrack(t: RawTrack): SCTrack {
  return {
    id: t.id,
    title: t.title,
    duration: t.duration,
    artwork_url: t.artwork_url,
    permalink_url: t.permalink_url ?? undefined,
    user: { id: 0, username: t.artist, permalink: '', avatar_url: null } as SCTrack['user'],
  };
}

/** A live track → a raw snapshot row. */
export function scTrackToRaw(t: SCTrack): RawTrack {
  return {
    id: t.id,
    title: t.title,
    duration: typeof t.duration === 'number' ? t.duration : 0,
    artist: t.user?.username ?? 'Unknown artist',
    artwork_url: t.artwork_url ?? null,
    permalink_url: t.permalink_url ?? null,
  };
}
