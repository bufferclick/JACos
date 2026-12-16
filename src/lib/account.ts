/**
 * Account ↔ local library glue.
 *
 * Supabase is the durable source of truth. Likes, playlists, recent history and
 * per-track play counts exist in browser memory only, never in localStorage.
 * A signed-in mutation is sent back to the account; a guest's temporary view
 * disappears on reload and is never uploaded unless the person signs in.
 *
 * Cached *audio* and device-only preferences remain browser-local by design —
 * uploading music would re-host copyrighted files. Account-library metadata is
 * the only state managed here.
 */

import {
  getSession,
  loadStoredSession,
  refreshSession,
  signOut as supaSignOut,
  onAuthChange,
  pushLibrary,
  importPlayCounts,
  pullLibrary,
  recordRemotePlay,
  normalizeUsername,
} from './supabase';
import {
  getLikedTracks,
  replaceLikedTracks,
  getLocalPlaylists,
  replaceLocalPlaylists,
  onAccountLibraryChange,
  getRecentlyPlayed,
  replaceRecentlyPlayed,
  getPlayCounts,
  replacePlayCounts,
  applyAccountPlayCount,
  getLibrarySnapshot,
  replaceLibrarySnapshot,
  clearLibraryMemory,
  type LocalPlaylist,
  type PlayCount,
} from './localLibrary';
import type { SCTrack } from './soundcloud';
import { toast } from './toast';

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

/** True when this page has account-library edits not yet confirmed by Supabase. */
export function hasUnsavedLibraryChanges(): boolean {
  return accountLibraryDirty;
}

export function onAccountChange(fn: () => void): () => void {
  return onAuthChange(fn);
}

/** Restore the saved session and keep account-library changes memory-only until Supabase responds. */
export async function initAccount(): Promise<void> {
  const stored = loadStoredSession();
  const legacy = consumeLegacyLibrary(stored?.user.username ?? null);

  if (!stored) {
    currentLibraryOwner = GUEST;
    replaceLibrarySnapshot(legacy?.owner === GUEST ? legacy.library : null);
    return;
  }

  const initialOwner = stored.user.username ? normalizeUsername(stored.user.username) : null;
  currentLibraryOwner = initialOwner ?? GUEST;
  if (initialOwner && legacy?.owner === initialOwner) replaceLibrarySnapshot(legacy.library);
  else clearLibraryMemory();

  // Listen before refreshing or hydrating so a fast user action is not lost.
  // Sync attempts are held until this account's initial load/merge completes.
  bindLibrarySyncAccount(stored.user.id);
  initialAccountLoadId = stored.user.id;
  startLibrarySync({ deferInitialSync: true });

  /*
   * A session should not end because a tab was closed. A network blip during
   * token refresh is not a reason to discard a valid saved session.
   */
  await refreshSession().catch(() => false);
  const refreshedAccountId = getSession()?.user.id ?? null;
  if (refreshedAccountId && refreshedAccountId !== stored.user.id) {
    // A password sign-in or account switch won the race with boot refresh. Its
    // own path now owns hydration; the stale boot request must not apply an old
    // account snapshot to that newly selected account.
    if (initialAccountLoadId === stored.user.id) initialAccountLoadId = null;
    return;
  }
  ensureCurrentAccountRemembered();

  const owner = currentUsername();
  const accountId = getSession()?.user.id ?? null;
  if (!owner || !accountId) {
    initialAccountLoadId = null;
    stopLibrarySync();
    bindLibrarySyncAccount(null);
    currentLibraryOwner = GUEST;
    clearLibraryMemory();
    return;
  }
  if (owner !== initialOwner) {
    currentLibraryOwner = owner;
    clearLibraryMemory();
  } else {
    currentLibraryOwner = owner;
  }

  // Matching legacy data is migrated once. Unowned guest data is never silently
  // attached to a restored account; the account row wins on normal startup.
  let summary = 'Could not reach your account library — the in-memory view is unchanged.';
  try {
    summary = legacy?.owner === owner
      ? await mergeAccountIntoLocal({ importPlayCounts: true })
      : await hydrateAccountLibrary();
  } catch (error) {
    console.error('[jacos] initial account-library load failed', error);
  } finally {
    if (initialAccountLoadId === accountId) initialAccountLoadId = null;
  }
  if (summary.startsWith('Could not reach your account library')) {
    toast('Could not reach Supabase. Your account library is only in memory and will retry while this page stays open.');
  }
  if (pendingAccountMergeId === accountId || accountLibraryDirty) schedulePush(0);
  else schedulePush(5000);
}

