/**
 * Mirror tier — audio for tracks SoundCloud itself won't hand over.
 *
 * A track can be listed and searchable but have **no stream of its own**: the
 * uploader disabled off-platform streaming, it's region-locked, or the upload
 * was DMCA'd / removed and only the metadata survives. No client_id, proxy or
 * patience fixes that — SoundCloud has nothing to give.
 *
 * The only honest fix is a *second source*. JACos ships one you can deploy for
 * free (`infra/mirror-worker/`): it resolves the same public SoundCloud page a
 * visitor could, downloads the bytes server-side, and caches them for everybody
 * — so a blocked song is fetched once by anyone, then plays for everyone.
 *
 * Point JACos at it in Settings → Mirror audio. Two request shapes are
 * supported so existing resolver endpoints work too:
 *
 *   JSON:  GET <mirror>?url=<track url>  →  { url } | { downloadUrl } | { audio }
 *          …or answers the file itself when `?file=1` is appended
 *   file:  GET <mirror>?url=<track url>&file=1  →  audio bytes (Range-friendly)
 *
 * Everything is best-effort and additive: with no mirror configured, the player
 * behaves exactly as before and only *says* that a mirror could play the track.
 */

import { getDownloadApi } from './mediaSources';
import { readString, writeString, removeKey } from './storage';
import { hydrateTrack, hasStreamFormats, type SCTrack } from './soundcloud';

const MIRROR_KEY = 'mirror_url';
const PROBE_TTL = 10 * 60_000;
const probes = new Map<string, { at: number; ok: boolean }>();

/* -------------------------------------------------------------------------- */
/* Settings                                                                   */
/* -------------------------------------------------------------------------- */

export function getMirrorUrl(): string {
  return (readString(MIRROR_KEY) ?? '').trim();
}

export function setMirrorUrl(value: string): void {
  const v = value.trim();
  if (v) writeString(MIRROR_KEY, v);
  else removeKey(MIRROR_KEY);
  probes.clear();
}

/** Path to the deployable mirror worker (for Settings copy + docs). */
export const MIRROR_WORKER_PATH = 'infra/mirror-worker';

/* -------------------------------------------------------------------------- */
/* URL helpers                                                                */
/* -------------------------------------------------------------------------- */

/** Canonical soundcloud.com URL for a track (what mirrors expect). */
/**
 * The JACoS page for a track — `/<artist>/<track>`.
 *
 * This is what "Copy link" hands out: a link into JACoS, which is the thing
 * being shared. (SoundCloud URLs are still used for *resolving* audio via
 * `scPageUrl`; they are just not what the copy button produces.)
 */
export function jacosTrackUrl(track: SCTrack): string {
  const artist = track.user?.permalink || (track.user?.username ? track.user.username.toLowerCase().replace(/[^a-z0-9]+/g, '-') : '');
  const slug = track.permalink || track.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (artist && slug) return `${typeof window !== 'undefined' ? window.location.origin : ''}/${encodeURIComponent(artist)}/${encodeURIComponent(slug)}`;
  return `${typeof window !== 'undefined' ? window.location.origin : ''}/soundcloud/tracks/${track.id}`;
}

/** The SoundCloud page for a track — used to resolve audio, not to share. */
export function trackPageUrl(track: SCTrack): string {
  if (track.permalink_url) return track.permalink_url;
  const user = track.user?.permalink;
  const permalink = track.permalink;
  return user && permalink ? `https://soundcloud.com/${user}/${permalink}` : `https://soundcloud.com/tracks/${track.id}`;
}

function withParams(base: string, params: Record<string, string>): string {
  if (base.includes('{url}')) {
    let out = base.replace(/\{url\}/g, encodeURIComponent(params.url ?? ''));
    for (const [k, v] of Object.entries(params)) {
      if (k === 'url') continue;
      out = out.replace(new RegExp(`\\{${k}\\}`, 'g'), encodeURIComponent(v));
    }
    return out;
  }
  const u = new URL(base, window.location.href);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return u.toString();
}

/** Any endpoint that can hand back audio for a track URL — mirror, then the download API. */
export function resolverEndpoints(): { key: string; label: string; base: string }[] {
  const out: { key: string; label: string; base: string }[] = [];
  const mirror = getMirrorUrl();
  if (mirror) out.push({ key: 'mirror', label: 'your mirror', base: mirror });
  const downloadApi = getDownloadApi();
  if (downloadApi) out.push({ key: 'download-api', label: 'your download API', base: downloadApi });
  return out;
}

/* -------------------------------------------------------------------------- */
/* Resolving an audio URL from a resolver                                     */
/* -------------------------------------------------------------------------- */

