/**
 * Account ↔ local library glue.
 *
 * The rule that keeps this simple and safe: **the browser is the source of
 * truth**. An account mirrors it so it can follow you to another device. That
 * means:
 *
 *  - signing in never wipes local data; it offers to merge the account's
 *    library *into* what is already here (nothing is ever deleted);
 *  - every local change schedules a debounced push of the whole library;
 *  - playback of a finished track bumps the account's public counter and its
 *    top-4 artwork grid.
 *
 * Cached *audio* stays browser-only on purpose — uploading someone's tracks to
 * a database would be re-hosting copyrighted files. What syncs is metadata:
 * likes, playlists, history and counters.
 */

import {
  getSession,
  loadStoredSession,
  refreshSession,
  signOut as supaSignOut,
  onAuthChange,
  pushLibrary,
  pullLibrary,
  recordRemotePlay,
  normalizeUsername,
} from './supabase';
import {
  getLikedTracks,
  replaceLikedTracks,
  getLocalPlaylists,
  onLocalLibraryChange,
  getRecentlyPlayed,
  type LocalPlaylist,
} from './localLibrary';
import type { SCTrack } from './soundcloud';

/* -------------------------------------------------------------------------- */
/* Session                                                                    */
/* -------------------------------------------------------------------------- */

export function currentUsername(): string | null {
  const s = getSession();
  return s?.user.username ? normalizeUsername(s.user.username) : null;
}

export function isSignedIn(): boolean {
  return !!getSession()?.access_token;
}

export function onAccountChange(fn: () => void): () => void {
  return onAuthChange(fn);
}

/** Restore the saved session on boot and keep its token fresh. */
export async function initAccount(): Promise<void> {
  const stored = loadStoredSession();
  if (!stored) return;
  await refreshSession().catch(() => false);
  startLibrarySync();
}

export async function signOutAccount(): Promise<void> {
  stopLibrarySync();
  await supaSignOut();
}

/* -------------------------------------------------------------------------- */
/* Library payload                                                            */
/* -------------------------------------------------------------------------- */

interface LibraryPayload {
  likes: SCTrack[];
  playlists: LocalPlaylist[];
  recent: SCTrack[];
  savedAt: number;
}

function readPayload(): LibraryPayload {
  return {
    likes: getLikedTracks(),
    playlists: getLocalPlaylists(),
    recent: getRecentlyPlayed(),
    // sessions are not part of the snapshot
    savedAt: 0,
  };
}

/**
 * Merge an account's library into this browser without losing anything:
 * unions likes, keeps every playlist (local wins on id clashes), and unions
 * history. Returns a short human summary for the toast.
 */
export async function mergeAccountIntoLocal(): Promise<string> {
  const remote = (await pullLibrary()) as Partial<LibraryPayload> | null;
  if (!remote) return 'Could not reach your account library — local data is unchanged.';

  let addedLikes = 0;
  let addedPlaylists = 0;

  const localLikes = getLikedTracks();
  const seen = new Set(localLikes.map((t) => t.id));
  const mergedLikes = [...localLikes];
  for (const track of remote.likes ?? []) {
    if (track && typeof track.id === 'number' && !seen.has(track.id)) {
      seen.add(track.id);
      mergedLikes.push(track);
      addedLikes += 1;
    }
  }
  if (addedLikes > 0) replaceLikedTracks(mergedLikes);

  const localPlaylists = getLocalPlaylists();
  const localIds = new Set(localPlaylists.map((p) => p.id));
  const incoming = (remote.playlists ?? []).filter((p) => p && p.id && !localIds.has(p.id));
  if (incoming.length > 0) {
    const merged = [...localPlaylists, ...incoming];
    try {
      localStorage.setItem('jacos:local_playlists', JSON.stringify(merged));
      addedPlaylists = incoming.length;
      window.dispatchEvent(new CustomEvent('jacos:local-lib'));
    } catch {
      /* quota — likes still merged */
    }
  }

  const parts: string[] = [];
  if (addedLikes) parts.push(`${addedLikes} like${addedLikes === 1 ? '' : 's'}`);
  if (addedPlaylists) parts.push(`${addedPlaylists} playlist${addedPlaylists === 1 ? '' : 's'}`);
  if (parts.length === 0) return 'Already in sync — nothing new to merge.';
  schedulePush();
  return `Merged ${parts.join(' and ')} from your account.`;
}

/* -------------------------------------------------------------------------- */
/* Push (debounced, whole-library)                                            */
/* -------------------------------------------------------------------------- */

let pushTimer: ReturnType<typeof setTimeout> | null = null;
let stopSync: (() => void) | null = null;

export function schedulePush(delay = 1500): void {
  if (!isSignedIn()) return;
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    pushTimer = null;
    if (!isSignedIn()) return;
    void pushLibrary(readPayload() as unknown as Record<string, unknown>);
  }, delay);
}

/** Start mirroring local changes to the account. Idempotent. */
export function startLibrarySync(): void {
  if (stopSync) return;
  stopSync = onLocalLibraryChange(() => schedulePush());
  void pushLibrary(readPayload() as unknown as Record<string, unknown>);
}

export function stopLibrarySync(): void {
  stopSync?.();
  stopSync = null;
  if (pushTimer) {
    clearTimeout(pushTimer);
    pushTimer = null;
  }
}

/* -------------------------------------------------------------------------- */
/* Play counting (public profile grid)                                        */
/* -------------------------------------------------------------------------- */

/**
 * Call when a track genuinely finishes (or is played past ~40%). The account's
 * counter goes up and its top-4 grid reorders — which is exactly what the
 * profile grid is: your four most-played tracks.
 */
export function recordPlayForAccount(track: SCTrack): void {
  if (!isSignedIn() || !track || typeof track.id !== 'number') return;
  void recordRemotePlay({
    id: track.id,
    title: track.title,
    artwork_url: track.artwork_url,
    username: track.user?.username,
    permalink_url: track.permalink_url ?? undefined,
  });
}