export async function signOutAccount(): Promise<void> {
  stopLibrarySync();
  await supaSignOut();
  currentLibraryOwner = GUEST;
  clearLibraryMemory();
  clearLegacyLibraryStorage();
  announceLibraryChanged();
}

/* -------------------------------------------------------------------------- */
/* Library payload                                                            */
/* -------------------------------------------------------------------------- */

interface LibraryPayload {
  likes: SCTrack[];
  playlists: LocalPlaylist[];
  recent: SCTrack[];
  /** Full per-track counts; profile.top_tracks is only a four-card summary. */
  play_counts: Record<string, PlayCount>;
  savedAt: number;
}

/**
 * One-time merge used for an explicit sign-in or legacy migration. Normal
 * signed-in edits are written directly from the in-memory view, without first
 * merging a browser-persisted copy.
 */
let mergeInFlight: {
  accountId: string;
  mergeCurrentLibrary: boolean;
  importPlayCounts: boolean;
  request: Promise<string>;
} | null = null;
let suppressLibrarySync = false;
let accountLibraryDirty = false;
let pendingAccountMergeId: string | null = null;
let pendingPlayCountImportAccount: string | null = null;
let syncAccountId: string | null = null;
let initialAccountLoadId: string | null = null;
let libraryChangeRevision = 0;

/** Drop sync flags when the active Supabase identity changes. */
function bindLibrarySyncAccount(accountId: string | null): void {
  if (syncAccountId === accountId) return;
  syncAccountId = accountId;
  accountLibraryDirty = false;
  pendingAccountMergeId = null;
  pendingPlayCountImportAccount = null;
  libraryChangeRevision += 1;
  if (initialAccountLoadId && initialAccountLoadId !== accountId) initialAccountLoadId = null;
  if (pushTimer) {
    clearTimeout(pushTimer);
    pushTimer = null;
  }
}

function withLibrarySyncSuppressed<T>(action: () => T): T {
  const wasSuppressed = suppressLibrarySync;
  suppressLibrarySync = true;
  try {
    return action();
  } finally {
    suppressLibrarySync = wasSuppressed;
  }
}

async function hydrateAccountLibrary(): Promise<string> {
  const accountId = getSession()?.user.id;
  if (!accountId) return 'Sign in to load your account library.';
  bindLibrarySyncAccount(accountId);
  const revision = libraryChangeRevision;
  const remote = await pullLibrary();
  if (!remote) return 'Could not reach your account library — nothing was stored locally.';
  if (getSession()?.user.id !== accountId) return 'Account changed while loading — no library data was applied.';
  if (accountLibraryDirty || libraryChangeRevision !== revision) {
    pendingAccountMergeId = accountId;
    schedulePush(0);
    return 'Local changes are waiting to be merged with your account.';
  }
  suppressLibrarySync = true;
  try {
    replaceLibrarySnapshot(remote as Partial<LibraryPayload>);
    accountLibraryDirty = false;
  } finally {
    suppressLibrarySync = false;
  }
  return 'Loaded from your account.';
}

