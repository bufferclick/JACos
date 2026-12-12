/**
 * Saving a song *at a speed*.
 *
 * The player can already fetch every byte of a track (progressive MP3, or an
 * HLS playlist joined segment by segment) — that is what fills the offline
 * cache. A download is that same work with a different last step.
 *
 * If a speed is active, the file should really be that speed, not a normal MP3
 * that merely plays fast in the browser. So the fetched audio is re-rendered
 * through `OfflineAudioContext` at that rate, with pitch following speed the way
 * it does in the player (a tape-speed shift), and encoded to WAV. No server, no
 * encoder library — WAV is simple enough to write by hand and every player opens
 * it.
 *
 * If the browser refuses (no Web Audio, a video container it cannot decode), the
 * caller falls back to saving the file as-is rather than failing the download.
 */

import { buildAudioChain, type AudioSource } from './mediaSources';
import { getCachedAudio } from './audioCache';
import type { SCTrack } from './soundcloud';
import { bassKickDb, bassShelfDb, reverbDry, reverbWet } from './audioEffects';

export type DownloadResult =
  | { ok: true; fromCache: boolean; bytes: number; speed?: number; pitch?: boolean }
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

function speedTag(speed: number): string {
  return ` ${String(Math.round(speed * 100) / 100).replace('.', ',')}x`;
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
  setTimeout(() => URL.revokeObjectURL(url), 20_000);
}

/** Fetch the track's audio and report it as {blob, mime}. */
async function fetchAudio(
  track: SCTrack,
  onProgress?: (label: string) => void,
): Promise<{ blob: Blob; mime: string; fromCache: boolean } | null> {
  if (!track || typeof track.id !== 'number') return null;
  const cached = await getCachedAudio(track.id).catch(() => null);
  if (cached && cached.size > 0) {
    const mime = cached.type || 'audio/mpeg';
    return { blob: cached, mime, fromCache: true };
  }
  let chain: AudioSource[] = [];
  try {
    chain = await buildAudioChain(track);
  } catch {
    chain = [];
  }
  for (const source of chain) {
    try {
      onProgress?.(source.label);
      const blob = await source.download();
      if (blob && blob.size > 0) {
        return { blob, mime: blob.type || 'audio/mpeg', fromCache: false };
      }
    } catch {
      /* try the next source */
    }
  }
  return null;
}

/** Attach a blob as a file for a single track (used by the mirror tier too). */
export function saveBlobAsTrack(blob: Blob, track: SCTrack, ext?: string): void {
  const kind = ext ?? EXT[blob.type] ?? 'mp3';
  triggerSave(blob, `${safeName(track)}.${kind}`);
}

/* ------------------------------- WAV output ------------------------------- */

/** 16-bit PCM WAV from per-channel float samples. */
function encodeWav(channels: Float32Array[], sampleRate: number): Blob {
  const numChannels = Math.max(1, Math.min(2, channels.length));
  const frames = channels[0]?.length ?? 0;
  const bytesPerSample = 2;
  const dataBytes = frames * numChannels * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  const ascii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
  };

  ascii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * bytesPerSample, true);
  view.setUint16(32, numChannels * bytesPerSample, true);
  view.setUint16(34, 16, true);
  ascii(36, 'data');
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (let i = 0; i < frames; i += 1) {
    for (let c = 0; c < numChannels; c += 1) {
      const sample = Math.max(-1, Math.min(1, channels[c]?.[i] ?? 0));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

/** A short decay-shaped noise tail — the same room the player uses. */
function makeImpulse(ctx: BaseAudioContext, seconds = 3.1, decay = 2.1): AudioBuffer {
  const rate = ctx.sampleRate;
  const length = Math.floor(rate * seconds);
  const buffer = ctx.createBuffer(2, length, rate);
  for (let c = 0; c < 2; c += 1) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < length; i += 1) {
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, decay);
    }
  }
  return buffer;
}

/**
 * Re-render audio at a speed. `pitchFollows` shifts the pitch with the tempo (a
 * tape speed change); otherwise playback-rate resampling still happens, and the
 * caller is told so it can prefer the untouched file.
 */