function pickUrl(json: unknown): string | null {
  if (!json || typeof json !== 'object') return null;
  const obj = json as Record<string, unknown>;
  const nested = (obj.data && typeof obj.data === 'object' ? obj.data : obj) as Record<string, unknown>;
  for (const key of ['downloadUrl', 'download_url', 'audio', 'url', 'stream', 'streamUrl', 'link', 'src']) {
    const v = nested[key];
    if (typeof v === 'string' && /^https?:\/\//i.test(v)) return v;
  }
  for (const key of ['formats', 'medias', 'links']) {
    const arr = nested[key];
    if (Array.isArray(arr)) {
      for (const item of arr) {
        if (typeof item === 'string' && /^https?:\/\//i.test(item)) return item;
        if (item && typeof item === 'object') {
          const inner = pickUrl(item);
          if (inner) return inner;
        }
      }
    }
  }
  return null;
}

async function fetchJsonWithTimeout(url: string, ms: number): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, { signal: ctrl.signal, cache: 'no-store', credentials: 'omit' });
    if (!res.ok) throw new Error(`resolver answered HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Ask a resolver for playable audio for this track. Returns the direct audio
 * URL (to stream from) or the resolver's own file route.
 */
export async function resolveMirrorAudio(track: SCTrack): Promise<{ url: string; label: string }> {
  const endpoints = resolverEndpoints();
  if (endpoints.length === 0) throw new Error('no mirror configured');
  const page = trackPageUrl(track);
  let lastError: Error = new Error('no resolver answered');

  for (const endpoint of endpoints) {
    // 1. JSON that names an audio URL
    try {
      const json = await fetchJsonWithTimeout(withParams(endpoint.base, { url: page }), 25_000);
      const url = pickUrl(json);
      if (url) return { url, label: endpoint.label };
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }
    // 2. the resolver's file route (Range-friendly, streams straight into <audio>)
    return { url: withParams(endpoint.base, { url: page, file: '1' }), label: endpoint.label };
  }
  throw lastError;
}

/** Download the bytes through a resolver (for the cache and for Save-as-MP3). */
export async function downloadMirrorAudio(track: SCTrack, signal?: AbortSignal): Promise<Blob> {
  const { url } = await resolveMirrorAudio(track);
  const res = await fetch(url, { signal, credentials: 'omit', cache: 'no-store' });
  if (!res.ok) throw new Error(`mirror answered HTTP ${res.status}`);
  const blob = await res.blob();
  if (blob.size === 0) throw new Error('mirror returned no audio');
  const type = res.headers.get('content-type') ?? '';
  // Some resolvers answer JSON even on the file route — that is not audio.
  if (type.includes('json') || blob.size < 2048) throw new Error('mirror did not return audio');
  return new Blob([blob], { type: type.includes('mpeg') || type.includes('mp3') ? 'audio/mpeg' : type || 'audio/mpeg' });
}

/* -------------------------------------------------------------------------- */
/* \"Can a mirror get this?\" — used to promise the right thing in the UI       */
/* -------------------------------------------------------------------------- */

/**
 * Cheap, cached guess at whether SoundCloud itself has *any* stream for this
 * track. False means real blocking (disabled / region / removed), which is the
 * case a mirror exists for. Unknown counts as "no" — we never claim more than we
 * know.
 */
export async function soundCloudHasStream(track: SCTrack): Promise<boolean> {
  if (hasStreamFormats(track)) return true;
  if (track.streamable === false) return false;
  try {
    const full = await hydrateTrack(track);
    return hasStreamFormats(full) && full.streamable !== false && full.policy !== 'BLOCK';
  } catch {
    return false;
  }
}

/** Probe a configured mirror so Settings can say whether it works. */
export async function probeMirror(base: string, sample: string): Promise<{ ok: boolean; message: string }> {
  const cached = probes.get(base);
  if (cached && Date.now() - cached.at < PROBE_TTL) {
    return { ok: cached.ok, message: cached.ok ? 'Mirror answered earlier.' : 'Mirror failed earlier.' };
  }
  try {
    const json = await fetchJsonWithTimeout(withParams(base, { url: sample }), 20_000);
    const ok = !!pickUrl(json) || (!!json && typeof json === 'object');
    probes.set(base, { at: Date.now(), ok });
    return ok
      ? { ok: true, message: pickUrl(json) ? 'Mirror resolved a playable audio URL.' : 'Mirror answered, but named no audio URL — check its file route.' }
      : { ok: false, message: 'Mirror answered with something unexpected.' };
  } catch (err) {
    probes.set(base, { at: Date.now(), ok: false });
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}
