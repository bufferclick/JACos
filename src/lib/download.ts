/**
 * Saving a track to disk.
 *
 * JACos already knows how to fetch every byte of a track (progressive MP3
 * straight, or an HLS playlist joined segment by segment — see
 * `mediaSources.ts`), because that is what fills the offline cache. A download
 * is the same work with a different last step: hand the blob to the browser as
 * a file instead of Cache Storage.
 *
 * Anything blocked by SoundCloud can't be downloaded either — there is no
 * format to fetch — which is exactly why the mirror tier exists.
 */

import { buildAudioChain, type AudioSource } from './mediaSources';
import { getCachedAudio } from './audioCache';
import type { SCTrack } from './soundcloud';

export type DownloadResult =
  | { ok: true; fromCache: boolean; bytes: number }
  | { ok: false; reason: string };

const EXT: Record<string, string> = {
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/aac': 'aac',
  'audio/ogg': 'ogg',
};

function safeName(track: SCTrack): string {
  const artist = track.user?.username ?? 'SoundCloud';
  const base = `${artist} - ${track.title}`
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  return base || `soundcloud-${track.id}`;
}

function triggerSave(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  // give the browser a moment to start the save before releasing the blob
  setTimeout(() => URL.revokeObjectURL(url), 20_000);
}

/**
 * Download one track. Prefers the browser cache (instant, already verified),
 * then every source the player would try. `onProgress` is called with the
 * source being tried so the UI can say what it is doing.
 */
export async function downloadTrack(
  track: SCTrack,
  onProgress?: (label: string) => void,
): Promise<DownloadResult> {
  if (!track || typeof track.id !== 'number') return { ok: false, reason: 'That track has no id.' };

  const cached = await getCachedAudio(track.id).catch(() => null);
  if (cached && cached.size > 0) {
    triggerSave(cached, `${safeName(track)}.${EXT[cached.type] ?? 'mp3'}`);
    return { ok: true, fromCache: true, bytes: cached.size };
  }

  let chain: AudioSource[] = [];
  try {
    chain = await buildAudioChain(track);
  } catch {
    chain = [];
  }
  if (chain.length === 0) {
    return {
      ok: false,
      reason:
        track.streamable === false
          ? 'The uploader disabled streaming for this track, and no mirror is configured. Settings → Mirror audio fixes that.'
          : 'SoundCloud offers no stream for this track — a mirror can fetch it (see Settings → Mirror audio).',
    };
  }

  for (const source of chain) {
    onProgress?.(source.label);
    try {
      const blob = await source.download();
      if (!blob || blob.size === 0) continue;
      triggerSave(blob, `${safeName(track)}.${EXT[blob.type] ?? 'mp3'}`);
      return { ok: true, fromCache: false, bytes: blob.size };
    } catch {
      /* try the next source */
    }
  }
  return { ok: false, reason: 'Every source refused the download. Try again in a moment.' };
}

/** Attach a blob as a file for a single track (used by the mirror tier too). */
export function saveBlobAsTrack(blob: Blob, track: SCTrack, ext?: string): void {
  const kind = ext ?? EXT[blob.type] ?? 'mp3';
  triggerSave(blob, `${safeName(track)}.${kind}`);
}

/* -------------------------------------------------------------------------- */
/* Offline library ("Save to Offline Play")                                   */
/* -------------------------------------------------------------------------- */

/**
 * Fetch a track's audio into the *pinned* part of the browser cache, which the
 * player reads before touching the network and which eviction never takes.
 * Works for blocked tracks too when a mirror is configured — same chain, the
 * mirror is simply the last link.
 */
export async function saveTrackOffline(
  track: SCTrack,
  onProgress?: (label: string) => void,
): Promise<DownloadResult> {
  const { putCachedAudio, getCachedAudio } = await import('./audioCache');
  if (!track || typeof track.id !== 'number') return { ok: false, reason: 'That track has no id.' };

  const existing = await getCachedAudio(track.id).catch(() => null);
  if (existing && existing.size > 0) {
    // Re-store it as pinned so it is protected from eviction.
    await putCachedAudio(track.id, existing, { title: track.title, source: 'offline', pinned: true });
    return { ok: true, fromCache: true, bytes: existing.size };
  }

  let chain: AudioSource[] = [];
  try {
    chain = await buildAudioChain(track);
  } catch {
    chain = [];
  }

  for (const source of chain) {
    onProgress?.(source.label);
    try {
      const blob = await source.download();
      if (!blob || blob.size === 0) continue;
      const stored = await putCachedAudio(track.id, blob, { title: track.title, source: source.key, pinned: true });
      if (stored) return { ok: true, fromCache: false, bytes: blob.size };
    } catch {
      /* next source */
    }
  }

  return {
    ok: false,
    reason:
      chain.length === 0
        ? 'SoundCloud offers no stream for this track. Add a mirror in Settings → Mirror audio and it can still be saved.'
        : 'Could not fetch this track right now — try again, or add a mirror in Settings → Mirror audio.',
  };
}

/** Remove a track from the offline library (pinned entry). */
export async function removeTrackOffline(trackId: number): Promise<void> {
  const { removeCachedAudio } = await import('./audioCache');
  await removeCachedAudio(trackId);
}