async function pushCurrentLibraryToAccount(): Promise<string> {
  const accountId = getSession()?.user.id;
  if (!accountId) return 'Sign in to sync your account library.';
  bindLibrarySyncAccount(accountId);
  const revision = libraryChangeRevision;
  const snapshot = getLibrarySnapshot();
  const pushed = await pushLibrary({ ...snapshot, savedAt: Date.now() });
  if (!pushed) return 'Could not reach your account library — these changes are only in memory, not saved.';
  if (getSession()?.user.id !== accountId) return 'Account changed while syncing — no status was applied.';
  if (libraryChangeRevision === revision) accountLibraryDirty = false;
  else {
    accountLibraryDirty = true;
    schedulePush(0);
  }
  return 'Saved to your account.';
}

export function mergeAccountIntoLocal(options: {
  mergeCurrentLibrary?: boolean;
  importPlayCounts?: boolean;
} = {}): Promise<string> {
  const accountId = getSession()?.user.id;
  if (!accountId) return Promise.resolve('Sign in to sync your account library.');
  bindLibrarySyncAccount(accountId);
  startLibrarySync({ deferInitialSync: true });
  pendingAccountMergeId = accountId;
  if (options.importPlayCounts) pendingPlayCountImportAccount = accountId;
  const shouldImportPlayCounts = pendingPlayCountImportAccount === accountId;
  const shouldMergeCurrentLibrary = options.mergeCurrentLibrary ?? (options.importPlayCounts === true);

  if (mergeInFlight?.accountId === accountId) {
    const needsAnotherMerge =
      (shouldMergeCurrentLibrary && !mergeInFlight.mergeCurrentLibrary)
      || (shouldImportPlayCounts && !mergeInFlight.importPlayCounts);
    if (needsAnotherMerge) {
      return mergeInFlight.request.then(() =>
        getSession()?.user.id === accountId
          ? mergeAccountIntoLocal({
              mergeCurrentLibrary: shouldMergeCurrentLibrary,
              importPlayCounts: shouldImportPlayCounts,
            })
          : 'Account changed while syncing — no library data was written.',
      );
    }
    return mergeInFlight.request;
  }

  const request = performAccountMerge(shouldMergeCurrentLibrary, shouldImportPlayCounts);
  const current = {
    accountId,
    mergeCurrentLibrary: shouldMergeCurrentLibrary,
    importPlayCounts: shouldImportPlayCounts,
    request,
  };
  mergeInFlight = current;
  const clear = () => {
    if (mergeInFlight === current) mergeInFlight = null;
  };
  void request.then((summary) => {
    clear();
    if (getSession()?.user.id === accountId && isSyncFailure(summary)) schedulePush(0);
  }, (error: unknown) => {
    clear();
    console.error('[jacos] explicit account-library merge failed', error);
    if (getSession()?.user.id === accountId) schedulePush(0);
  });
  return request;
}

