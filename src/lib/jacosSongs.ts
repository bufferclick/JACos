/**
 * JACo's-hosted songs: the files people upload themselves.
 *
 * A JACo's song is a normal track to the rest of the app — it can be liked,
 * queued, put in a playlist, played from the bar. The only difference is where
 * the audio comes from: a public Supabase Storage object instead of a
 * SoundCloud CDN URL. Everything here therefore returns `SCTrack` shaped
 * objects, with local ids in a private range so they never collide with
 * SoundCloud's.
 *
 * Paths:
 *   /<username>/<song>              one JACo's song   (SoundCloud is /soundcloud/...)
 *   /u/<username>/songs             someone's uploads
 *   /upload                         the upload form
 *   /notifications                  the inbox, and the owner's review queue
 */

import type { SCTrack } from './soundcloud';
import { SUPABASE_URL, SUPABASE_KEY, authHeaders, getSession, rpcCall } from './supabase';

const STORAGE = `${SUPABASE_URL}/storage/v1/object/public/jacos-audio`;
const STORAGE_UPLOAD = `${SUPABASE_URL}/storage/v1/object/jacos-audio`;

/** Local ids live in a high range SoundCloud will never hand out. */
const ID_BASE = 9_000_000_000;
/** JACo's ids are negative in `SCTrack.id`-space so `id > 0` tests keep working. */
export const JACOS_ID_BASE = ID_BASE;

export interface JacosSong {
  id: string;
  username: string;
  title: string;
  slug: string;
  description: string | null;
  audio_path: string;
  duration_ms: number;
  artwork_url: string | null;
  plays?: number;
  created_at?: string;
  /** only on the owner's queue */
  status?: 'pending' | 'approved' | 'denied';
  /** everybody's likes on this song */
  likes?: number;
  /** true when this upload stands in for a song SoundCloud blocks */
  is_unblock?: boolean;
  review_note?: string | null;
  unblocks?: {
    sc_track_id: number | null;
    title: string;
    artist: string | null;
    /** the blocked page itself: /soundcloud/<artist>/<song> */
    link?: string | null;
    match_key?: string | null;
  }[];
}

export interface JacosUploadDraft {
  title: string;
  slug: string;
  description: string;
  /** picked from your likes — the artwork for the song */
  artwork_url: string | null;
  /** read from the file before it is sent */
  durationMs?: number;
  /** the unblock request this upload answers, so a denied copy reopens it */
  requestId?: string | null;
}

/**
 * A URL that plays this song, straight from the public bucket.
 *
 * A row is allowed to arrive without `audio_path` — a query that forgets a
 * column used to make this throw `undefined.split`, which took the whole page
 * down with an error nobody could act on. An empty string plays nothing, which
 * the player already reports calmly, so the page survives.
 */
export function songAudioUrl(song: Pick<JacosSong, 'audio_path'>): string {
  const path = typeof song.audio_path === 'string' ? song.audio_path.trim() : '';
  if (!path) return '';
  return `${STORAGE}/${path.split('/').map(encodeURIComponent).join('/')}`;
}

/** Is this `SCTrack` one of ours? */
export function isJacosTrack(track: Pick<SCTrack, 'id'> & { jacos?: boolean }): boolean {
  return track.jacos === true;
}

/**
 * A JACo's song as an `SCTrack`, so the player, the rows, the likes list and
 * the playlists all treat it like any other track.
 */
export function songToTrack(song: JacosSong): SCTrack {
  // Negative, stable, and derived from the uuid: the upload id itself is a uuid
  const hash = hashString(song.id);
  return {
    id: -(ID_BASE + (hash % 900_000_000)),
    title: song.title,
    duration: song.duration_ms,
    artwork_url: song.artwork_url,
    permalink: song.slug,
    permalink_url: `/${song.username}/${song.slug}`,
    description: song.description,
    genre: null,
    user: {
      id: -(hash % 900_000_000),
      username: song.username,
      permalink: song.username,
      permalink_url: `/u/${encodeURIComponent(song.username)}`,
      avatar_url: null,
    },
    // the fields that make the player and downloader do the right thing
    jacos: true,
    jacos_slug: song.slug,
    jacos_username: song.username,
    jacos_audio: songAudioUrl(song),
  } as SCTrack;
}

