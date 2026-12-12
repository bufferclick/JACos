/**
 * Local library — liked tracks and playlists stored ONLY in this browser.
 *
 * Nothing here ever leaves the device: no uploads, no sync, no account.
 * Tracks are stored as full api-v2 objects so lists render without refetching.
 */

import { readJSON, readString, removeKey, writeJSON, writeJSONStrict } from './storage';
import { getTracksByIds, type SCTrack } from './soundcloud';
import { updatePublicPlaylist, deletePublicPlaylist } from './publicPlaylists';

const PLAYLISTS_KEY = 'local_playlists';
const LIKES_KEY = 'liked_tracks';
const RECENT_KEY = 'recent_tracks';
const LEGACY_LIKES_KEY = 'liked';
const MAX_PLAYLISTS = 100;
const MAX_TRACKS_PER_PLAYLIST = 500;
const MAX_LIKES = 500;
const MAX_RECENT = 24;

export interface LocalPlaylist {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  tracks: SCTrack[];
  /** optional glyph shown when the playlist has no artwork yet */
  icon?: string;
  /** 'public' playlists keep a snapshot on JACo's servers at jac-os.pages.dev/<slug> */
  visibility?: 'private' | 'public';
  slug?: string;
  editorKey?: string;
  publishedAt?: number;
}

/** Notify the UI (sidebar etc.) that the local library changed. */
function emitChange(): void {
  try {
    window.dispatchEvent(new CustomEvent('jacos:local-lib'));
  } catch {
    /* non-browser (tests) — ignore */
  }
}

export function onLocalLibraryChange(fn: () => void): () => void {
  window.addEventListener('jacos:local-lib', fn);
  return () => window.removeEventListener('jacos:local-lib', fn);
}

/**
 * Tracks saved to localStorage are stored without `media` / `track_authorization`:
 * those are signed CDN URLs that expire within hours, and a stored copy that
 * looks streamable but answers 403 is exactly how "a song that used to work"
 * stops working. The player re-fetches them by id when it needs to play.
 */
function slimForStorage(track: SCTrack): SCTrack {
  const copy: Record<string, unknown> = { ...track };
  delete copy.media;
  delete copy.track_authorization;
  return copy as unknown as SCTrack;
}

function isQuotaError(err: unknown): boolean {
  return err instanceof DOMException && (err.name === 'QuotaExceededError' || err.code === 22);
}

/* ------------------------------- Playlists ------------------------------- */

export function getLocalPlaylists(): LocalPlaylist[] {
  const list = readJSON<LocalPlaylist[]>(PLAYLISTS_KEY, []);
  // Sanitising here (not just filtering) means a playlist written by an older
  // build — no tracks, a numeric name, an icon that no longer exists — can
  // never crash a render and leave the app on a grey screen.
  if (!Array.isArray(list)) return [];
  return list
    .filter((p): p is LocalPlaylist => !!p && typeof p === 'object' && typeof p.id === 'string')
    .map((p) => ({
      ...p,
      id: String(p.id),
      name: typeof p.name === 'string' && p.name.trim() ? p.name : 'Untitled playlist',
      tracks: Array.isArray(p.tracks) ? p.tracks.filter((t) => t && typeof t.id === 'number') : [],
      updatedAt: Number.isFinite(p.updatedAt) ? p.updatedAt : Date.now(),
    }));
}

function savePlaylists(list: LocalPlaylist[]): boolean {
  try {
    writeJSONStrict(PLAYLISTS_KEY, list);
    emitChange();
    return true;
  } catch (err) {
    if (isQuotaError(err)) console.warn('jacos: local playlist storage is full');
    return false;
  }
}

export function getLocalPlaylist(id: string): LocalPlaylist | null {
  return getLocalPlaylists().find((p) => p.id === id) ?? null;
}