async function performAccountMerge(mergeCurrentLibrary: boolean, importLocalPlayCounts: boolean): Promise<string> {
  const accountId = getSession()?.user.id;
  if (!accountId) return 'Sign in to sync your account library.';
  bindLibrarySyncAccount(accountId);

  const revisionBeforePull = libraryChangeRevision;
  const remote = (await pullLibrary()) as Partial<LibraryPayload> | null;
  if (!remote) return 'Could not reach your account library — local data is unchanged.';
  // An account switch can happen while the pull is in flight. Never apply one
  // account's library to the next account's device snapshot. Edits made while
  // waiting are merged into this write rather than overwritten by the pull.
  if (getSession()?.user.id !== accountId) return 'Account changed while syncing — no library data was written.';
  const mergeInMemoryLibrary = mergeCurrentLibrary
    || accountLibraryDirty
    || libraryChangeRevision !== revisionBeforePull;

  let addedLikes = 0;
  let addedPlaylists = 0;
  let updatedPlaylists = 0;

  const localLikes = mergeInMemoryLibrary ? getLikedTracks() : [];
  const seen = new Set(localLikes.map((t) => t.id));
  const mergedLikes = [...localLikes];
  const remoteLikes = Array.isArray(remote.likes) ? remote.likes : [];
  for (const track of remoteLikes) {
    if (track && typeof track.id === 'number' && !seen.has(track.id)) {
      seen.add(track.id);
      mergedLikes.push(track);
      addedLikes += 1;
    }
  }
  if (!mergeInMemoryLibrary || addedLikes > 0) {
    withLibrarySyncSuppressed(() => replaceLikedTracks(mergedLikes));
  }

  const localPlaylists = mergeInMemoryLibrary ? getLocalPlaylists() : [];
  const mergedPlaylists = [...localPlaylists];
  const playlistIndex = new Map(mergedPlaylists.map((playlist, index) => [playlist.id, index]));
  const remotePlaylists = Array.isArray(remote.playlists)
    ? remote.playlists.filter((playlist): playlist is LocalPlaylist =>
        !!playlist && typeof playlist.id === 'string' && Array.isArray(playlist.tracks),
      )
    : [];
  for (const incoming of remotePlaylists) {
    const index = playlistIndex.get(incoming.id);
    if (index === undefined) {
      playlistIndex.set(incoming.id, mergedPlaylists.length);
      mergedPlaylists.push(incoming);
      addedPlaylists += 1;
      continue;
    }
    const local = mergedPlaylists[index];
    const localUpdatedAt = Number.isFinite(local.updatedAt) ? local.updatedAt : 0;
    const remoteUpdatedAt = Number.isFinite(incoming.updatedAt) ? incoming.updatedAt : 0;
    // Preserve local edits unless the account copy is newer. This lets playlist
    // renames, added tracks, and reordered tracks travel to another device.
    if (remoteUpdatedAt > localUpdatedAt) {
      mergedPlaylists[index] = incoming;
      updatedPlaylists += 1;
    }
  }
  if (!mergeInMemoryLibrary || addedPlaylists > 0 || updatedPlaylists > 0) {
    withLibrarySyncSuppressed(() => replaceLocalPlaylists(mergedPlaylists));
  }

  // History is what "most played" is built from, so it has to come across too —
  // merging likes but not history is why a merged account looked empty on its
  // profile: no plays, so no grid.
  let addedRecent = 0;
  const localRecent = mergeInMemoryLibrary ? getRecentlyPlayed() : [];
  const seenRecent = new Set(localRecent.map((t) => t.id));
  const mergedRecent = [...localRecent];
  const remoteRecent = Array.isArray(remote.recent) ? remote.recent : [];
  for (const track of remoteRecent) {
    if (track && typeof track.id === 'number' && !seenRecent.has(track.id)) {
      seenRecent.add(track.id);
      mergedRecent.push(track);
      addedRecent += 1;
    }
  }
  if (!mergeInMemoryLibrary || addedRecent > 0) {
    withLibrarySyncSuppressed(() => replaceRecentlyPlayed(mergedRecent.slice(0, 100)));
  }

  // A guest or explicitly attributed legacy library may bring counts when the
  // user chooses to merge. For an already-owned account, the server is the
  // source of truth: never import a possibly stale in-memory account snapshot.
  const localPlayCounts = getPlayCounts();
  const importablePlayCounts = importLocalPlayCounts ? localPlayCounts : {};
  const mergedPlayCounts = mergePlayCounts(importablePlayCounts, remote.play_counts);
  const addedPlayCounts = Object.keys(mergedPlayCounts).filter((id) => !localPlayCounts[id]).length;
  if (stableJson(mergedPlayCounts) !== stableJson(localPlayCounts)) {
    replacePlayCounts(mergedPlayCounts);
  }

  const parts: string[] = [];
  if (addedLikes) parts.push(`${addedLikes} like${addedLikes === 1 ? '' : 's'}`);
  if (addedPlaylists) parts.push(`${addedPlaylists} new playlist${addedPlaylists === 1 ? '' : 's'}`);
  if (updatedPlaylists) parts.push(`${updatedPlaylists} updated playlist${updatedPlaylists === 1 ? '' : 's'}`);
  if (addedRecent) parts.push(`${addedRecent} played track${addedRecent === 1 ? '' : 's'}`);
  if (addedPlayCounts) parts.push(`${addedPlayCounts} most-played track${addedPlayCounts === 1 ? '' : 's'}`);

  // Re-read the live local state after the pull/merge. An edit made while the
  // network request was in flight is therefore included in this write.
  const revision = libraryChangeRevision;
  if (getSession()?.user.id !== accountId) return 'Account changed while syncing — no library data was written.';
  const pushed = await pushLibrary({ ...getLibrarySnapshot(), savedAt: Date.now() });
  if (!pushed) return 'Could not reach your account library — merged data is only in memory, not saved.';
  if (getSession()?.user.id !== accountId) return 'Account changed while syncing — no library data was written.';
  if (importLocalPlayCounts) {
    const countsPushed = await importPlayCounts(mergedPlayCounts as Record<string, unknown>);
    if (!countsPushed) return 'Could not reach your account library — play counts were not confirmed.';
    if (getSession()?.user.id !== accountId) return 'Account changed while syncing — no status was applied.';
    if (pendingPlayCountImportAccount === accountId) pendingPlayCountImportAccount = null;
  }
  if (getSession()?.user.id !== accountId) return 'Account changed while syncing — no status was applied.';
  if (pendingAccountMergeId === accountId && pendingPlayCountImportAccount !== accountId) pendingAccountMergeId = null;
  if (libraryChangeRevision === revision) accountLibraryDirty = false;
  else {
    accountLibraryDirty = true;
    schedulePush(0);
  }

  if (parts.length === 0) return 'Synced — this device already had everything.';
  return `Synced ${parts.join(', ')} from your account.`;
}

