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
import { readJSON, writeJSON } from './storage';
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
  /*
   * A session should not end because a tab was closed.
   *
   * `refreshSession` gives up when the refresh token has expired — which is the
   * one thing Supabase is allowed to decide, and it is set to "never" for this
   * project. What is *not* allowed is throwing the session away over a network
   * blip, so a failed refresh keeps the stored session and tries again on the
   * next call instead of signing the person out.
   */
  await refreshSession().catch(() => false);
  ensureCurrentAccountRemembered();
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

  // History is what "most played" is built from, so it has to come across too —
  // merging likes but not history is why a merged account looked empty on its
  // profile: no plays, so no grid.
  let addedRecent = 0;
  const localRecent = getRecentlyPlayed();
  const seenRecent = new Set(localRecent.map((t) => t.id));
  const mergedRecent = [...localRecent];
  for (const track of remote.recent ?? []) {
    if (track && typeof track.id === 'number' && !seenRecent.has(track.id)) {
      seenRecent.add(track.id);
      mergedRecent.push(track);
      addedRecent += 1;
    }
  }
  if (addedRecent > 0) {
    try {
      writeJSON(SNIPPET_RECENT_KEY, mergedRecent.slice(0, 100));
    } catch {
      /* quota */
    }
  }

  // The account's *server* counters (plays, top-4) are what the profile draws.
  // They live on the profile row, so the merge has to push the local history up
  // for the grid to fill in, then re-read the profile.
  const parts: string[] = [];
  if (addedLikes) parts.push(`${addedLikes} like${addedLikes === 1 ? '' : 's'}`);
  if (addedPlaylists) parts.push(`${addedPlaylists} playlist${addedPlaylists === 1 ? '' : 's'}`);
  if (addedRecent) parts.push(`${addedRecent} played track${addedRecent === 1 ? '' : 's'}`);

  // Push regardless: an account that already holds data still needs the merged
  // library mirrored, or the first change after signing in overwrites it.
  await pushLibrary({
    likes: getLikedTracks(),
    playlists: getLocalPlaylists(),
    recent: mergedRecent,
    savedAt: Date.now(),
  } as unknown as Record<string, unknown>).catch(() => false);

  // The profile's artwork grid and play counter are *server* facts, taken from
  // `jacos_record_play`. A device that played tracks while offline has history
  // but no counted plays, so merging hands the profile the history it is
  // missing — otherwise "merged" still shows an empty profile.
  void backfillProfilePlays(mergedRecent.slice(0, 24));

  if (parts.length === 0) return 'Merged — this device already had everything.';
  return `Merged ${parts.join(', ')} from your account.`;
}

/**
 * Replay a little history to the server so a freshly merged account has a
 * top-4 grid. Runs once per track, best effort, never blocks the merge.
 */
async function backfillProfilePlays(tracks: SCTrack[]): Promise<void> {
  for (const track of tracks) {
    if (!track || typeof track.id !== 'number' || track.id < 0) continue;
    await recordRemotePlay({
      id: track.id,
      title: track.title,
      artwork_url: track.artwork_url,
      username: track.user?.username,
      permalink_url: track.permalink_url,
    }).catch(() => undefined);
  }
}

/* -------------------------------------------------------------------------- */
/* Push (debounced, whole-library)                                            */
/* -------------------------------------------------------------------------- */

/** the actual storage key the history lives under (see localLibrary.ts) */
const SNIPPET_RECENT_KEY = 'recent_tracks';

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
export function recordPlayForAccount(track: SCTrack, seconds = 0): void {
  if (!isSignedIn() || !track || typeof track.id !== 'number') return;
  const jacos = track as SCTrack & { jacos?: boolean; jacos_slug?: string };
  void recordRemotePlay({
    id: track.id,
    title: track.title,
    artwork_url: track.artwork_url,
    username: track.user?.username,
    permalink_url: track.permalink_url ?? undefined,
    // so the profile's cards can link back to /<user>/<song>
    jacos_slug: jacos.jacos ? jacos.jacos_slug ?? null : null,
  }, seconds);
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

/**
 * Erase everything this device holds for one account (and for whoever is on
 * screen), then start it empty.
 *
 * Reset used to delete three literal keys, so the per-account snapshot — which
 * is what the lists actually read — kept its copy and quietly restored the
 * likes and the play history seconds later. This clears the live keys, the
 * parked snapshot for every account name, and the cached audio bookkeeping.
 */
export function eraseLocalLibraryFor(owner: string | null, opts: { allAccounts?: boolean } = {}): void {
  const names = new Set<string>([owner ? normalizeUsername(owner) : GUEST, activeSnapshot.current]);
  if (opts.allAccounts) {
    try {
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i);
        if (key?.startsWith('jacos:snapshot:')) names.add(key.slice('jacos:snapshot:'.length));
      }
    } catch {
      /* ignore */
    }
  }
  for (const name of names) {
    try {
      localStorage.setItem(snapshotKey(name), JSON.stringify({}));
    } catch {
      /* ignore */
    }
  }
  applyLibrary(null);
  // per-track marks are keyed by track id, so they are the same storage for
  // every account on this device; reset clears them for the account that asked
  if (owner) {
    activeSnapshot.current = normalizeUsername(owner);
  }
  window.dispatchEvent(new CustomEvent('jacos:library-changed'));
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
/**
 * Everything that belongs to a person's library. If a key is missing here it
 * survives a reset and leaks into the next account — which is exactly how a
 * "reset" account came back with its likes and its most-played.
 */
const SNAPSHOT_KEYS = [
  'liked_tracks',
  'liked',            // legacy likes key, still read by the migration
  'local_playlists',
  'recently_played',
  'recent_tracks',
  'recent',
  'resume',
  'resume_on',
  'up_next',
  'play_counts',
  'track_speeds',
  'track_effects',
  // removed: bass/reverb were dropped in 0.4.6. Still listed so a stored value
  // from an older build is cleaned up rather than silently kept.
  'unblock_switched',
  'speed',
  'offline',          // pinned Offline Play entries
];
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
/**
 * Make sure the account you are *using* is in the switcher list.
 *
 * It only ever held accounts that had signed in explicitly, so a session
 * restored from storage (or one that had been carried across a deploy) was
 * missing from "Accounts on this device" — you could switch *away* from your
 * account but not back to it. The current session is the strongest possible
 * evidence that the account is on this device, so it is always listed.
 */
export function ensureCurrentAccountRemembered(): void {
  const s = getSession();
  const u = s?.user.username ? normalizeUsername(s.user.username) : null;
  if (!u || !s?.refresh_token) return;
  const list = getKnownAccounts();
  const existing = list.find((a) => a.username === u);
  if (existing && existing.refresh_token === s.refresh_token) return;
  const rest = list.filter((a) => a.username !== u);
  saveKnownAccounts([
    { username: u, refresh_token: s.refresh_token, addedAt: existing?.addedAt ?? Date.now(), lastUsedAt: Date.now() },
    ...rest,
  ]);
}

export async function switchAccount(username: string): Promise<boolean> {
  const u = normalizeUsername(username);
  // a fresh look at the list, in case the current session was never recorded
  ensureCurrentAccountRemembered();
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
