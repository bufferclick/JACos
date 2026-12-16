/**
 * Browser-side source of truth for likes, playlists and listening history.
 *
 * Private library data stays on-device unless account glue mirrors its metadata
 * to the signed-in user's library. Public playlists also write an editable
 * snapshot so their share links follow changes. Audio files are never uploaded.
 * Tracks are stored as full api-v2 objects so lists render without refetching.
 */

import { readJSON, readString, removeKey, writeJSON, writeJSONStrict } from './storage';
import { getTrackById, getTracksByIds, resolveUrl, type SCTrack } from './soundcloud';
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
  const cleaned = list
    .filter((p): p is LocalPlaylist => !!p && typeof p === 'object' && typeof p.id === 'string')
    .map((p) => ({
      ...p,
      id: String(p.id),
      name: typeof p.name === 'string' && p.name.trim() ? p.name : 'Untitled playlist',
      tracks: Array.isArray(p.tracks) ? p.tracks.filter((t) => t && typeof t.id === 'number') : [],
      updatedAt: Number.isFinite(p.updatedAt) ? p.updatedAt : Date.now(),
    }));
  return ensureSlugs(cleaned);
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

function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'playlist';
}

/**
 * The slug a playlist is addressed by: `/playlist/<slug>`.
 *
 * Older playlists were only addressable by their internal id, and a link that
 * used it stopped working as soon as anything re-hashed the list — which is why
 * refreshing a playlist page could land on nothing. Every playlist now carries
 * a slug, and it is derived from the name once and then never changed.
 */
export function playlistSlug(p: LocalPlaylist): string {
  return p.slug ?? slugify(p.name);
}

/** Look a playlist up by slug first, then by internal id (old links). */
export function getLocalPlaylist(idOrSlug: string): LocalPlaylist | null {
  const list = getLocalPlaylists();
  return (
    list.find((p) => playlistSlug(p) === idOrSlug) ??
    list.find((p) => p.id === idOrSlug) ??
    null
  );
}