function mergePlayCounts(local: unknown, remote: unknown): Record<string, PlayCount> {
  const normalize = (value: unknown): Record<string, PlayCount> => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const result: Record<string, PlayCount> = {};
    for (const [key, candidate] of Object.entries(value as Record<string, unknown>)) {
      if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) continue;
      const entry = candidate as Partial<PlayCount>;
      const sourceTrack = entry.track as SCTrack | undefined;
      const trackId = Number(sourceTrack?.id ?? key);
      const count = Number(entry.count);
      if (!Number.isFinite(trackId) || !Number.isFinite(count) || count <= 0 || !sourceTrack) continue;
      const track = { ...sourceTrack, id: trackId } as SCTrack;
      result[String(trackId)] = {
        count: Math.floor(count),
        lastAt: Number.isFinite(Number(entry.lastAt)) ? Number(entry.lastAt) : 0,
        track,
      };
    }
    return result;
  };

  const left = normalize(local);
  const right = normalize(remote);
  const merged: Record<string, PlayCount> = {};
  for (const id of new Set([...Object.keys(left), ...Object.keys(right)])) {
    const a = left[id];
    const b = right[id];
    if (!a) {
      merged[id] = b;
      continue;
    }
    if (!b) {
      merged[id] = a;
      continue;
    }
    merged[id] = {
      count: Math.max(a.count, b.count),
      lastAt: Math.max(a.lastAt, b.lastAt),
      track: mergeTrackMetadata(a.track, b.track),
    };
  }
  return Object.fromEntries(
    Object.entries(merged)
      .sort((a, b) => b[1].lastAt - a[1].lastAt)
      .slice(0, 500),
  );
}

function stableJson(value: unknown): string {
  const sortKeys = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(sortKeys);
    if (!item || typeof item !== 'object') return item;
    return Object.fromEntries(
      Object.entries(item as Record<string, unknown>)
        .filter(([, entry]) => entry !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, entry]) => [key, sortKeys(entry)]),
    );
  };
  return JSON.stringify(sortKeys(value));
}

function trackMetadataScore(track: SCTrack): number {
  let score = 0;
  if (track.title && !/^unknown track$|^track \d+$/i.test(track.title)) score += 2;
  if (track.artwork_url) score += 1;
  if (track.permalink_url) score += 1;
  if (track.user?.username) score += 1;
  if ((track as SCTrack & { jacos_slug?: string }).jacos_slug) score += 2;
  return score;
}

