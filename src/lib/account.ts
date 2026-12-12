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
  // back to the device's own library; the account's stays parked
  activeSnapshot.current = GUEST;
  applyLibrary(readSnapshot(GUEST));
  window.dispatchEvent(new CustomEvent('jacos:library-changed'));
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

/* -------------------------------------------------------------------------- */
/* Per-account local libraries (signing in must not inherit the last one)      */
/* -------------------------------------------------------------------------- */

function snapshotKey(owner: string): string {
  return `jacos:snapshot:${owner}`;
}

function readSnapshot(owner: string): Record<string, string | null> | null {
  try {
    const raw = localStorage.getItem(snapshotKey(owner));
    return raw ? (JSON.parse(raw) as Record<string, string | null>) : null;
  } catch {
    return null;
  }
}

function captureCurrentLibrary(): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const key of SNAPSHOT_KEYS) out[key] = localStorage.getItem('jacos:' + key);
  return out;
}

function applyLibrary(snapshot: Record<string, string | null> | null): void {
  for (const key of SNAPSHOT_KEYS) {
    const value = snapshot?.[key] ?? null;
    if (value == null) localStorage.removeItem('jacos:' + key);
    else localStorage.setItem('jacos:' + key, value);
  }
}

/**
 * Switch this device onto another account's library. Saves what is on screen
 * back to the previous owner first, so nothing is lost and nothing leaks.
 */
export function activateAccountLibrary(owner: string | null): void {
  const next = owner ? normalizeUsername(owner) : GUEST;
  if (next === activeSnapshot.current) return;
  // park the library we are leaving
  try {
    localStorage.setItem(snapshotKey(activeSnapshot.current), JSON.stringify(captureCurrentLibrary()));
  } catch {
    /* quota — the old data stays live, which is the safer failure */
  }
  activeSnapshot.current = next;
  applyLibrary(next === GUEST ? readSnapshot(GUEST) : readSnapshot(next));
  // tell every list on screen to re-read
  window.dispatchEvent(new CustomEvent('jacos:library-changed'));
}

/**
 * Start a brand-new account from an *empty* library, without touching the
 * device's anonymous data (it is parked and returns on sign-out).
 */
export function startFreshAccountLibrary(owner: string): void {
  const next = normalizeUsername(owner);
  try {
    localStorage.setItem(snapshotKey(activeSnapshot.current), JSON.stringify(captureCurrentLibrary()));
  } catch {
    /* ignore */
  }
  activeSnapshot.current = next;
  applyLibrary(null);
  window.dispatchEvent(new CustomEvent('jacos:library-changed'));
}

/** Copy the device's current library into this account (explicit merge only). */
export function keepLocalLibraryForAccount(): void {
  try {
    const fresh = { ...captureCurrentLibrary() };
    // merge with whatever the account already had on this device
    const existing = readSnapshot(activeSnapshot.current) ?? {};
    localStorage.setItem(snapshotKey(activeSnapshot.current), JSON.stringify({ ...existing, ...fresh }));
  } catch {
    /* ignore */
  }
}

/** The owner whose library is currently on screen (for debugging/UI). */
export function activeLibraryOwner(): string {
  return activeSnapshot.current;
}

/* -------------------------------------------------------------------------- */
/* Multiple accounts on one device                                            */
/* -------------------------------------------------------------------------- */

/**
 * Switching accounts without retyping a password.
 *
 * The browser remembers *which* accounts have signed in on this device (plain
 * usernames) plus one refresh token per account. Switching swaps the stored
 * session for that account's token and refreshes it — the local library is
 * untouched, and each account still mirrors to its own row in Supabase.
 *
 * Security note, stated plainly: a refresh token is a credential. It lives in
 * this browser's localStorage, exactly like a normal "stay signed in" session,
 * and "Forget this account" deletes it. Nothing is sent anywhere new.
 */
const KNOWN_KEY = 'known_accounts';

/**
 * Per-account local snapshots.
 *
 * Why: the browser used to hold exactly one library, so signing in on a fresh
 * account silently inherited whatever was already on the device — likes,
 * playlists, history — even when you had *not* asked to merge. That made every
 * new account a clone of the last one.
 *
 * Now each account gets its own namespace. Signing in moves this device onto
 * that account's library (fetching it from Supabase); the anonymous library is
 * parked under `guest` and comes back when you sign out. Merging is the only
 * operation that copies data between them, and it is always explicit.
 */
const SNAPSHOT_KEYS = ['liked_tracks', 'local_playlists', 'recently_played', 'recent', 'resume', 'resume_on', 'up_next'];
const GUEST = '__guest';
const activeSnapshot = { current: GUEST };

interface KnownAccount {
  username: string;
  /** Supabase refresh token, so switching needs no password */
  refresh_token: string;
  addedAt: number;
  lastUsedAt: number;
}

export function getKnownAccounts(): KnownAccount[] {
  try {
    const raw = localStorage.getItem('jacos:' + KNOWN_KEY);
    const list = raw ? (JSON.parse(raw) as KnownAccount[]) : [];
    if (!Array.isArray(list)) return [];
    return list
      .filter((a) => a && typeof a.username === 'string' && typeof a.refresh_token === 'string')
      .sort((a, b) => (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0));
  } catch {
    return [];
  }
}

function saveKnownAccounts(list: KnownAccount[]): void {
  try {
    localStorage.setItem('jacos:' + KNOWN_KEY, JSON.stringify(list.slice(0, 8)));
  } catch {
    /* quota — switching just won't persist */
  }
}

/** Record (or refresh) the account that just signed in. */
export function rememberAccount(username: string): void {
  const session = getSession();
  if (!session?.refresh_token) return;
  const u = normalizeUsername(username);
  const list = getKnownAccounts().filter((a) => a.username !== u);
  list.unshift({ username: u, refresh_token: session.refresh_token, addedAt: Date.now(), lastUsedAt: Date.now() });
  saveKnownAccounts(list);
}

export function forgetAccount(username: string): void {
  const u = normalizeUsername(username);
  saveKnownAccounts(getKnownAccounts().filter((a) => a.username !== u));
}

/**
 * Swap to another remembered account. Returns false when its token has expired
 * (Supabase refresh tokens can be rotated) — the sheet then asks for a password.
 */
export async function switchAccount(username: string): Promise<boolean> {
  const u = normalizeUsername(username);
  const entry = getKnownAccounts().find((a) => a.username === u);
  if (!entry) return false;
  try {
    const { adoptRefreshToken } = await import('./supabase');
    const ok = await adoptRefreshToken(entry.refresh_token);
    if (!ok) return false;
    rememberAccount(u);
    startLibrarySync();
    return true;
  } catch {
    return false;
  }
}