export function createLocalPlaylist(
  name: string,
  opts: { tracks?: SCTrack[]; visibility?: 'private' | 'public'; slug?: string; editorKey?: string } = {},
): LocalPlaylist | null {
  const trimmed = name.trim();
  if (!trimmed) return null;
  const list = getLocalPlaylists();
  if (list.length >= MAX_PLAYLISTS) return null;
  const now = Date.now();
  const playlist: LocalPlaylist = {
    id: `lp-${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    name: trimmed,
    createdAt: now,
    updatedAt: now,
    tracks: opts.tracks ? [...opts.tracks] : [],
    visibility: opts.visibility ?? 'private',
    ...(opts.slug ? { slug: opts.slug, publishedAt: now } : {}),
    ...(opts.editorKey ? { editorKey: opts.editorKey } : {}),
  };
  if (!savePlaylists([playlist, ...list])) return null;
  return playlist;
}

/** Copies a playlist (yours or someone else's) into a private local copy. */
export function forkLocalPlaylist(name: string, tracks: SCTrack[]): LocalPlaylist | null {
  const trimmed = name.trim() || 'Fork';
  return createLocalPlaylist(`Fork of ${trimmed}`.slice(0, 80), { tracks: tracks.map((t) => t) });
}

/* ------- public-link sync (snapshot follows local edits; debounced) ------- */

const syncTimers = new Map<string, ReturnType<typeof setTimeout>>();

function schedulePublicSync(p: LocalPlaylist): void {
  if (p.visibility !== 'public' || !p.slug || !p.editorKey) return;
  const slug = p.slug;
  const key = p.editorKey;
  const name = p.name;
  const tracks = p.tracks;
  const existing = syncTimers.get(slug);
  if (existing) clearTimeout(existing);
  syncTimers.set(
    slug,
    setTimeout(() => {
      syncTimers.delete(slug);
      void updatePublicPlaylist(slug, key, name, tracks).catch(() => {
        /* silent — the link keeps its last snapshot */
      });
    }, 1200),
  );
}

/** Publish this local playlist under a slug (called after the remote row exists). */
export function markPlaylistPublic(id: string, slug: string, editorKey: string): boolean {
  const list = getLocalPlaylists();
  const target = list.find((p) => p.id === id);
  if (!target) return false;
  target.visibility = 'public';
  target.slug = slug;
  target.editorKey = editorKey;
  target.publishedAt = Date.now();
  target.updatedAt = Date.now();
  return savePlaylists(list);
}

/** Remove the public link (remote delete) — local copy stays. */
export async function markPlaylistPrivate(id: string): Promise<boolean> {
  const list = getLocalPlaylists();
  const target = list.find((p) => p.id === id);
  if (!target) return false;
  if (target.slug && target.editorKey) {
    await deletePublicPlaylist(target.slug, target.editorKey).catch(() => false);
  }
  target.visibility = 'private';
  delete target.slug;
  delete target.editorKey;
  delete target.publishedAt;
  target.updatedAt = Date.now();
  return savePlaylists(list);
}

/** Change the icon (or clear it with null). Persists + re-syncs public links. */
export function setLocalPlaylistIcon(id: string, icon: string | null): boolean {
  const list = getLocalPlaylists();
  const target = list.find((p) => p.id === id);
  if (!target) return false;
  if (icon) target.icon = icon;
  else delete target.icon;
  target.updatedAt = Date.now();
  const ok = savePlaylists(list);
  if (ok) schedulePublicSync(target);
  return ok;
}

export function renameLocalPlaylist(id: string, name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed) return false;
  const list = getLocalPlaylists();
  const target = list.find((p) => p.id === id);
  if (!target) return false;
  target.name = trimmed;
  target.updatedAt = Date.now();
  const ok = savePlaylists(list);
  if (ok) schedulePublicSync(target);
  return ok;
}

export function deleteLocalPlaylist(id: string): void {
  const target = getLocalPlaylist(id);
  if (target?.slug && target.editorKey) {
    void deletePublicPlaylist(target.slug, target.editorKey).catch(() => {
      /* remote delete is best-effort */
    });
  }
  savePlaylists(getLocalPlaylists().filter((p) => p.id !== id));
}

/** Returns 'added' | 'duplicate' | 'full' | 'missing'. */
export function addTrackToLocalPlaylist(id: string, track: SCTrack): 'added' | 'duplicate' | 'full' | 'missing' {
  const list = getLocalPlaylists();
  const target = list.find((p) => p.id === id);
  if (!target) return 'missing';
  if (target.tracks.some((t) => t.id === track.id)) return 'duplicate';
  if (target.tracks.length >= MAX_TRACKS_PER_PLAYLIST) return 'full';
  target.tracks = [...target.tracks, track];
  target.updatedAt = Date.now();
  const ok = savePlaylists(list);
  if (ok) schedulePublicSync(target);
  return ok ? 'added' : 'full';
}

/**
 * Move a track inside a playlist. Indices are clamped to the list; returns
 * false when nothing changed or the playlist is gone. Public snapshots follow.
 */
export function moveTrackInLocalPlaylist(id: string, from: number, to: number): boolean {
  if (!Number.isInteger(from) || !Number.isInteger(to)) return false;
  const list = getLocalPlaylists();
  const target = list.find((p) => p.id === id);
  if (!target) return false;
  const { tracks } = target;
  if (from < 0 || from >= tracks.length) return false;
  const dest = Math.max(0, Math.min(tracks.length - 1, to));
  if (dest === from) return false;

  const next = [...tracks];
  const [moved] = next.splice(from, 1);
  next.splice(dest, 0, moved);
  target.tracks = next;
  target.updatedAt = Date.now();
  const ok = savePlaylists(list);
  if (ok) schedulePublicSync(target);
  return ok;
}

export function removeTrackFromLocalPlaylist(id: string, trackId: number): boolean {
  const list = getLocalPlaylists();
  const target = list.find((p) => p.id === id);
  if (!target) return false;
  target.tracks = target.tracks.filter((t) => t.id !== trackId);
  target.updatedAt = Date.now();
  const ok = savePlaylists(list);
  if (ok) schedulePublicSync(target);
  return ok;
}

/** Append a track to the end of a playlist. Returns false when it's gone/full. */
export function appendTrackToLocalPlaylist(id: string, track: SCTrack): boolean {
  const list = getLocalPlaylists();
  const target = list.find((p) => p.id === id);
  if (!target) return false;
  if (target.tracks.length >= MAX_TRACKS_PER_PLAYLIST) return false;
  target.tracks = [...target.tracks, track];
  target.updatedAt = Date.now();
  const ok = savePlaylists(list);
  if (ok) schedulePublicSync(target);
  return ok;
}

export function localPlaylistDuration(p: LocalPlaylist): number {
  return p.tracks.reduce((sum, t) => sum + (typeof t.duration === 'number' ? t.duration : 0), 0);
}

/* ---------------------------- Recently played ---------------------------- */

export function getRecentlyPlayed(): SCTrack[] {
  const list = readJSON<SCTrack[]>(RECENT_KEY, []);
  return Array.isArray(list) ? list.filter((t) => t && typeof t.id === 'number') : [];
}

/** Remember a track as played (newest first, unique, capped). */
export function recordPlayedTrack(track: SCTrack): void {
  if (!track || typeof track.id !== 'number') return;
  const rest = getRecentlyPlayed().filter((t) => t.id !== track.id);
  try {
    writeJSONStrict(RECENT_KEY, [slimForStorage(track), ...rest].slice(0, MAX_RECENT));
  } catch {
    /* quota — history is best-effort */
  }
  emitChange();
}

/* --------------------------------- Likes --------------------------------- */

export function getLikedTracks(): SCTrack[] {
  const list = readJSON<SCTrack[]>(LIKES_KEY, []);
  return Array.isArray(list) ? list.filter((t) => t && typeof t.id === 'number') : [];
}

export function isTrackLiked(trackId: number): boolean {
  return getLikedTracks().some((t) => t.id === trackId);
}

/** Toggles the like. Returns the new liked state. */
export function toggleLikedTrack(track: SCTrack): boolean {
  const list = getLikedTracks();
  const exists = list.some((t) => t.id === track.id);
  const next = exists ? list.filter((t) => t.id !== track.id) : [slimForStorage(track), ...list].slice(0, MAX_LIKES);
  try {
    writeJSONStrict(LIKES_KEY, next);
  } catch {
    /* quota — likes silently capped */
  }
  emitChange();
  return !exists;
}

export function replaceLikedTracks(tracks: SCTrack[]): void {
  try {
    writeJSONStrict(LIKES_KEY, tracks.slice(0, MAX_LIKES));
  } catch {
    /* quota — likes silently capped */
  }
  emitChange();
}

/** One-time migration: legacy 'liked' stored bare ids; hydrate them to full tracks. */
export async function migrateLegacyLikes(): Promise<void> {
  try {
    const legacy = readJSON<unknown>(LEGACY_LIKES_KEY, []);
    if (!Array.isArray(legacy)) return;
    const ids = legacy.filter((v): v is number => typeof v === 'number');
    if (ids.length > 0) {
      const fetched = await getTracksByIds(ids);
      const existing = getLikedTracks();
      const seen = new Set(existing.map((t) => t.id));
      replaceLikedTracks([...fetched.filter((t) => !seen.has(t.id)), ...existing]);
    }
    removeKey(LEGACY_LIKES_KEY);
  } catch {
    /* offline or API hiccup — migration runs again next visit */
  }
}

/** True when storage holds something liked (used to render the empty state). */
export function legacyLikesPending(): boolean {
  const raw = readString(LEGACY_LIKES_KEY);
  return !!raw;
}

/** Stable numeric id for a local/public playlist string id (PlayerSource wants numbers). */
export function hashPlaylistId(id: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 1_000_000_000;
}


/* -------------------------------------------------------------------------- */
/* Resume position — "continue where you left off"                            */
/* -------------------------------------------------------------------------- */

const RESUME_KEY = 'resume';

export interface ResumeEntry {
  trackId: number;
  /** seconds into the track */
  position: number;
  /** seconds */
  duration: number;
  updatedAt: number;
}

export function getResumeEntry(): ResumeEntry | null {
  const entry = readJSON<ResumeEntry | null>(RESUME_KEY, null);
  if (!entry || typeof entry.trackId !== 'number' || !Number.isFinite(entry.position)) return null;
  return entry;
}

export function saveResumeEntry(trackId: number, position: number, duration: number): void {
  if (!Number.isFinite(trackId) || !Number.isFinite(position)) return;
  writeJSON(RESUME_KEY, { trackId, position, duration, updatedAt: Date.now() } satisfies ResumeEntry);
}

export function clearResumeEntry(): void {
  removeKey(RESUME_KEY);
}

/* -------------------------------------------------------------------------- */
/* Up next — the second half of the queue, editable                           */
/* -------------------------------------------------------------------------- */

const UP_NEXT_KEY = 'up_next';

export function getUpNext(): SCTrack[] {
  const list = readJSON<SCTrack[]>(UP_NEXT_KEY, []);
  return Array.isArray(list) ? list.filter((t) => t && typeof t.id === 'number') : [];
}

export function setUpNext(tracks: SCTrack[]): void {
  try {
    writeJSONStrict(UP_NEXT_KEY, tracks.slice(0, 300).map(slimForStorage));
  } catch {
    /* best effort */
  }
  emitChange();
}

/* -------------------------------------------------------------------------- */
/* Following — artists you keep an eye on (stored locally)                    */
/* -------------------------------------------------------------------------- */

const FOLLOW_KEY = 'following';

export interface FollowedArtist {
  id: number;
  permalink: string;
  username: string;
  avatarUrl: string | null;
  followedAt: number;
}

export function getFollowedArtists(): FollowedArtist[] {
  const list = readJSON<FollowedArtist[]>(FOLLOW_KEY, []);
  return Array.isArray(list) ? list.filter((f) => f && typeof f.permalink === 'string') : [];
}

export function isFollowingArtist(permalink: string): boolean {
  return getFollowedArtists().some((f) => f.permalink.toLowerCase() === permalink.toLowerCase());
}

/** Returns the new follow state. */
export function toggleFollowArtist(artist: { id: number; permalink: string; username: string; avatar_url: string | null }): boolean {
  const list = getFollowedArtists();
  const exists = list.some((f) => f.permalink.toLowerCase() === artist.permalink.toLowerCase());
  const next = exists
    ? list.filter((f) => f.permalink.toLowerCase() !== artist.permalink.toLowerCase())
    : [
        {
          id: artist.id,
          permalink: artist.permalink,
          username: artist.username,
          avatarUrl: artist.avatar_url,
          followedAt: Date.now(),
        },
        ...list,
      ].slice(0, 200);
  writeJSON(FOLLOW_KEY, next);
  emitChange();
  return !exists;
}