function mergeTrackMetadata(local: SCTrack, remote: SCTrack): SCTrack {
  const preferred = trackMetadataScore(remote) > trackMetadataScore(local) ? remote : local;
  const fallback = preferred === remote ? local : remote;
  const fallbackFields = fallback as unknown as Record<string, unknown>;
  const preferredFields = preferred as unknown as Record<string, unknown>;
  const merged: Record<string, unknown> = { ...fallbackFields, ...preferredFields };
  for (const [key, value] of Object.entries(merged)) {
    if (value == null && fallbackFields[key] != null) merged[key] = fallbackFields[key];
  }
  if (local.user || remote.user) merged.user = { ...fallback.user, ...preferred.user };
  return merged as unknown as SCTrack;
}

/* -------------------------------------------------------------------------- */
/* Push (debounced, whole-library)                                            */
/* -------------------------------------------------------------------------- */

let pushTimer: ReturnType<typeof setTimeout> | null = null;
let accountRefreshTimer: number | null = null;
let stopSync: (() => void) | null = null;

let consecutiveSyncFailures = 0;
let syncFailureToastShown = false;

function isSyncFailure(summary: string): boolean {
  return summary.startsWith('Could not reach your account library');
}

function runBackgroundSync(): void {
  const accountId = getSession()?.user.id;
  if (!isSignedIn() || !accountId) return;
  bindLibrarySyncAccount(accountId);
  if (initialAccountLoadId === accountId) {
    schedulePush(1000);
    return;
  }
  const request = pendingAccountMergeId === accountId
    ? mergeAccountIntoLocal({ mergeCurrentLibrary: true, importPlayCounts: pendingPlayCountImportAccount === accountId })
    : accountLibraryDirty
      ? pushCurrentLibraryToAccount()
      : hydrateAccountLibrary();
  void request
    .then((summary) => {
      if (isSyncFailure(summary)) {
        consecutiveSyncFailures += 1;
        if (!syncFailureToastShown && document.visibilityState === 'visible') {
          syncFailureToastShown = true;
          toast('This library change is only in memory and has not been saved to your account. We will retry while this page stays open.', {
            ttl: 8000,
          });
        }
        // The retry timer is in memory only; a closed tab cannot leave a
        // persistent browser copy masquerading as saved account data.
        const seconds = Math.min(60, 5 * 2 ** Math.min(consecutiveSyncFailures - 1, 4));
        schedulePush(seconds * 1000);
        return;
      }
      const recovered = consecutiveSyncFailures > 0;
      consecutiveSyncFailures = 0;
      if (recovered && syncFailureToastShown && document.visibilityState === 'visible') {
        toast('Account sync is back — the current library is saved to your account.');
      }
      syncFailureToastShown = false;
    })
    .catch((error: unknown) => {
      console.error('[jacos] account library sync failed', error);
      consecutiveSyncFailures += 1;
      if (!syncFailureToastShown && document.visibilityState === 'visible') {
        syncFailureToastShown = true;
        toast('This library change is only in memory and has not been saved to your account. We will retry while this page stays open.', {
          ttl: 8000,
        });
      }
      const seconds = Math.min(60, 5 * 2 ** Math.min(consecutiveSyncFailures - 1, 4));
      schedulePush(seconds * 1000);
    });
}

export function schedulePush(delay = 0): void {
  if (!isSignedIn()) return;
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    pushTimer = null;
    runBackgroundSync();
  }, delay);
}