/** The inverse: recover the slug/username a track came from. */
export function trackToSongRef(track: SCTrack): { username: string; slug: string } | null {
  const t = track as SCTrack & { jacos?: boolean; jacos_slug?: string; jacos_username?: string };
  if (!t.jacos || !t.jacos_slug || !t.jacos_username) return null;
  return { username: t.jacos_username, slug: t.jacos_slug };
}

function hashString(input: string): number {
  let h = 0;
  for (let i = 0; i < input.length; i += 1) {
    h = (h << 5) - h + input.charCodeAt(i);
    h |= 0;
  }
  return Math.abs(h);
}

/* ------------------------------------------------------------------- reads */

export async function getSong(username: string, slug: string): Promise<JacosSong | null> {
  try {
    return await rpcCall<JacosSong | null>('jacos_song', {
      p_username: username.toLowerCase(),
      p_slug: slug.toLowerCase(),
    });
  } catch {
    return null;
  }
}

export async function getSongsBy(username: string): Promise<JacosSong[]> {
  try {
    const rows = await rpcCall<JacosSong[]>('jacos_songs_by', { p_username: username.toLowerCase() });
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

export async function getMyUploads(): Promise<JacosSong[]> {
  try {
    const rows = await rpcCall<JacosSong[]>('jacos_my_uploads', {});
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

/** The unblocked copies of a blocked SoundCloud song, if any exist. */
export async function getUnblockedVersions(
  trackId: number | null,
  title: string,
  artist: string,
): Promise<JacosSong[]> {
  try {
    const rows = await rpcCall<JacosSong[]>('jacos_unblocked_versions', {
      p_track_id: trackId && trackId > 0 ? trackId : null,
      p_title: title,
      p_artist: artist,
    });
    return Array.isArray(rows) ? rows.filter((r) => r && typeof r === 'object') : [];
  } catch {
    return [];
  }
}

/* ----------------------------------------------------------------- uploads */

/**
 * Upload a file to the bucket and file the pending row in one go.
 *
 * Storage uploads go straight to Supabase (a plain PUT with the session token),
 * then `jacos_submit_upload` records the song and tells the owner.
 */
export async function uploadSong(
  file: File,
  draft: JacosUploadDraft,
  unblocks: { sc_track_id: number | null; title: string; artist: string; link?: string | null }[],
  onProgress?: (fraction: number) => void,
): Promise<{ ok: true; song: JacosSong } | { ok: false; error: string }> {
  const session = getSession();
  if (!session) return { ok: false, error: 'Sign in to upload a song.' };

  const ext = (file.name.split('.').pop() || 'mp3').toLowerCase().replace(/[^a-z0-9]/g, '') || 'mp3';
  const path = `${session.user.id}/${crypto.randomUUID()}.${ext}`;

  // XHR, not fetch: progress needs `upload.onprogress`.
  //
  // The storage API's standard upload is **multipart** (`cacheControl` + the
  // file in an unnamed part). Posting the raw File — which is what this used to
  // do — is the resumable path and answers 400, which is exactly the "Upload
  // failed (400)" that greeted the first real upload.
  const put = await new Promise<{ ok: boolean; status: number; text: string }>((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${STORAGE_UPLOAD}/${path}`);
    xhr.setRequestHeader('apikey', SUPABASE_KEY);
    xhr.setRequestHeader('authorization', `Bearer ${session.access_token}`);
    xhr.setRequestHeader('x-upsert', 'true');
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => resolve({ ok: xhr.status >= 200 && xhr.status < 300, status: xhr.status, text: xhr.responseText });
    xhr.onerror = () => resolve({ ok: false, status: 0, text: 'network error' });
    const form = new FormData();
    form.append('cacheControl', '31536000');
    form.append('', file, file.name || `song.${ext}`);
    xhr.send(form);
  });

  if (!put.ok) {
    return { ok: false, error: storageError(put.status, put.text) };
  }

  try {
    const result = await rpcCall<{ id: string }>('jacos_submit_upload', {
      p_upload: {
        title: draft.title.trim(),
        slug: draft.slug.trim().toLowerCase(),
        description: draft.description.trim(),
        artwork_url: draft.artwork_url,
        audio_path: path,
        audio_bytes: file.size,
        duration_ms: draft.durationMs ?? 0,
        mime: file.type || 'audio/mpeg',
        unblock_request_id: draft.requestId ?? null,
      },
      p_unblocks: unblocks,
    });
    // tell the notification bell / review queue that a song just landed
    announceSocialChange();
    return {
      ok: true,
      song: {
        id: result.id,
        username: session.user.username ?? '',
        title: draft.title.trim(),
        slug: draft.slug.trim().toLowerCase(),
        description: draft.description.trim(),
        audio_path: path,
        duration_ms: draft.durationMs ?? 0,
        artwork_url: draft.artwork_url,
        status: 'pending',
      },
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Could not submit the song.' };
  }
}

/** Turn a storage failure into words, because "failed (400)" fixes nothing. */
function storageError(status: number, body: string): string {
  let detail = body;
  try {
    const parsed = JSON.parse(body) as { message?: string; error?: string };
    detail = parsed.message ?? parsed.error ?? body;
  } catch {
    /* plain text */
  }
  if (status === 413) return 'That file is too big (the limit is 50 MB).';
  if (status === 401 || status === 403) return 'The upload was refused — sign in again and retry.';
  if (/bucket not found/i.test(detail)) return 'The audio bucket is missing on the server.';
  if (/mime/i.test(detail)) return `That file type is not allowed (${detail}).`;
  return `Upload failed (${status || 'network'})${detail ? `: ${detail.slice(0, 140)}` : ''}`;
}

/* ------------------------------------------------------------- moderation */

export async function getPendingUploads(): Promise<JacosSong[]> {
  const rows = await rpcCall<JacosSong[]>('jacos_pending_uploads', {});
  return Array.isArray(rows) ? rows : [];
}

export async function reviewUpload(id: string, accept: boolean, note?: string): Promise<boolean> {
  try {
    await rpcCall('jacos_review_upload', { p_id: id, p_accept: accept, p_note: note ?? null });
    announceSocialChange();
    return true;
  } catch {
    return false;
  }
}

export async function modBan(
  username: string,
  kind: 'account' | 'ip',
  value: string,
  reason: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await rpcCall('jacos_mod_ban', { p_username: username, p_kind: kind, p_value: value, p_reason: reason });
    return { ok: true };
  } catch (err) {
    // "not allowed" was the answer whenever the server refused, and the panel
    // said nothing — which is how banning yourself looked like it worked.
    return { ok: false, error: err instanceof Error ? err.message : 'The server refused that ban.' };
  }
}

export async function modUnban(username: string, kind: 'account' | 'ip' = 'account'): Promise<boolean> {
  try {
    await rpcCall('jacos_mod_unban', { p_username: username, p_kind: kind });
    return true;
  } catch {
    return false;
  }
}

/* ---------------------------------------------------------------- hype/notifs */

/**
 * A tiny bus for "something on the server changed".
 *
 * Every surface that shows a number (a profile's hype count, the bell, a
 * pending-upload count) used to fetch once on mount and then never again, so a
 * hype you just gave only appeared after a full reload. Actions announce
 * themselves here and the surfaces listen.
 */
type ChangeListener = () => void;
const changeListeners = new Set<ChangeListener>();

export function onSocialChange(fn: ChangeListener): () => void {
  changeListeners.add(fn);
  return () => {
    changeListeners.delete(fn);
  };
}

export function announceSocialChange(): void {
  for (const fn of [...changeListeners]) {
    try {
      fn();
    } catch {
      /* a listener must never break the action that announced it */
    }
  }
}

export async function hypeProfile(username: string): Promise<{ ok: boolean; error?: string }> {
  try {
    await rpcCall<{ hypes?: number } | null>('jacos_hype', { p_username: username });
    announceSocialChange();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Could not hype that profile.' };
  }
}

export async function unhypeProfile(username: string): Promise<{ ok: boolean; error?: string }> {
  try {
    await rpcCall<{ hypes?: number } | null>('jacos_unhype', { p_username: username });
    announceSocialChange();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Could not remove the hype.' };
  }
}

export interface HypeRow {
  username: string;
  name: string | null;
  avatar_url: string | null;
  at: string;
}

/** Everyone who has hyped this profile, newest first. */
export async function getHypes(username: string): Promise<HypeRow[]> {
  try {
    const rows = await rpcCall<HypeRow[]>('jacos_hypes_of', { p_username: username.toLowerCase() });
    return Array.isArray(rows) ? rows.filter((r) => r && typeof r === 'object') : [];
  } catch {
    return [];
  }
}

export async function getMyHypes(): Promise<string[]> {
  try {
    const rows = await rpcCall<string[]>('jacos_my_hypes', {});
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

export interface JacosNotification {
  id: number;
  kind: string;
  title: string;
  body: string | null;
  icon_url: string | null;
  link: string | null;
  actor: string | null;
  read: boolean;
  created_at: string;
}

export async function getNotifications(): Promise<JacosNotification[]> {
  try {
    const rows = await rpcCall<JacosNotification[]>('jacos_my_notifications', {});
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

/**
 * Mark notifications read.
 *
 * Three shapes, one call:
 *   markNotificationsRead()             everything
 *   markNotificationsRead(42)           that one
 *   markNotificationsRead('inbox'|'unblock')  one list only
 *
 * The list form is what a page needs: opening the unblock hunt must not clear
 * the dots on an inbox you have not looked at. `p_id` is always sent explicitly
 * so the call never lands on an ambiguous overload.
 */
export async function markNotificationsRead(target?: number | string): Promise<void> {
  const list = target === 'inbox' || target === 'unblock' ? target : null;
  const p_id =
    typeof target === 'number' || (typeof target === 'string' && target !== '' && list === null)
      ? Number(target)
      : null;
  try {
    // the list-specific function is newer than the database; fall back quietly
    if (list) {
      try {
        await rpcCall('jacos_mark_notifications_read_kind', { p_scope: list });
        return;
      } catch {
        /* not deployed yet — read the lot instead of nothing */
      }
    }
    await rpcCall('jacos_mark_notifications_read', { p_id });
  } catch {
    /* a read marker is never worth an error */
  }
}

/* ------------------------------------------------------------------- self-service */

/** Remove one of my own songs (the file row goes with it). */
export async function deleteMySong(id: string): Promise<boolean> {
  try {
    await rpcCall('jacos_delete_my_song', { p_id: id });
    return true;
  } catch {
    return false;
  }
}

export async function resetMyData(): Promise<boolean> {
  try {
    await rpcCall('jacos_reset_my_data', {});
    return true;
  } catch {
    return false;
  }
}

export async function deleteMyAccount(): Promise<boolean> {
  try {
    await rpcCall('jacos_delete_my_account', {});
    return true;
  } catch {
    return false;
  }
}

export async function setProfilePfp(track: SCTrack | null): Promise<boolean> {
  try {
    await rpcCall('jacos_set_pfp', {
      p_track: track
        ? {
            id: track.id,
            title: track.title,
            artwork_url: track.artwork_url,
            username: track.user?.username ?? null,
            permalink_url: track.permalink_url ?? null,
          }
        : null,
    });
    return true;
  } catch {
    return false;
  }
}

/** Kept for the header used by the storage PUT above. */
export function storageHeaders(): Record<string, string> {
  return authHeaders();
}

/**
 * Delete every file in the `jacos-audio` bucket.
 *
 * The database wipe cannot do this from SQL any more: this project answers
 * "Direct deletion from storage tables is not allowed. Use the Storage API"
 * from a `protect_delete` trigger on `storage.objects`. The Storage API is the
 * documented route, so the wipe calls it with the owner's own token (the bucket
 * policy allows a delete for any authenticated user, and the wipe only ever
 * runs for @buffer).
 */
export async function emptyJacosAudioBucket(): Promise<{ ok: boolean; deleted: number; error?: string }> {
  const session = getSession();
  if (!session) return { ok: false, deleted: 0, error: 'Not signed in.' };
  const auth = { apikey: SUPABASE_KEY, authorization: `Bearer ${session.access_token}` };

  // Ask the Storage API for just the paths. Buckets are flat here (folder per
  // uploader, one file per song), so two levels is everything.
  const prefixes: string[] = [''];
  const names: string[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 24; page += 1) {
    const url = new URL(`${SUPABASE_URL}/storage/v1/object/list/jacos-audio`);
    const res = await fetch(url.toString(), {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ prefix: '', limit: 1000, offset: page * 1000, sortBy: { column: 'name', order: 'asc' } }),
    }).catch(() => null);
    if (!res || !res.ok) break;
    const rows = (await res.json().catch(() => [])) as { id?: string | null; name: string }[];
    if (!Array.isArray(rows) || rows.length === 0) break;
    for (const row of rows) {
      // a folder (`id === null`) is expanded one level deep below
      if (row.id) names.push(row.name);
      else prefixes.push(row.name);
    }
    if (rows.length < 1000) break;
  }

  for (const folder of prefixes.filter(Boolean)) {
    const res = await fetch(`${SUPABASE_URL}/storage/v1/object/list/jacos-audio`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ prefix: folder, limit: 1000, offset: 0 }),
    }).catch(() => null);
    if (!res || !res.ok) continue;
    const rows = (await res.json().catch(() => [])) as { id?: string | null; name: string }[];
    for (const row of rows) if (row.id) names.push(`${folder}/${row.name}`);
  }

  if (names.length === 0) return { ok: true, deleted: 0 };

  const del = await fetch(`${SUPABASE_URL}/storage/v1/object/jacos-audio`, {
    method: 'DELETE',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ prefixes: names }),
  }).catch(() => null);
  if (!del || !del.ok) {
    const text = await del?.text().catch(() => '') ?? '';
    return { ok: false, deleted: 0, error: text || `Storage answered HTTP ${del?.status ?? 0}` };
  }
  return { ok: true, deleted: names.length };
}

/* --------------------------------------------------------------- fames, likes */

export interface FameEntry {
  amount: number;
  reason: string;
  detail: string | null;
  at: string;
}

/** Every fame award on a profile, newest first — "+10, uploaded an unblock". */
export async function getFame(profileUsername: string): Promise<FameEntry[]> {
  try {
    const rows = await rpcCall<FameEntry[]>('jacos_fame_of', { p_username: profileUsername.toLowerCase() });
    return Array.isArray(rows) ? rows.filter((r) => r && typeof r === 'object') : [];
  } catch {
    return [];
  }
}

/** Like / unlike one of JACo's songs. Returns the new count. */
export async function toggleSongLike(
  profileUsername: string,
  slug: string,
  /** what the press wanted; the server is asked to make this true, not flip */
  wantLiked?: boolean,
): Promise<{ liked: boolean; likes: number } | null> {
  try {
    const res = await rpcCall<{ liked: boolean; likes: number }>('jacos_toggle_song_like', {
      p_username: profileUsername.toLowerCase(),
      p_slug: slug.toLowerCase(),
      p_liked: typeof wantLiked === 'boolean' ? wantLiked : null,
    });
    announceSocialChange();
    return res && typeof res.likes === 'number' ? res : null;
  } catch {
    return null;
  }
}

export interface JacosCatalogSong extends JacosSong {
  /** the storage path the card plays; present for every catalogue row */
  likes?: number;
  is_unblock?: boolean;
  unblocks_link?: string | null;
  avatar_url?: string | null;
}

/** Every accepted song on JACo's, with likes, uploader picture and unblock flag. */
export async function getAllSongs(): Promise<JacosCatalogSong[]> {
  try {
    const rows = await rpcCall<JacosCatalogSong[]>('jacos_all_songs', { p_limit: 300 });
    return Array.isArray(rows) ? rows.filter((r) => r && typeof r === 'object') : [];
  } catch {
    return [];
  }
}

/* ------------------------------------------------------------ unblock requests */

export interface UnblockRequest {
  id: string;
  requester: string;
  title: string;
  artist: string | null;
  link: string | null;
  status: 'open' | 'claimed' | 'fulfilled';
  fulfilled_by: string | null;
  /** the upload that answered it — playable as soon as it is accepted */
  fulfilled_upload?: string | null;
  at: string;
}

export async function getUnblockRequests(): Promise<UnblockRequest[]> {
  try {
    const rows = await rpcCall<UnblockRequest[]>('jacos_unblock_requests', {});
    return Array.isArray(rows) ? rows.filter((r) => r && typeof r === 'object') : [];
  } catch {
    return [];
  }
}

/** Remove an active unblock request. The server independently checks site ownership. */
export async function removeUnblockRequest(id: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const result = await rpcCall<{ ok?: boolean; error?: string }>('jacos_remove_unblock_request', { p_id: id });
    return result?.ok ? { ok: true } : { ok: false, error: result?.error ?? 'Could not remove that request.' };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Could not remove that request.' };
  }
}

/**
 * Ask for an unblock. Everyone but you gets a notification, and the first
 * person to send an accepted copy claims it.
 */
export async function requestUnblock(track: {
  id?: number | null;
  title: string;
  artist?: string | null;
  link?: string | null;
  /** the blocked song's picture — the request tile wears it */
  artwork_url?: string | null;
}): Promise<{ ok: boolean; already?: boolean; error?: string }> {
  try {
    const res = await rpcCall<{ ok?: boolean; already?: boolean }>('jacos_request_unblock', {
      p_track: {
        sc_track_id: track.id && track.id > 0 ? String(track.id) : null,
        title: track.title,
        artist: track.artist ?? null,
        link: track.link ?? null,
        artwork_url: track.artwork_url ?? null,
      },
    });
    announceSocialChange();
    return { ok: true, already: res?.already === true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Could not send the request.' };
  }
}

/** A SoundCloud page for a track, as the URL the app links to. */
export function soundcloudPageFor(track: {
  id: number;
  title: string;
  permalink?: string | null;
  user?: { permalink?: string; username?: string } | null;
  permalink_url?: string | null;
}): string {
  if (track.permalink_url && /^https?:\/\//i.test(track.permalink_url)) {
    const m = /soundcloud\.com\/([^/]+)\/([^/?#]+)/i.exec(track.permalink_url);
    if (m) return `/soundcloud/${encodeURIComponent(m[1])}/${encodeURIComponent(m[2])}`;
  }
  const artist = track.user?.permalink || track.user?.username || 'unknown';
  const slug = track.permalink || track.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return `/soundcloud/${encodeURIComponent(artist)}/${encodeURIComponent(slug || String(track.id))}`;
}

/* ------------------------------------------- is this song already being hunted? */

export interface UnblockState {
  status: 'none' | 'open' | 'claimed' | 'fulfilled';
  request_id?: string;
  title?: string;
  artist?: string | null;
  requester?: string | null;
  fulfilled_by?: string | null;
  /** did *you* ask for this one */
  you_requested: boolean;
  /** have you asked to be told when it lands */
  watching: boolean;
}

function trackRef(track: { id?: number | null; title: string; artist?: string | null; link?: string | null }) {
  return {
    sc_track_id: track.id && track.id > 0 ? String(track.id) : null,
    title: track.title,
    artist: track.artist ?? null,
    link: track.link ?? null,
  };
}

/** What is already happening for this blocked song, if anything. */
export async function getUnblockState(track: {
  id?: number | null;
  title: string;
  artist?: string | null;
  link?: string | null;
}): Promise<UnblockState | null> {
  try {
    const res = await rpcCall<UnblockState>('jacos_unblock_state', { p_track: trackRef(track) });
    return res && typeof res.status === 'string' ? res : null;
  } catch {
    return null;
  }
}

/** "Tell me when it lands" — yes also commits you to hyping the uploader. */
export async function watchUnblock(
  track: { id?: number | null; title: string; artist?: string | null; link?: string | null },
  watch: boolean,
): Promise<boolean> {
  try {
    await rpcCall('jacos_watch_unblock', { p_track: trackRef(track), p_watch: watch });
    return true;
  } catch {
    return false;
  }
}

/**
 * Tell the app (once per release) that this version is now in people's hands.
 *
 * The first person to load a new build causes one notification per account —
 * "JACo's updated to vX, view the changelog" — and every later load is a no-op,
 * so a reload never re-pings anyone. The notification's link carries the anchor
 * of that exact release, so "view changelog" lands on the right entry.
 */
export async function announceRelease(version: string): Promise<boolean> {
  try {
    const res = await rpcCall<{ new?: boolean }>('jacos_announce_release', {
      p_version: version,
      p_headline: null,
    });
    return res?.new === true;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------- other people's plays */

export interface PublicMostPlayed {
  username: string;
  /** true when this caller cannot see the list: private/banned profile or hidden Most played */
  private: boolean;
  plays: number;
  tracks: {
    id: number | string;
    title: string;
    artwork_url?: string | null;
    username?: string;
    jacos_slug?: string | null;
    permalink_url?: string;
    plays?: number;
  }[];
}

/**
 * Someone's most played, as the server is willing to show it.
 *
 * Play counts are listening history, so a private profile answers with
 * `private: true` and no tracks at all — the page says so instead of pretending
 * the person has never played anything.
 */
export async function getMostPlayedOf(profileUsername: string): Promise<PublicMostPlayed | null> {
  try {
    const res = await rpcCall<PublicMostPlayed>('jacos_most_played', { p_username: profileUsername.toLowerCase() });
    if (!res || typeof res !== 'object' || !res.username) return null;
    return { ...res, tracks: Array.isArray(res.tracks) ? res.tracks : [] };
  } catch {
    return null;
  }
}

/* ---------------------------------------------------- one unblock request */

export interface UnblockRequestDetail {
  id: string;
  /** the account name that asked */
  requester: string;
  title: string;
  artist: string | null;
  /** the SoundCloud page of the song that will not play */
  link: string | null;
  sc_link: string | null;
  sc_track_id: number | null;
  /** the blocked song's picture, or the accepted copy's */
  artwork_url?: string | null;
  status: 'open' | 'claimed' | 'fulfilled';
  fulfilled_by: string | null;
  /** the accepted upload, and where to play it */
  fulfilled_upload?: string | null;
  fulfilled_slug?: string | null;
  fulfilled_artwork?: string | null;
  at: string;
}

/** One request, by id — what `/request/<id>` reads. */
export async function getUnblockRequest(id: string): Promise<UnblockRequestDetail | null> {
  try {
    const res = await rpcCall<UnblockRequestDetail>('jacos_unblock_request', { p_id: id });
    return res && typeof res === 'object' && res.id ? res : null;
  } catch {
    return null;
  }
}

/** The list behind "Hyped": people you have hyped, newest first. */
export interface HypedProfile {
  username: string;
  name: string | null;
  avatar_url: string | null;
  fame: number;
  at: string;
}

/** Everyone this profile hypes — their "Following", from either side. */
export async function getHypedPeopleOf(username: string): Promise<HypedProfile[]> {
  try {
    const rows = await rpcCall<HypedProfile[]>('jacos_hype_people_of', {
      p_username: username.toLowerCase(),
      p_limit: 200,
    });
    return Array.isArray(rows) ? rows.filter((r) => r && typeof r === 'object') : [];
  } catch {
    return [];
  }
}

export async function getMyHypedPeople(): Promise<HypedProfile[]> {
  try {
    const rows = await rpcCall<HypedProfile[]>('jacos_my_hype_people', { p_limit: 200 });
    return Array.isArray(rows) ? rows.filter((r) => r && typeof r === 'object') : [];
  } catch {
    return [];
  }
}

/**
 * The like state of a profile's songs, for the signed-in account.
 *
 * The like button used to be a bare counter with no memory: pressing it twice
 * added then removed with nothing on screen changing in between, which read as
 * a broken button. This carries both the tally and *whether you like it*.
 */
export async function getMySongLikes(
  profileUsername: string,
  /** the slugs on screen: their tallies come back even when nobody likes them */
  slugs: string[] = [],
): Promise<{ likes: Record<string, number>; liked: string[] }> {
  try {
    const res = await rpcCall<{ likes?: Record<string, number>; liked?: string[] }>('jacos_song_likes_of', {
      p_username: profileUsername.toLowerCase(),
      p_slugs: slugs.length > 0 ? slugs : null,
    });
    return {
      likes: res && typeof res.likes === 'object' && res.likes ? res.likes : {},
      liked: Array.isArray(res?.liked) ? res.liked : [],
    };
  } catch {
    return { likes: {}, liked: [] };
  }
}

/* ----------------------------------------------------------- leaderboard */

/**
 * The card of every song this account has played, by id — the whole page a
 * "most played" entry links to.
 *
 * The four cards stored on a profile carry what a *thumbnail* needs: title,
 * cover, a link. They do not carry the artist's permalink or the song's slug,
 * which is what a JACo's upload needs to build its own address — so a JACo's
 * song opened from Most played went to `/soundcloud/<a number>` and 404'd while
 * the real page existed. `jacos_my_track_plays` returns the raw stored cards,
 * which do have both.
 */
export async function getMyTrackPlayCards(): Promise<TrackPlayCard[]> {
  try {
    const rows = await rpcCall<TrackPlayCard[]>('jacos_my_track_plays', {});
    return Array.isArray(rows) ? rows.filter((r) => r && typeof r === 'object') : [];
  } catch {
    return [];
  }
}

export interface TrackPlayCard {
  id: string;
  title: string;
  artwork_url: string | null;
  username: string | null;
  permalink_url: string | null;
  jacos_slug: string | null;
  plays: number;
}

/** The path a stored play card should open, or undefined when it has none. */
export function trackCardHref(card: {
  id: string | number;
  username?: string | null;
  jacos_slug?: string | null;
  permalink_url?: string | null;
} | null | undefined): string | undefined {
  if (!card) return undefined;
  const id = String(card.id ?? '');
  /* JACo's ids are negative in SCTrack-space (`songToTrack`), and a positive id
     with a slug is still a JACo's upload: only SoundCloud has real permalinks. */
  const isJacos = id.startsWith('-') || !!card.jacos_slug;
  if (isJacos && card.username && card.jacos_slug) {
    return `/${encodeURIComponent(card.username)}/${encodeURIComponent(card.jacos_slug)}`;
  }
  const url = card.permalink_url ?? '';
  const m = /^https?:\/\/(?:www\.)?soundcloud\.com\/([^/?#]+)\/([^/?#]+)/i.exec(url);
  if (m) return `/soundcloud/${encodeURIComponent(m[1])}/${encodeURIComponent(m[2])}`;
  if (url.startsWith('/') && url.split('/').filter(Boolean).length === 2) return url;
  return undefined;
}

export interface LeaderRow {
  username: string;
  display_name: string | null;
  avatar_url: string | null;
  /** up to four covers from Most played, for the mosaic an account without a
   *  picture shows instead of a bare initial */
  art?: string[] | null;
  /** plays, fame, hypes or seconds of listening, depending on the board */
  value: number;
}

export interface LeaderBoardData {
  /** total seconds spent listening — the headline board */
  listening: LeaderRow[];
  plays: LeaderRow[];
  fame: LeaderRow[];
  hypes: LeaderRow[];
}

/**
 * Every board in one call. Private profiles are left out by the server:
 * somebody who hid their numbers should not be ranked by them.
 */
export async function getLeaderboard(limit = 20): Promise<LeaderBoardData | null> {
  try {
    const res = await rpcCall<Partial<LeaderBoardData>>('jacos_leaderboard', { p_limit: limit });
    if (!res) return null;
    const clean = (rows: unknown): LeaderRow[] =>
      Array.isArray(rows) ? (rows.filter((r) => r && typeof r === 'object') as LeaderRow[]) : [];
    return {
      listening: clean(res.listening),
      plays: clean(res.plays),
      fame: clean(res.fame),
      hypes: clean(res.hypes),
    };
  } catch {
    return null;
  }
}