async function renderAtSpeed(
  blob: Blob,
  speed: number,
  effects: { bass?: number; reverb?: number } = {},
): Promise<Blob> {
  const Ctor =
    window.OfflineAudioContext ??
    (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext;
  if (!Ctor) throw new Error('no OfflineAudioContext');

  const ctx = new AudioContext();
  let buffer: AudioBuffer;
  try {
    buffer = await ctx.decodeAudioData(await blob.arrayBuffer());
  } finally {
    void ctx.close().catch(() => undefined);
  }

  const length = Math.max(1, Math.ceil(buffer.length / speed));
  const offline = new Ctor(2, length, buffer.sampleRate);
  const src = offline.createBufferSource();
  src.buffer = buffer;
  src.playbackRate.value = speed;
  // Pitch follows speed: nothing else to do — a faster source is a higher
  // source. (There is no pitch-preserving stage to disable here, which is
  // exactly the tape behaviour that was asked for.)

  // The same bass shelf and reverb the player applies, rendered into the file.
  let tail: AudioNode = offline.destination;
  const bass = offline.createBiquadFilter();
  bass.type = 'lowshelf';
  bass.frequency.value = 110;
  bass.gain.value = bassShelfDb(effects.bass ?? 0);
  const kick = offline.createBiquadFilter();
  kick.type = 'peaking';
  kick.frequency.value = 65;
  kick.Q.value = 0.9;
  kick.gain.value = bassKickDb(effects.bass ?? 0);
  src.connect(bass);
  bass.connect(kick);

  // A limiter of the same shape the player uses, so a downloaded bass-boosted
  // file matches what was heard and does not clip on someone else's speakers.
  const limiter = offline.createDynamicsCompressor();
  limiter.threshold.value = -2;
  limiter.knee.value = 0;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.003;
  limiter.release.value = 0.16;

  const reverbAmount = reverbWet(effects.reverb ?? 0);
  if (reverbAmount > 0) {
    const dry = offline.createGain();
    const wet = offline.createGain();
    const convolver = offline.createConvolver();
    convolver.buffer = makeImpulse(offline);
    dry.gain.value = reverbDry(effects.reverb ?? 0);
    wet.gain.value = reverbAmount;
    kick.connect(dry);
    dry.connect(limiter);
    kick.connect(convolver);
    convolver.connect(wet);
    wet.connect(limiter);
    limiter.connect(tail);
  } else {
    kick.connect(limiter);
    limiter.connect(tail);
  }

  src.start(0);

  const rendered = await offline.startRendering();
  const channels: Float32Array[] = [];
  for (let c = 0; c < rendered.numberOfChannels; c += 1) channels.push(rendered.getChannelData(c));
  return encodeWav(channels, rendered.sampleRate);
}

/**
 * Download one track. Prefers the browser cache (instant, already verified),
 * then every source the player would try.
 *
 * `speed` > 1 or < 1 re-renders the audio at that rate; `null`/1 saves the file
 * exactly as it streams.
 */
export async function downloadTrack(
  track: SCTrack,
  onProgress?: (label: string) => void,
  opts: { speed?: number | null; effects?: { bass?: number; reverb?: number } | null } = {},
): Promise<DownloadResult> {
  const speed = opts.speed && Number.isFinite(opts.speed) ? opts.speed : 1;
  const effects = opts.effects ?? {};
  const hasEffects = (effects.bass ?? 0) > 0 || (effects.reverb ?? 0) > 0;
  const fetched = await fetchAudio(track, onProgress);
  if (!fetched) {
    return { ok: false, reason: 'Every source refused the download. Try again in a moment.' };
  }

  if (Math.abs(speed - 1) < 0.001 && !hasEffects) {
    const ext = EXT[fetched.mime] ?? 'mp3';
    triggerSave(fetched.blob, `${safeName(track)}.${ext}`);
    return { ok: true, fromCache: fetched.fromCache, bytes: fetched.blob.size, speed: 1, pitch: true };
  }

  try {
    onProgress?.(hasEffects ? `Rendering your custom version (${speed}×${(effects.bass ?? 0) > 0 ? `, bass ${Math.round(effects.bass ?? 0)} %` : ''}${(effects.reverb ?? 0) > 0 ? `, reverb ${Math.round(effects.reverb ?? 0)}%` : ''})…` : `Re-rendering at ${speed}×…`);
    const rendered = await renderAtSpeed(fetched.blob, speed, effects);
    const fxTag = hasEffects
      ? `${(effects.bass ?? 0) > 0 ? ` bass+${Math.round(effects.bass ?? 0)}` : ''}${(effects.reverb ?? 0) > 0 ? ` reverb${Math.round(effects.reverb ?? 0)}` : ''}`
      : '';
    triggerSave(rendered, `${safeName(track)}${speedTag(speed)}${fxTag}.wav`);
    return { ok: true, fromCache: fetched.fromCache, bytes: rendered.size, speed, pitch: true };
  } catch {
    // WAV re-render unsupported for this container/browser: still hand over the
    // file, unshifted, and say so.
    const ext = EXT[fetched.mime] ?? 'mp3';
    triggerSave(fetched.blob, `${safeName(track)}.${ext}`);
    return { ok: true, fromCache: fetched.fromCache, bytes: fetched.blob.size, speed: 1, pitch: false };
  }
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