/** Start syncing in-memory library changes with the signed-in account. Idempotent. */
export function startLibrarySync(options: {
  pushCurrent?: boolean;
  deferInitialSync?: boolean;
} = {}): void {
  const accountId = getSession()?.user.id;
  if (!isSignedIn() || !accountId) return;
  bindLibrarySyncAccount(accountId);
  if (options.pushCurrent) accountLibraryDirty = true;

  if (!stopSync) {
    consecutiveSyncFailures = 0;
    syncFailureToastShown = false;
    const offLibrary = onAccountLibraryChange(() => {
      if (suppressLibrarySync) return;
      const activeAccountId = getSession()?.user.id;
      if (!activeAccountId) return;
      bindLibrarySyncAccount(activeAccountId);
      libraryChangeRevision += 1;
      accountLibraryDirty = true;
      schedulePush();
    });
    const refreshWhenActive = () => {
      if (!isSignedIn() || document.visibilityState === 'hidden') return;
      runBackgroundSync();
    };
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') refreshWhenActive();
    };

    window.addEventListener('focus', refreshWhenActive);
    window.addEventListener('online', refreshWhenActive);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    accountRefreshTimer = window.setInterval(refreshWhenActive, 60_000);
    stopSync = () => {
      offLibrary();
      window.removeEventListener('focus', refreshWhenActive);
      window.removeEventListener('online', refreshWhenActive);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
      if (accountRefreshTimer !== null) window.clearInterval(accountRefreshTimer);
      accountRefreshTimer = null;
    };
  }

  if (!options.deferInitialSync) schedulePush(options.pushCurrent ? 0 : 5000);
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
 * Call once when a track reaches the app's qualified-play threshold. The
 * account's full per-track count and public top-four grid update together.
 */
export async function recordPlayForAccount(track: SCTrack, seconds = 0): Promise<void> {
  if (!isSignedIn() || !track || typeof track.id !== 'number') return;
  const jacos = track as SCTrack & { jacos?: boolean; jacos_slug?: string };
  const count = await recordRemotePlay({
    id: track.id,
    title: track.title,
    artwork_url: track.artwork_url,
    username: track.user?.username,
    permalink_url: track.permalink_url ?? undefined,
    jacos_slug: jacos.jacos ? jacos.jacos_slug ?? null : null,
  }, seconds);
  if (count === null) {
    toast('This play was not saved to your account. It will not be stored in the browser.');
    return;
  }
  applyAccountPlayCount({ count, lastAt: Date.now(), track });
}

/* -------------------------------------------------------------------------- */
/* Per-account local libraries (signing in must not inherit the last one)      */
/* -------------------------------------------------------------------------- */

const GUEST = '__guest';
const ACTIVE_SNAPSHOT_KEY = 'jacos:active_library_owner';
const LEGACY_LIBRARY_KEYS = [
  'liked_tracks', 'liked', 'local_playlists', 'recently_played', 'recent_tracks', 'recent', 'play_counts',
];
let currentLibraryOwner = GUEST;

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

function parseLegacyJson<T>(source: Record<string, string | null>, ...keys: string[]): T | null {
  for (const key of keys) {
    const raw = source[key];
    if (!raw) continue;
    try { return JSON.parse(raw) as T; } catch { /* try the next legacy key */ }
  }
  return null;
}

function legacyLibraryFrom(source: Record<string, string | null>): Partial<LibraryPayload> {
  const likes = parseLegacyJson<SCTrack[]>(source, 'liked_tracks', 'liked');
  const playlists = parseLegacyJson<LocalPlaylist[]>(source, 'local_playlists');
  const recent = parseLegacyJson<SCTrack[]>(source, 'recent_tracks', 'recently_played', 'recent');
  const playCounts = parseLegacyJson<Record<string, PlayCount>>(source, 'play_counts');
  return {
    likes: Array.isArray(likes) ? likes.filter((track) => track && typeof track.id === 'number') : [],
    playlists: Array.isArray(playlists) ? playlists : [],
    recent: Array.isArray(recent) ? recent.filter((track) => track && typeof track.id === 'number') : [],
    play_counts: playCounts && typeof playCounts === 'object' ? playCounts : {},
  };
}