/** Give every stored playlist a stable slug (idempotent, runs on read). */
function ensureSlugs(list: LocalPlaylist[]): LocalPlaylist[] {
  let changed = false;
  const used = new Set<string>();
  for (const p of list) {
    let slug = p.slug ?? slugify(p.name);
    // never let two playlists share a URL
    let n = 2;
    const base = slug;
    while (used.has(slug)) slug = `${base}-${n++}`;
    used.add(slug);
    if (p.slug !== slug) {
      p.slug = slug;
      changed = true;
    }
  }
  if (changed) {
    try {
      writeJSONStrict(PLAYLISTS_KEY, list);
    } catch {
      /* quota — slugs are re-derived next read */
    }
  }
  return list;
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
const publicSyncRequests = new Map<string, Promise<boolean>>();

function cancelScheduledPublicSync(slug: string): void {
  const timer = syncTimers.get(slug);
  if (timer) clearTimeout(timer);
  syncTimers.delete(slug);
}

/** Serialize writes per public slug and always read the latest local snapshot. */
function writeLatestPublicSnapshot(slug: string, playlistId: string): Promise<boolean> {
  const previous = publicSyncRequests.get(slug) ?? Promise.resolve(true);
  const request = previous
    .catch(() => false)
    .then(async () => {
      const latest = getLocalPlaylist(playlistId);
      if (latest?.visibility !== 'public' || latest.slug !== slug || !latest.editorKey) return false;
      return updatePublicPlaylist(slug, latest.editorKey, latest.name, latest.tracks);
    })
    .catch(() => false);
  publicSyncRequests.set(slug, request);
  void request.then(() => {
    if (publicSyncRequests.get(slug) === request) publicSyncRequests.delete(slug);
  });
  return request;
}

/** Keep a pending edit from racing a private/delete request and resurrecting a link. */
function deletePublicSnapshot(slug: string, editorKey: string): Promise<boolean> {
  const previous = publicSyncRequests.get(slug) ?? Promise.resolve(true);
  const request = previous
    .catch(() => false)
    .then(() => deletePublicPlaylist(slug, editorKey))
    .catch(() => false);
  publicSyncRequests.set(slug, request);
  void request.then(() => {
    if (publicSyncRequests.get(slug) === request) publicSyncRequests.delete(slug);
  });
  return request;
}

function schedulePublicSync(p: LocalPlaylist): void {
  if (p.visibility !== 'public' || !p.slug || !p.editorKey) return;
  const slug = p.slug;
  cancelScheduledPublicSync(slug);
  syncTimers.set(
    slug,
    setTimeout(() => {
      syncTimers.delete(slug);
      void writeLatestPublicSnapshot(slug, p.id);
    }, 1200),
  );
}

/** Push a public playlist's newest local state now and report whether it stuck. */
export function syncPublicPlaylistNow(id: string): Promise<boolean> {
  const playlist = getLocalPlaylist(id);
  if (playlist?.visibility !== 'public' || !playlist.slug || !playlist.editorKey) return Promise.resolve(false);
  cancelScheduledPublicSync(playlist.slug);
  return writeLatestPublicSnapshot(playlist.slug, playlist.id);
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
    cancelScheduledPublicSync(target.slug);
    await deletePublicSnapshot(target.slug, target.editorKey);
  }
  target.visibility = 'private';
  delete target.slug;
  delete target.editorKey;
  delete target.publishedAt;
  target.updatedAt = Date.now();
  return savePlaylists(list);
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
    cancelScheduledPublicSync(target.slug);
    void deletePublicSnapshot(target.slug, target.editorKey);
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
/**
 * Set a playlist's order to an explicit list of track ids.
 *
 * Dragging used to be "move index `from` to index `to`, write, re-read", so
 * every pointermove that changed the target rewrote localStorage and re-ran
 * the whole library-change fan-out — the row under your finger jumped while
 * the list was being saved. The drag now keeps its own working copy and this
 * writes the final order once, on release.
 */
export function setLocalPlaylistOrder(id: string, trackIds: number[]): boolean {
  const list = getLocalPlaylists();
  const target = list.find((p) => p.id === id);
  if (!target) return false;
  const byId = new Map(target.tracks.map((t) => [t.id, t]));
  const next = trackIds.map((tid) => byId.get(tid)).filter((t): t is SCTrack => !!t);
  // a partial order would silently drop tracks: refuse rather than lose them
  if (next.length !== target.tracks.length) return false;
  if (next.every((t, i) => t.id === target.tracks[i].id)) return false;
  target.tracks = next;
  target.updatedAt = Date.now();
  const ok = savePlaylists(list);
  if (ok) schedulePublicSync(target);
  return ok;
}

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

/**
 * Make a playlist's tracks look exactly like ones added by hand.
 *
 * A pasted raw list only carries an id, a title and (often) no artwork, no
 * artist page and no permalink — so its rows had no icon, the artist name did
 * not go anywhere and the song title was plain text. Anything short of a real
 * track is looked up in one batch and merged in, keeping the pasted order.
 * Fire-and-forget: the playlist is usable immediately and improves in place.
 */
export async function hydrateLocalPlaylist(id: string): Promise<void> {
  const list = getLocalPlaylists();
  const target = list.find((p) => p.id === id);
  if (!target || target.tracks.length === 0) return;
  const thin = target.tracks.filter((t) => !t.artwork_url || !t.user?.permalink);
  if (thin.length === 0) return;
  const ids = thin.map((t) => t.id).filter((n) => Number.isFinite(n) && n > 0);
  const fetched = ids.length ? await getTracksByIds(ids).catch(() => []) : [];
  const byId = new Map(fetched.map((t) => [t.id, t]));
  // a pasted permalink has no id yet: resolve it, exactly like a paste does
  for (const t of thin) {
    if (t.id > 0 || !t.permalink_url) continue;
    const resolved = await resolveUrl(t.permalink_url).catch(() => null);
    if (resolved && resolved.kind === 'track') byId.set(t.id, resolved.track);
  }
  if (byId.size === 0) return;
  // re-read: another edit may have landed while the fetch was in flight
  const fresh = getLocalPlaylists();
  const pl = fresh.find((p) => p.id === id);
  if (!pl) return;
  let changed = false;
  pl.tracks = pl.tracks.map((track) => {
    const better = byId.get(track.id);
    if (!better) return track;
    changed = true;
    return {
      ...better,
      // the pasted order and real labels win where they were actual data
      title: track.title && !/^Track \d+$/i.test(track.title) ? track.title : better.title,
      duration: track.duration > 0 ? track.duration : better.duration,
    };
  });
  if (!changed) return;
  pl.updatedAt = Date.now();
  if (savePlaylists(fresh)) {
    emitChange();
    schedulePublicSync(pl);
  }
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

/** Forget one track from the history. It can come back if you play it again. */
export function removeRecentlyPlayed(trackId: number): void {
  const rest = getRecentlyPlayed().filter((t) => t.id !== trackId);
  try {
    writeJSONStrict(RECENT_KEY, rest);
  } catch {
    /* quota — nothing to do, the list is only history */
  }
  emitChange();
}

/** Empty the whole history — the account's own list on this device. */
export function clearRecentlyPlayed(): void {
  try {
    writeJSONStrict(RECENT_KEY, []);
  } catch {
    /* ignore */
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
  /**
   * The track itself.
   *
   * A JACo's upload has a negative id that SoundCloud has never heard of, so
   * looking it up by id after a refresh silently failed and the bar came back
   * empty — the "it doesn't remember what I was listening to" bug. Keeping the
   * slimmed track with the entry means any song, ours or theirs, comes back.
   */
  track?: SCTrack;
}

export function getResumeEntry(): ResumeEntry | null {
  const entry = readJSON<ResumeEntry | null>(RESUME_KEY, null);
  if (!entry || typeof entry.trackId !== 'number' || !Number.isFinite(entry.position)) return null;
  if (entry.track && typeof entry.track.id !== 'number') delete entry.track;
  return entry;
}

export function saveResumeEntry(trackId: number, position: number, duration: number, track?: SCTrack | null): void {
  if (!Number.isFinite(trackId) || !Number.isFinite(position)) return;
  const entry: ResumeEntry = { trackId, position, duration, updatedAt: Date.now() };
  const source = track ?? null;
  if (source && source.id === trackId) entry.track = slimForStorage(source);
  else {
    // keep whatever we already stored for this track (the caller may not have it)
    const prev = readJSON<ResumeEntry | null>(RESUME_KEY, null);
    if (prev?.trackId === trackId && prev.track) entry.track = prev.track;
  }
  writeJSON(RESUME_KEY, entry);
}

export function clearResumeEntry(): void {
  removeKey(RESUME_KEY);
}

/* -------------------------------------------------------------------------- */
/* Unblocks — which copy a song fell back to, and when                       */
/* -------------------------------------------------------------------------- */

const UP_NEXT_KEY = 'up_next';

/**
 * An unblocked copy the player switched to *for a song*, and when.
 *
 * Remembers the fact but never acts on it silently: the next time that song is
 * played the original is tried first again. The old behaviour — always playing
 * the fallback afterwards — made a working song permanently play someone else's
 * upload, with no way back.
 */
const UNBLOCK_AT_KEY = 'unblock_switched';

export function noteUnblockSwitch(trackId: number): void {
  if (!Number.isFinite(trackId)) return;
  const map = readJSON<Record<string, number>>(UNBLOCK_AT_KEY, {});
  map[String(trackId)] = Date.now();
  const entries = Object.entries(map).sort((a, b) => b[1] - a[1]).slice(0, 200);
  try {
    writeJSONStrict(UNBLOCK_AT_KEY, Object.fromEntries(entries));
  } catch {
    /* best effort */
  }
}

export function unblockSwitchedAt(trackId: number): number | null {
  const map = readJSON<Record<string, number>>(UNBLOCK_AT_KEY, {});
  const value = map[String(trackId)];
  return typeof value === 'number' && value > 0 ? value : null;
}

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

/* ------------------------------ Most played ------------------------------ */
/*
 * A play only counts when you have actually listened to three quarters of the
 * track, and it is measured by *listened seconds*, not by where the playhead
 * happens to sit. That means dragging the timeline to the end does nothing —
 * you can only accumulate listening time by playing.
 *
 * The counter is deliberately simple and honest: each qualifying play adds one.
 * "Most played" is then a plain sort on that count.
 */

const PLAYS_KEY = 'play_counts';

export interface PlayCount {
  track: SCTrack;
  count: number;
  lastAt: number;
}

export function getPlayCounts(): Record<string, { count: number; lastAt: number; track: SCTrack }> {
  const raw = readJSON<Record<string, { count: number; lastAt: number; track: SCTrack }>>(PLAYS_KEY, {});
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, { count: number; lastAt: number; track: SCTrack }> = {};
  for (const [id, entry] of Object.entries(raw)) {
    if (entry && typeof entry.count === 'number' && entry.track && typeof entry.track.id === 'number') {
      out[id] = entry;
    }
  }
  return out;
}

/** Add one qualifying play. Returns the new count for that track. */
export function recordQualifiedPlay(track: SCTrack): number {
  if (!track || typeof track.id !== 'number') return 0;
  const all = getPlayCounts();
  const key = String(track.id);
  const prev = all[key];
  const next = {
    count: (prev?.count ?? 0) + 1,
    lastAt: Date.now(),
    track: slimForStorage(track),
  };
  all[key] = next;
  // keep the table small: the 500 most recent tracks
  const entries = Object.entries(all).sort((a, b) => b[1].lastAt - a[1].lastAt).slice(0, 500);
  try {
    writeJSONStrict(PLAYS_KEY, Object.fromEntries(entries));
  } catch {
    /* quota — counting is best-effort */
  }
  emitChange();
  return next.count;
}

/**
 * Take one track off the play-count table.
 *
 * Removing a row is not editing history: it forgets the count, so the track
 * leaves Most played until you listen to it again, and the site-wide play total
 * drops by the plays it was carrying.
 */
export function forgetPlayCount(trackId: number): void {
  const all = getPlayCounts();
  delete all[String(trackId)];
  try {
    writeJSONStrict(PLAYS_KEY, all);
  } catch {
    /* ignore */
  }
  emitChange();
}

/** Every track you have ever played, most played first. */
export function getMostPlayed(): PlayCount[] {
  return Object.values(getPlayCounts())
    .map((e) => ({ track: e.track, count: e.count, lastAt: e.lastAt }))
    .filter((e) => e.count > 0)
    .sort((a, b) => b.count - a.count || b.lastAt - a.lastAt);
}

/** Total qualifying plays across everything. */
export function totalQualifiedPlays(): number {
  return Object.values(getPlayCounts()).reduce((n, e) => n + e.count, 0);
}