/** One-time import of an old browser library, then remove every persisted copy. */
function consumeLegacyLibrary(requestedOwner: string | null): { owner: string; library: Partial<LibraryPayload> } | null {
  const target = requestedOwner ? normalizeUsername(requestedOwner) : GUEST;
  let active: string | null = null;
  let live: Record<string, string | null> = {};
  try {
    const rawOwner = localStorage.getItem(ACTIVE_SNAPSHOT_KEY);
    active = rawOwner === GUEST
      ? GUEST
      : rawOwner && /^[a-z0-9][a-z0-9._!?-]{1,23}$/.test(rawOwner)
        ? normalizeUsername(rawOwner)
        : null;
    for (const key of LEGACY_LIBRARY_KEYS) live[key] = localStorage.getItem(`jacos:${key}`);
  } catch {
    /* private browsing may deny storage; account state will still load */
  }

  let source: Record<string, string | null> | null = null;
  // The live keys are attributable only when their owner marker matches. An
  // unmarked live library may be guest activity, so keep it as a guest-session
  // view but never attach it to an automatically restored signed-in account.
  if (active === target || (active === null && target === GUEST)) source = live;
  else source = readSnapshot(target);
  if (!source && target === GUEST) source = readSnapshot(GUEST);

  clearLegacyLibraryStorage();
  if (!source) return null;
  return { owner: target, library: legacyLibraryFrom(source) };
}

/** Permanently remove old browser library copies and per-account snapshots. */
function clearLegacyLibraryStorage(): void {
  try {
    for (const key of LEGACY_LIBRARY_KEYS) localStorage.removeItem(`jacos:${key}`);
    localStorage.removeItem(ACTIVE_SNAPSHOT_KEY);
    const snapshots: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key?.startsWith('jacos:snapshot:')) snapshots.push(key);
    }
    for (const key of snapshots) localStorage.removeItem(key);
  } catch {
    /* storage may be blocked; no new code writes these library keys */
  }
}

/** Tell the UI to reread the in-memory library after a session switch. */
function announceLibraryChanged(): void {
  window.dispatchEvent(new CustomEvent('jacos:library-changed'));
  window.dispatchEvent(new CustomEvent('jacos:local-lib'));
}

/** Select the account whose in-memory library is currently shown. */
export function activateAccountLibrary(owner: string | null): void {
  currentLibraryOwner = owner ? normalizeUsername(owner) : GUEST;
  announceLibraryChanged();
}

/** A new account starts empty; no local snapshot is created. */
export function startFreshAccountLibrary(owner: string): void {
  currentLibraryOwner = normalizeUsername(owner);
  clearLibraryMemory();
  announceLibraryChanged();
}

/** Preserve this session's ephemeral guest state for an explicit signup merge. */
export function keepLocalLibraryForAccount(): void {
  currentLibraryOwner = currentUsername() ?? currentLibraryOwner;
  announceLibraryChanged();
}

/** Clear this session's library view and purge any legacy persistent copies. */
export function eraseLocalLibraryFor(_owner: string | null, _opts: { allAccounts?: boolean } = {}): void {
  clearLibraryMemory();
  clearLegacyLibraryStorage();
  currentLibraryOwner = currentUsername() ?? GUEST;
  announceLibraryChanged();
}

/** The owner whose in-memory library is currently on screen. */
export function activeLibraryOwner(): string {
  return currentLibraryOwner;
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
  const previousAccountId = getSession()?.user.id ?? null;
  stopLibrarySync();
  try {
    const { adoptRefreshToken } = await import('./supabase');
    const ok = await adoptRefreshToken(entry.refresh_token);
    if (!ok) {
      if (previousAccountId && getSession()?.user.id === previousAccountId) startLibrarySync();
      return false;
    }
    // Do not leave the old account's listener or unsaved sync flags attached to
    // the new token. The caller clears memory, hydrates this account, then starts
    // the new account's sync.
    bindLibrarySyncAccount(getSession()?.user.id ?? null);
    rememberAccount(u);
    return true;
  } catch {
    if (previousAccountId && getSession()?.user.id === previousAccountId) startLibrarySync();
    return false;
  }
}
