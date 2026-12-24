import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type Hls from 'hls.js';
import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import { NativeAudio } from '@capgo/capacitor-native-audio';
import { getTrackById, hydrateTrack, type SCTrack } from '../lib/soundcloud';
import { toast } from '../lib/toast';
import { isMobileDevice } from '../lib/audioEffects';
import { readString, writeString } from '../lib/storage';
import {
  recordQualifiedPlay,
  noteUnblockSwitch,
  getLikedTracks,
  recordPlayedTrack,
  toggleLikedTrack,
  getUpNext,
  setUpNext as persistUpNext,
  saveResumeEntry,
  getResumeEntry,
  clearResumeEntry,
} from '../lib/localLibrary';
import { getMirrorUrl, soundCloudHasStream } from '../lib/mirrors';
import { isSignedIn, recordPlayForAccount } from '../lib/account';
import { getCachedAudio, putCachedAudio, removeCachedAudio } from '../lib/audioCache';
import { addListenTime } from '../lib/supabase';
import { announceSocialChange } from '../lib/jacosSongs';
import { getUnblockedVersions, songToTrack } from '../lib/jacosSongs';
import { buildAudioChain, cacheTrackAudio, forgetTrackSource, rememberSourceResult, type AudioSource } from '../lib/mediaSources';

export type PlayerStatus = 'idle' | 'loading' | 'playing' | 'paused' | 'error';
export type RepeatMode = 'off' | 'all' | 'one';

export interface PlaySource {
  type: 'playlist' | 'tracks' | 'single' | 'local';
  id?: number;
  title?: string;
}

interface PlayerContextValue {
  audio: HTMLAudioElement;
  queue: SCTrack[];
  index: number;
  current: SCTrack | null;
  status: PlayerStatus;
  errorMessage: string | null;
  /** the track that failed to play, if the error is about a track */
  failedTrack: SCTrack | null;
  /** autoplay policy blocked the start — one click on play fixes it */
  blocked: boolean;
  duration: number;
  /** playhead position, driven by the HTML element on web and Media3 on Android */
  currentTime: number;
  volume: number;
  /** playback rate (0.5–2) — podcasts, mixes, slowed-down listens */
  speed: number;
  /** pitch follows speed, like CapCut's "change audio pitch" (default on) */
  pitchFollowsSpeed: boolean;
  setPitchFollowsSpeed: (v: boolean) => void;
  /** speed remembered per track id; anything not listed plays at 1× */
  trackSpeeds: Record<string, number>;
  muted: boolean;
  shuffle: boolean;
  repeat: RepeatMode;
  liked: Set<number>;
  source: PlaySource | null;
  /** tracks after the current one — what the Up next panel shows */
  upNext: SCTrack[];
  /** a resumable spot was restored from the last visit */
  resumedFrom: number | null;
  /** a restored position that no audio element is attached to yet */
  pendingStart: number | null;
  playQueue: (tracks: SCTrack[], startIndex: number, source: PlaySource, options?: { shuffle?: boolean }) => void;
  /** play this track right after the current one */
  playNext: (track: SCTrack) => void;
  /** append this track to the end of the queue */
  addToQueue: (track: SCTrack) => void;
  removeFromQueue: (index: number) => void;
  /** jump to a queue position (also used by the Up next panel) */
  jumpTo: (index: number) => void;
  clearUpNext: () => void;
  /** drop a half-listened-to track so "resume" stops offering it */
  dismissResume: () => void;
  toggle: () => void;
  next: () => void;
  prev: () => void;
  seekTo: (seconds: number) => void;
  setVolume: (v: number) => void;
  setSpeed: (v: number) => void;
  toggleMute: () => void;
  toggleShuffle: () => void;
  cycleRepeat: () => void;
  toggleLike: (track: SCTrack) => void;
  isCurrent: (trackId: number) => boolean;
  /** re-run the whole source chain for the current track (the Retry button) */
  retry: () => void;
  /** stop and invalidate any in-flight load; used by the isolated playback lab */
  stopPlayback: () => void;
}

const PlayerContext = createContext<PlayerContextValue | null>(null);

const isFullTrack = (t: SCTrack | { kind?: string; id: number }): t is SCTrack =>
  !!t && typeof t === 'object' && typeof (t as SCTrack).duration === 'number';

/** Precise wording for "we tried nothing because SoundCloud offered nothing". */
function noSourceReason(track: SCTrack, mirrorConfigured: boolean): string {
  const why =
    track.streamable === false
      ? 'The uploader disabled streaming for this track'
      : track.policy === 'BLOCK' || track.policy === 'DENY'
        ? 'SoundCloud blocks this track in your region'
        : 'SoundCloud lists no stream for this track (removed or unavailable)';
  return mirrorConfigured
    ? `${why}, and the mirror couldn\u2019t fetch it either.`
    : `${why}. A mirror can fetch it — Settings \u2192 Mirror audio.`;
}

/** True when play() failed because of the browser's autoplay policy. */
function isAutoplayBlock(err: unknown): boolean {
  const e = err as { name?: string; message?: string } | null;
  return !!e && (e.name === 'NotAllowedError' || /not allowed|user gesture|gesture/i.test(e.message ?? ''));
}

function mediaArtist(track: SCTrack): string {
  return track.user?.username?.trim() || track.jacos_username?.trim() || (track.jacos ? 'JACos' : 'Unknown artist');
}

function isNativeQueueUrl(url: string): boolean {
  return /^https?:\/\//i.test(url) ||
    (import.meta.env.VITE_ANDROID_MEDIA_SMOKE === '1' && /^file:\/\//i.test(url));
}

/**
 * The best uploaded copy standing in for a track that will not play — by
 * SoundCloud id first, then by title/artist, since a blocked page is often only
 * known by its name. Never throws: a failure here must not mask the real error.
 */
async function findUnblockedCopy(track: SCTrack) {
  try {
    const copies = await getUnblockedVersions(track.id, track.title, track.user?.username ?? '');
    return copies[0] ?? null;
  } catch {
    return null;
  }
}

/**
 * Where the listener actually was, in seconds, or null.
 *
 * Used when a source has to be swapped mid-song (stream → downloaded copy) so
 * the replacement starts at the same place instead of at 0:00.
 */
function resumeFromSeconds(audio: HTMLAudioElement): number | null {
  const at = audio.currentTime;
  if (!Number.isFinite(at) || at < 1) return null;
  if (audio.ended) return null;
  return at;
}

/**
 * Would pressing this list's row actually start the song the listener meant?
 *
 * Rows hand the whole list to `playQueue` and play ONE of them. Depending on
 * where the list came from (a cache hit, a restored session, a queue that
 * already had the track), that first press could land on "already current →
 * treat as a toggle" and come out as a pause or a no-op — the press-tice that
 * made people tap twice. A press on a row is always meant as "play this, from
 * the start", unless this exact track is the one already playing.
 */
function sameTrack(a: SCTrack | null | undefined, b: SCTrack | null | undefined): boolean {
  return !!a && !!b && a.id === b.id;
}

/** A stalled stream gets this long to resume before we switch sources. */
const STALL_TIMEOUT_MS = 15_000;

/** How long a source gets to produce audio before the next one is tried. */
const SOURCE_TIMEOUT_MS = 12_000;
/** Retries with freshly minted URLs get more room: a cold CDN is slow once. */
const PATIENT_TIMEOUT_MS = 22_000;
/** Sanity cap on automatic source switches for one track. */
const MAX_FALLBACKS = 6;

interface NativeQueueEntry {
  assetId: string;
  track: SCTrack;
  url: string;
  sourceKey: string;
  section: 'list' | 'tail';
  /** Original index in the list passed to playQueue, not the native queue index. */
  listIndex: number | null;
  /** Whether a hand-queued item has been promoted into the played queue. */
  promoted: boolean;
}

interface LoadOptions {
  /** sources (and `cache`) already tried for this track */
  skip?: Set<string>;
  /** fallback depth — 0 for a normal user-initiated play */
  attempt?: number;
  /** the stored copy of this track already failed — re-fetch it from the API */
  forceFresh?: boolean;
  /** seek here (seconds) as soon as playback starts — used by "continue" */
  startAt?: number;
  /** give each source a longer window (fresh-URL retries after a failure) */
  patient?: boolean;
  /** mobile queue handoff: keep the active media session and prefer a complete HLS copy */
  mobileQueueHandoff?: boolean;
  /** keep this migration on the HTML path even on Android */
  forceHtml?: boolean;
  /** prepare a source without resuming playback (native queue migration only) */
  startPaused?: boolean;
  /** the current track ended naturally, so do not emit a redundant pause */
  naturalEnd?: boolean;
}

/** Resolve as soon as the media element can actually play, reject on error/timeout. */
/**
 * Wait until the element can actually play.
 *
 * Two kinds of "ready" matter here, and they are not the same moment:
 * `loadeddata` means the browser has *a* frame of audio, `canplay` means enough
 * to start. A progressive MP3 over a cold CDN often reaches `loadeddata`
 * immediately and can still sit at `readyState 1` for several seconds — the
 * player then called `play()`, the promise resolved with the element still
 * starved, and sound began whenever the buffer caught up. That is the five
 * seconds of nothing after pressing a song in a playlist.
 *
 * So: a source is "ready" at `canplay`, and a source that only reaches
 * `loadeddata` gets a short patience window (~1.2s) to make it to `canplay`
 * before the player gives up on it and walks to the next one.
 */
function waitForPlayable(audio: HTMLAudioElement, timeoutMs = SOURCE_TIMEOUT_MS): { promise: Promise<void>; cancel: () => void } {
  let cleanup = () => {};
  const promise = new Promise<void>((resolve, reject) => {
    let settled = false;
    let patience: number | null = null;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (err) reject(err);
      else resolve();
    };
    const onReady = () => finish();
    const onLoadedData = () => {
      if (audio.readyState >= 3) {
        finish();
        return;
      }
      if (patience !== null) return;
      patience = window.setTimeout(() => {
        if (audio.readyState >= 3) finish();
        else finish(new Error('the audio never buffered enough to start'));
      }, 1_200);
    };
    const onError = () => finish(new Error('the audio element reported an error'));
    const timer = setTimeout(() => finish(new Error('timed out waiting for audio')), timeoutMs);
    cleanup = () => {
      clearTimeout(timer);
      if (patience !== null) clearTimeout(patience);
      audio.removeEventListener('canplay', onReady);
      audio.removeEventListener('canplaythrough', onReady);
      audio.removeEventListener('loadeddata', onLoadedData);
      audio.removeEventListener('error', onError);
    };
    audio.addEventListener('canplay', onReady);
    audio.addEventListener('canplaythrough', onReady);
    audio.addEventListener('loadeddata', onLoadedData);
    audio.addEventListener('error', onError);
  });
  return {
    promise,
    cancel: () => {
      cleanup();
      promise.catch(() => {
        /* abandoned probe */
      });
    },
  };
}

export function PlayerProvider({ children }: { children: ReactNode }) {
  const [audio] = useState(() => {
    const a = new Audio();
    a.preload = 'auto';
    return a;
  });

  const [queue, setQueue] = useState<SCTrack[]>([]);
  const [index, setIndex] = useState(0);
  const [current, setCurrent] = useState<SCTrack | null>(null);
  const [status, setStatus] = useState<PlayerStatus>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  /** autoplay policy is holding the audio — needs one click, not a reload */
  const [blocked, setBlockedState] = useState(false);
  /** the track behind the current error, so a page can offer "request unblock" */
  const [failedTrack, setFailedTrack] = useState<SCTrack | null>(null);
  const blockedRef = useRef(false);
  const setBlocked = useCallback((v: boolean) => {
    blockedRef.current = v;
    setBlockedState(v);
  }, []);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTimeState] = useState(0);
  const currentTimeRef = useRef(0);
  const [volume, setVolumeState] = useState<number>(() => {
    const raw = readString('volume');
    const v = raw === null ? NaN : Number(raw);
    // default is 50% — Number(null) === 0 is what used to mute the player
    return Number.isFinite(v) && v >= 0 && v <= 1 ? v : 0.5;
  });
  const [muted, setMuted] = useState<boolean>(() => readString('muted') === '1');
  /**
   * Speed is a property of a *track*, not of the player.
   *
   * Slowing down one song to learn it must not slow down everything after it:
   * the map below remembers the rate for each track id, and a track that has
   * never been touched plays at 1×. `speed` is the rate of whatever is playing.
   */
  const [trackSpeeds, setTrackSpeeds] = useState<Record<string, number>>(() => {
    const raw = readString('track_speeds');
    if (!raw) {
      // migrate the old global setting: it applied to whatever was playing
      const old = Number(readString('speed'));
      return Number.isFinite(old) && old >= 0.1 && old <= 10 && old !== 1 ? { global: old } : {};
    }
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const out: Record<string, number> = {};
      for (const [id, v] of Object.entries(parsed ?? {})) {
        const n = Number(v);
        if (Number.isFinite(n) && n >= 0.1 && n <= 10) out[id] = n;
      }
      return out;
    } catch {
      return {};
    }
  });
  const [speed, setSpeedState] = useState<number>(1);
  // Pitch follows speed by default: 1.5× is higher and chipmunk-ish, 0.75× is
  // deeper — the way a tape or CapCut's pitch option behaves. Turn it off to
  // keep voices natural (browser pitch-preservation).
  const [pitchFollowsSpeed, setPitchFollowsSpeedState] = useState<boolean>(
    () => readString('pitch_follows_speed') !== '0',
  );
  const [shuffle, setShuffle] = useState<boolean>(() => readString('shuffle') === '1');
  const [repeat, setRepeat] = useState<RepeatMode>(() => {
    const r = readString('repeat');
    return r === 'all' || r === 'one' ? r : 'off';
  });
  const [likedArr, setLikedArr] = useState<number[]>(() => getLikedTracks().map((t) => t.id));
  const [source, setSource] = useState<PlaySource | null>(null);
  const [upNext, setUpNextState] = useState<SCTrack[]>(() => getUpNext());
  const [resumedFrom, setResumedFrom] = useState<number | null>(null);
  /** where the playhead should sit once a source is attached */
  const [pendingStart, setPendingStart] = useState<number | null>(null);
  const currentRef = useRef<SCTrack | null>(null);
  currentRef.current = current;
  const statusRef = useRef(status);
  const nativePlaybackRef = useRef({
    active: false,
    assetId: null as string | null,
    playing: false,
    ended: false,
    position: 0,
    duration: 0,
    sourceKey: null as string | null,
    url: null as string | null,
  });
  const nativeQueueEntriesRef = useRef<NativeQueueEntry[]>([]);
  const nativeQueueByIdRef = useRef(new Map<string, NativeQueueEntry>());
  const nativeQueueErrorsRef = useRef(new Map<string, string>());
  const nativeQueueIndexRef = useRef(-1);
  const nativeQueueGenerationRef = useRef(0);
  const nativeAssetSerialRef = useRef(0);
  const nativeLastAdvanceAtRef = useRef(Date.now());
  const nativeStallProbeRef = useRef<string | null>(null);
  const nativeRecordedAssetRef = useRef<string | null>(null);
  const nativeBaseQueueRef = useRef<SCTrack[]>([]);
  const nativePromotedTailRef = useRef<NativeQueueEntry[]>([]);
  const nativeUpNextIdsRef = useRef<Array<string | null>>([]);
  const nativeReadyRef = useRef<Promise<void> | null>(null);
  const nativeDisabledRef = useRef(false);
  const nativeListenersRef = useRef<PluginListenerHandle[]>([]);
  const nativeCompleteRef = useRef<(assetId: string) => void>(() => {});
  const nativePlaybackErrorRef = useRef<(assetId: string, message: string) => void>(() => {});
  const nativeOptionsRef = useRef({ volume: 0.5, muted: false, speed: 1, trackSpeeds: {} as Record<string, number> });
  const isAndroidNative = Capacitor.getPlatform() === 'android';
  nativeOptionsRef.current = { volume, muted, speed, trackSpeeds };
  const getPlaybackPosition = useCallback(
    () => (nativePlaybackRef.current.active ? nativePlaybackRef.current.position : audio.currentTime),
    [audio],
  );
  const getPlaybackDuration = useCallback(
    () => (nativePlaybackRef.current.active ? nativePlaybackRef.current.duration || duration : audio.duration),
    [audio, duration],
  );
  const isPlaybackPaused = useCallback(
    () => (nativePlaybackRef.current.active ? !nativePlaybackRef.current.playing : audio.paused),
    [audio],
  );
  const isPlaybackEnded = useCallback(
    () => (nativePlaybackRef.current.active ? nativePlaybackRef.current.ended : audio.ended),
    [audio],
  );
  statusRef.current = status;
  const playbackIntentRef = useRef(false);
  const resumeAfterForegroundRef = useRef(false);
  const upNextRef = useRef(upNext);
  upNextRef.current = upNext;
  const resumeAppliedRef = useRef(false);

  const liked = useMemo(() => new Set(likedArr), [likedArr]);
  const hlsRef = useRef<Hls | null>(null);
  const loadToken = useRef(0);
  const queueRef = useRef(queue);
  queueRef.current = queue;
  const indexRef = useRef(index);
  indexRef.current = index;
  const repeatRef = useRef(repeat);
  repeatRef.current = repeat;
  const shuffleRef = useRef(shuffle);
  shuffleRef.current = shuffle;
  const objectUrlRef = useRef<string | null>(null);
  /** true while the fallback chain is probing — the global error handler stays quiet */
  const attemptingRef = useRef(false);
  /** the source currently attached, e.g. `hls:aac_160k` or `cache` */
  const activeKeyRef = useRef<string | null>(null);
  /** last time the media element made progress (for stall recovery) */
  const lastProgressRef = useRef<number>(0);
  /** stall watchdog: fires when a playing stream silently stops advancing */
  const stallTimerRef = useRef<number>(0);
  const currentTrackRef = useRef<SCTrack | null>(null);
  const skipRef = useRef<Set<string>>(new Set());
  const fallbackDepthRef = useRef(0);
  const loadRef = useRef<(track: SCTrack, opts?: LoadOptions) => Promise<void>>(async () => {});
  const mediaSessionCommandsRef = useRef<{
    play: () => void;
    pause: () => void;
    stop: () => void;
    previous: () => void;
    next: () => void;
    seekBackward: (seconds: number) => void;
    seekForward: (seconds: number) => void;
    seekTo: (seconds: number) => void;
  }>({
    play: () => {},
    pause: () => {},
    stop: () => {},
    previous: () => {},
    next: () => {},
    seekBackward: () => {},
    seekForward: () => {},
    seekTo: () => {},
  });
  const syncMediaSessionPlaybackRef = useRef<() => void>(() => {});

  const setPosition = useCallback((value: number) => {
    if (!Number.isFinite(value)) return;
    const next = Math.max(0, value);
    currentTimeRef.current = next;
    if (nativePlaybackRef.current.active) {
      if (Math.abs(next - nativePlaybackRef.current.position) >= 0.08) nativeLastAdvanceAtRef.current = Date.now();
      nativePlaybackRef.current.position = next;
    }
    setCurrentTimeState(next);
    syncMediaSessionPlaybackRef.current();
  }, []);

  const makeNativeEntry = useCallback(
    (track: SCTrack, url: string, sourceKey: string, section: NativeQueueEntry['section'], listIndex: number | null): NativeQueueEntry => {
      nativeAssetSerialRef.current += 1;
      return {
        assetId: `jacos-${nativeQueueGenerationRef.current}-${nativeAssetSerialRef.current}-${track.id}`,
        track,
        url,
        sourceKey,
        section,
        listIndex,
        promoted: false,
      };
    },
    [],
  );

  const resolveNativeSource = useCallback(async (track: SCTrack) => {
    const full = await hydrateTrack(track).catch(() => track);
    const chain = await buildAudioChain(full).catch(() => []);
    const ordered = [
      ...chain.filter((candidate) => candidate.kind === 'progressive'),
      ...chain.filter((candidate) => candidate.kind === 'file'),
      ...chain.filter((candidate) => candidate.kind === 'hls'),
    ];
    for (const candidate of ordered) {
      try {
        const url = await candidate.resolveUrl();
        if (isNativeQueueUrl(url)) return { track: full, source: candidate, url };
      } catch {
        /* Keep walking JACos's existing SoundCloud/mirror/fallback chain. */
      }
    }
    return null;
  }, []);

  const clearNativeQueue = useCallback(async () => {
    const oldEntries = nativeQueueEntriesRef.current;
    const oldAssetId = nativePlaybackRef.current.assetId;
    nativePlaybackRef.current = {
      active: false,
      assetId: null,
      playing: false,
      ended: false,
      position: 0,
      duration: 0,
      sourceKey: null,
      url: null,
    };
    nativeLastAdvanceAtRef.current = Date.now();
    nativeRecordedAssetRef.current = null;
    nativeQueueEntriesRef.current = [];
    nativeQueueByIdRef.current.clear();
    nativeQueueErrorsRef.current.clear();
    nativeQueueIndexRef.current = -1;
    nativeUpNextIdsRef.current = [];
    nativePromotedTailRef.current = [];
    try {
      await NativeAudio.clearQueue();
    } catch {
      /* Native playback may not have been initialized yet. */
    }
    if (oldAssetId) {
      try {
        await NativeAudio.stop({ assetId: oldAssetId });
      } catch {
        /* Already stopped or unloaded. */
      }
    }
    for (const entry of oldEntries) {
      try {
        await NativeAudio.unload({ assetId: entry.assetId });
      } catch {
        /* Queue assets are best-effort cleanup. */
      }
    }
    setPosition(0);
  }, [setPosition]);

  const handleNativeQueueChange = useCallback((event: { assetId: string; index: number; reason: string }) => {
    const entry = nativeQueueByIdRef.current.get(event.assetId);
    if (!entry) return;
    if (nativePlaybackRef.current.assetId !== entry.assetId) {
      skipRef.current = new Set();
      fallbackDepthRef.current = 0;
    }

    nativeQueueIndexRef.current = event.index;
    nativePlaybackRef.current.active = true;
    nativePlaybackRef.current.assetId = entry.assetId;
    nativePlaybackRef.current.playing = true;
    nativePlaybackRef.current.ended = false;
    nativePlaybackRef.current.position = 0;
    nativePlaybackRef.current.duration = (entry.track.duration || 0) / 1000;
    nativePlaybackRef.current.sourceKey = entry.sourceKey;
    nativePlaybackRef.current.url = entry.url;
    currentTrackRef.current = entry.track;
    setCurrent(entry.track);
    setDuration(nativePlaybackRef.current.duration);
    setPosition(0);
    setErrorMessage(null);
    playbackIntentRef.current = true;
    statusRef.current = 'playing';
    setStatus('playing');
    lastProgressRef.current = Date.now();
    nativeLastAdvanceAtRef.current = Date.now();
    nativeRecordedAssetRef.current = null;
    activeKeyRef.current = entry.sourceKey;

    if (entry.section === 'tail') {
      const tails = nativeQueueEntriesRef.current.filter((item) => item.section === 'tail');
      const selectedAt = tails.findIndex((item) => item.assetId === entry.assetId);
      if (selectedAt >= 0) {
        const promoted = tails.slice(0, selectedAt + 1);
        promoted.forEach((item, i) => {
          item.promoted = true;
          item.listIndex = nativeBaseQueueRef.current.length + i;
        });
        nativePromotedTailRef.current = promoted;
        const nextList = [...nativeBaseQueueRef.current, ...promoted.map((item) => item.track)];
        queueRef.current = nextList;
        setQueue(nextList);
        indexRef.current = nextList.length - 1;
        setIndex(indexRef.current);
        const remaining = tails.slice(selectedAt + 1);
        nativeUpNextIdsRef.current = remaining.map((item) => item.assetId);
        upNextRef.current = remaining.map((item) => item.track);
        setUpNextState(upNextRef.current);
        persistUpNext(upNextRef.current);
      }
    } else {
      const shownQueue = [...nativeBaseQueueRef.current, ...nativePromotedTailRef.current.map((item) => item.track)];
      queueRef.current = shownQueue;
      setQueue(shownQueue);
      if (entry.listIndex !== null) {
        indexRef.current = entry.listIndex;
        setIndex(entry.listIndex);
      }
      const remaining = nativeQueueEntriesRef.current.filter((item) => item.section === 'tail' && !item.promoted);
      nativeUpNextIdsRef.current = remaining.map((item) => item.assetId);
      upNextRef.current = remaining.map((item) => item.track);
      setUpNextState(upNextRef.current);
      persistUpNext(upNextRef.current);
    }

    const options = nativeOptionsRef.current;
    const rate = options.trackSpeeds[String(entry.track.id)] ?? options.trackSpeeds.global ?? 1;
    void NativeAudio.setVolume({ assetId: entry.assetId, volume: options.muted ? 0 : options.volume }).catch(() => undefined);
    void NativeAudio.setRate({ assetId: entry.assetId, rate }).catch(() => undefined);
    const priorError = nativeQueueErrorsRef.current.get(entry.assetId);
    if (priorError) nativePlaybackErrorRef.current(entry.assetId, priorError);
  }, [setPosition]);

  const ensureNativeAudio = useCallback(async () => {
    if (!isAndroidNative) return;
    if (!nativeReadyRef.current) {
      nativeReadyRef.current = (async () => {
        await NativeAudio.configure({
          focus: true,
          backgroundPlayback: true,
          showNotification: true,
          progressInterval: 0.5,
          seekBackwardSeconds: 15,
          seekForwardSeconds: 30,
        });
        nativeListenersRef.current.push(await NativeAudio.addListener('currentTime', (event) => {
          if (!nativePlaybackRef.current.active || event.assetId !== nativePlaybackRef.current.assetId) return;
          setPosition(event.currentTime);
          if (event.currentTime > 0.15 && nativeRecordedAssetRef.current !== event.assetId) {
            const entry = nativeQueueByIdRef.current.get(event.assetId);
            if (entry) {
              nativeRecordedAssetRef.current = event.assetId;
              recordPlayedTrack(entry.track);
            }
          }
        }));
        nativeListenersRef.current.push(await NativeAudio.addListener('progress', (event) => {
          if (!nativePlaybackRef.current.active || event.assetId !== nativePlaybackRef.current.assetId) return;
          if (event.duration > 0) {
            nativePlaybackRef.current.duration = event.duration;
            setDuration(event.duration);
          }
          setPosition(event.position);
        }));
        nativeListenersRef.current.push(await NativeAudio.addListener('playbackError', (event) => {
          if (!nativeQueueByIdRef.current.has(event.assetId)) return;
          nativeQueueErrorsRef.current.set(event.assetId, event.message);
          nativePlaybackErrorRef.current(event.assetId, event.message);
        }));
        nativeListenersRef.current.push(await NativeAudio.addListener('queueChange', handleNativeQueueChange));
        nativeListenersRef.current.push(await NativeAudio.addListener('playbackState', (event) => {
          if (!nativePlaybackRef.current.active || event.assetId !== nativePlaybackRef.current.assetId) return;
          nativePlaybackRef.current.playing = event.isPlaying;
          if (typeof event.currentTime === 'number') setPosition(event.currentTime);
          if (typeof event.duration === 'number' && event.duration > 0) {
            nativePlaybackRef.current.duration = event.duration;
            setDuration(event.duration);
          }
          if (event.state === 'playing') {
            playbackIntentRef.current = true;
            statusRef.current = 'playing';
            setStatus('playing');
            setBlocked(false);
          } else if (event.state === 'paused') {
            playbackIntentRef.current = false;
            statusRef.current = 'paused';
            setStatus('paused');
          } else if (event.reason !== 'complete') {
            playbackIntentRef.current = false;
            statusRef.current = 'paused';
            setStatus('paused');
          }
        }));
        nativeListenersRef.current.push(await NativeAudio.addListener('complete', (event) => {
          if (nativePlaybackRef.current.active && event.assetId === nativePlaybackRef.current.assetId) {
            nativeCompleteRef.current(event.assetId);
          }
        }));
      })();
    }
    await nativeReadyRef.current;
  }, [handleNativeQueueChange, isAndroidNative, setPosition, setBlocked]);

  useEffect(() => () => {
    for (const listener of nativeListenersRef.current) void listener.remove();
    nativeListenersRef.current = [];
  }, []);

  /* ---------------- track loading ---------------- */

  const destroyHls = useCallback(() => {
    if (hlsRef.current) {
      try {
        hlsRef.current.destroy();
      } catch {
        /* ignore */
      }
      hlsRef.current = null;
    }
  }, []);

  const scSourceUrl = useCallback((t: SCTrack): string => {
    if (t.permalink_url) return t.permalink_url;
    const u = t.user?.permalink;
    const p = t.permalink;
    return u && p ? `https://soundcloud.com/${u}/${p}` : 'https://soundcloud.com';
  }, []);

  const reportFailure = useCallback(
    (track: SCTrack, message: string) => {
      playbackIntentRef.current = false;
      resumeAfterForegroundRef.current = false;
      setStatus('error');
      setErrorMessage(message);
      // A song that will not play is a request waiting to happen: the page
      // offers "request an unblock" instead of only pointing at a mirror.
      setFailedTrack(track);
      toast(message, {
        actionLabel: 'Open on SoundCloud',
        onAction: () => window.open(scSourceUrl(track), '_blank', 'noopener'),
      });
    },
    [scSourceUrl],
  );

  /** Tear down whatever source is attached, without touching `current`. */
  const releaseSource = useCallback(() => {
    destroyHls();
    if (objectUrlRef.current) {
      try {
        URL.revokeObjectURL(objectUrlRef.current);
      } catch {
        /* ignore */
      }
      objectUrlRef.current = null;
    }
    try {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    } catch {
      /* ignore */
    }
    activeKeyRef.current = null;
  }, [audio, destroyHls]);

  /**
   * Attach one URL to the audio element and wait until it is actually
   * playable. Resolves on success, throws when this source is a dud so the
   * caller can move on to the next one.
   */
  const attachSource = useCallback(
    async (
      track: SCTrack,
      url: string,
      kind: AudioSource['kind'],
      sourceKey: string,
      token: number,
      skip: Set<string>,
      attempt: number,
      patient = false,
      handoff?: Pick<LoadOptions, 'forceHtml' | 'startPaused'>,
    ): Promise<void> => {
      const budget = patient ? PATIENT_TIMEOUT_MS : SOURCE_TIMEOUT_MS;
      if (kind === 'hls') {
        let attached = false;
        try {
          const { default: HlsJs } = await import('hls.js'); // code-split: only loaded for HLS sources
          if (token !== loadToken.current) throw new Error('superseded');
          if (HlsJs.isSupported()) {
            const hls = new HlsJs({
              enableWorker: true,
              lowLatencyMode: false,
              // SoundCloud's HLS is a single quality ladder of short segments;
              // asking for contiguous buffering avoids the "empty buffer, never
              // fires canplay" state that some of their playlists land in.
              backBufferLength: 30,
            });
            hlsRef.current = hls;
            await new Promise<void>((resolve, reject) => {
              let settled = false;
              let switched = false;
              let manifestParsed = false;
              const fail = (message: string) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                reject(new Error(message));
              };
              const timer = setTimeout(() => fail('the HLS playlist did not load in time'), budget);
              const switchToNext = () => {
                if (switched || token !== loadToken.current || attempt >= MAX_FALLBACKS) return;
                switched = true;
                const nextSkip = new Set(skip);
                nextSkip.add(sourceKey);
                // an HLS stream dying at 2:31 must not send you back to 0:00
                const at = audio.currentTime;
                void loadRef.current(track, {
                  skip: nextSkip,
                  attempt: attempt + 1,
                  startAt: Number.isFinite(at) && at > 2 ? at : undefined,
                  forceHtml: handoff?.forceHtml,
                  startPaused: handoff?.startPaused,
                });
              };
              const parsed = () => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve();
              };
              hls.on(HlsJs.Events.MANIFEST_PARSED, () => {
                manifestParsed = true;
                // A 2-of-2 attempt used to die here: the manifest parsed, the
                // downloader then found nothing playable, and nobody was told.
                // Keep a short leash: if no level is loading shortly after the
                // manifest, this source is dead and the next one gets a turn.
                window.setTimeout(() => {
                  if (settled) return;
                  if ((hls.currentLevel ?? -1) < 0 && audio.readyState < 2) {
                    fail('the HLS stream never started buffering');
                  }
                }, Math.min(budget, 6_000));
                parsed();
              });
              hls.on(HlsJs.Events.ERROR, (_evt, data) => {
                if (!data?.fatal) return;
                // Before playback this is just a bad source; afterwards it
                // means the stream died mid-track — retry on a different one.
                if (!settled) fail(`HLS error: ${data.details ?? 'fatal'}`);
                else switchToNext();
              });
              hls.on(HlsJs.Events.LEVEL_LOADED, () => {
                // a real segment list arrived; give the element a moment to be
                // playable instead of trusting manifest-parsed alone
                window.setTimeout(() => {
                  if (settled) return;
                  if (audio.readyState >= 2) parsed();
                  else if (manifestParsed && (hls.currentLevel ?? -1) < 0) {
                    fail('the HLS stream has no playable level');
                  }
                }, 1_500);
              });
              hls.loadSource(url);
              hls.attachMedia(audio);
            });
            // hls.js can need a nudge: a paused element with a loaded source
            // sometimes only reports canplay after an explicit play() attempt.
            if (audio.readyState < 2 && !handoff?.startPaused) {
              try {
                await audio.play();
                audio.pause();
              } catch {
                /* the real play() below decides */
              }
            }
            attached = true;
          }
        } catch (err) {
          if (token !== loadToken.current) throw err;
          /* hls.js missing or unusable — Safari plays HLS natively */
        }
        if (attached) {
          const probe = waitForPlayable(audio, budget);
          try {
            await probe.promise;
          } catch (err) {
            probe.cancel();
            throw err;
          }
          return;
        }
        audio.src = url;
        audio.load();
      } else {
        // progressive MP3 / external file: <audio> does not need CORS to play
        audio.src = url;
        audio.load();
      }

      const probe = waitForPlayable(audio, budget);
      try {
        await probe.promise;
      } catch (err) {
        probe.cancel();
        throw err;
      }
    },
    [audio],
  );

  const loadNativeAndPlay = useCallback(
    async (track: SCTrack, opts: LoadOptions, token: number, skip: Set<string>, attempt: number): Promise<boolean> => {
      const superseded = () => token !== loadToken.current;
      const tried: string[] = [];
      try {
        await ensureNativeAudio();
      } catch {
        // Native setup is optional; let the established HTML player take over.
        nativeDisabledRef.current = true;
        return false;
      }
      if (superseded()) return true;

      releaseSource();
      await clearNativeQueue();
      if (superseded()) return true;
      nativePlaybackRef.current.active = true;
      attemptingRef.current = true;
      skipRef.current = skip;

      try {
        const full = await hydrateTrack(track, { force: opts.forceFresh === true }).catch(() => track);
        if (superseded()) return true;
        const chain = await buildAudioChain(full);
        const candidates = [
          ...chain.filter((candidate) => candidate.kind === 'progressive'),
          ...chain.filter((candidate) => candidate.kind === 'file'),
          ...chain.filter((candidate) => candidate.kind === 'hls'),
        ];
        if (candidates.length === 0) return false;

        const base = queueRef.current.length > 0 ? queueRef.current.slice() : [full];
        let listIndex = indexRef.current;
        if (base[listIndex]?.id !== full.id) listIndex = base.findIndex((item) => item.id === full.id);
        if (listIndex < 0) {
          base.push(full);
          listIndex = base.length - 1;
        }
        nativeBaseQueueRef.current = base;
        nativePromotedTailRef.current = [];
        const tail = upNextRef.current.slice();
        const resolvedFuture = new Map<string, Promise<Awaited<ReturnType<typeof resolveNativeSource>>>>();
        const resolveFuture = (item: SCTrack) => {
          const key = `${item.id}:${item.track_authorization ?? ''}`;
          let pending = resolvedFuture.get(key);
          if (!pending) {
            pending = resolveNativeSource(item);
            resolvedFuture.set(key, pending);
          }
          return pending;
        };

        for (const sourceCandidate of candidates) {
          if (superseded()) return true;
          if (skip.has(sourceCandidate.key)) continue;
          let currentUrl: string;
          try {
            currentUrl = await sourceCandidate.resolveUrl();
          } catch {
            rememberSourceResult(full.id, sourceCandidate.key, false);
            tried.push(sourceCandidate.label);
            continue;
          }
          if (!isNativeQueueUrl(currentUrl)) {
            rememberSourceResult(full.id, sourceCandidate.key, false);
            tried.push(sourceCandidate.label);
            continue;
          }

          const targets = [
            ...base.map((item, i) => ({ item, section: 'list' as const, listIndex: i })),
            ...tail.map((item) => ({ item, section: 'tail' as const, listIndex: null })),
          ];
          const resolvedTargets = await Promise.all(targets.map(async (target) => {
            if (target.section === 'list' && target.listIndex === listIndex) {
              return {
                track: full,
                url: currentUrl,
                sourceKey: sourceCandidate.key,
                section: target.section,
                listIndex: target.listIndex,
              };
            }
            try {
              const resolved = await resolveFuture(target.item);
              if (!resolved) return null;
              return {
                track: resolved.track,
                url: resolved.url,
                sourceKey: resolved.source.key,
                section: target.section,
                listIndex: target.listIndex,
              };
            } catch {
              return null;
            }
          }));
          if (superseded()) return true;
          // Do not let an unrelated unavailable item in a long SoundCloud list
          // demote the selected song to WebView audio. That fallback has no
          // Android foreground MediaSession. Keep the selected track and every
          // natively playable list item in the native queue; hand-queued tail
          // items stay all-or-nothing so Up Next is never silently discarded.
          const unresolvedTail = targets.some((target, i) => target.section === 'tail' && resolvedTargets[i] === null);
          if (unresolvedTail) return false;
          const skippedListItems = targets.filter((target, i) => target.section === 'list' && resolvedTargets[i] === null).length;
          const nativeTargets = resolvedTargets.filter((record): record is NonNullable<typeof record> => record !== null);

          nativeQueueGenerationRef.current += 1;
          const entries: NativeQueueEntry[] = [];
          let selectedIndex = -1;
          for (const record of nativeTargets) {
            const entry = makeNativeEntry(record.track, record.url, record.sourceKey, record.section, record.listIndex);
            if (entry.section === 'list' && entry.listIndex === listIndex) selectedIndex = entries.length;
            entries.push(entry);
          }
          if (selectedIndex < 0) {
            rememberSourceResult(full.id, sourceCandidate.key, false);
            tried.push(sourceCandidate.label);
            continue;
          }
          if (shuffleRef.current && entries.length > 2) {
            const selected = entries[selectedIndex];
            const before = entries.slice(0, selectedIndex).filter((entry) => entry.section === 'list');
            const later = entries.slice(selectedIndex + 1).filter((entry) => entry.section === 'list');
            const tails = entries.filter((entry) => entry.section === 'tail');
            for (let i = later.length - 1; i > 0; i -= 1) {
              const j = Math.floor(Math.random() * (i + 1));
              [later[i], later[j]] = [later[j], later[i]];
            }
            entries.splice(0, entries.length, ...before, selected, ...later, ...tails);
            selectedIndex = before.length;
          }

          nativeQueueEntriesRef.current = entries;
          nativeQueueByIdRef.current = new Map(entries.map((entry) => [entry.assetId, entry]));
          nativeQueueIndexRef.current = selectedIndex;
          nativeUpNextIdsRef.current = entries.filter((entry) => entry.section === 'tail').map((entry) => entry.assetId);
          nativePlaybackRef.current = {
            active: true,
            assetId: entries[selectedIndex].assetId,
            playing: false,
            ended: false,
            position: Math.max(0, opts.startAt ?? 0),
            duration: (full.duration || 0) / 1000,
            sourceKey: sourceCandidate.key,
            url: currentUrl,
          };
          setPosition(Math.max(0, opts.startAt ?? 0));
          setDuration(nativePlaybackRef.current.duration);

          try {
            await NativeAudio.setRepeatMode({ mode: repeatRef.current === 'all' ? 'all' : repeatRef.current === 'one' ? 'one' : 'none' });
            const items = entries.map((entry) => ({
              assetId: entry.assetId,
              assetPath: entry.url,
              isUrl: true,
              volume: nativeOptionsRef.current.muted ? 0 : nativeOptionsRef.current.volume,
              notificationMetadata: {
                title: entry.track.title,
                artist: mediaArtist(entry.track),
                album: 'JACos',
                ...(entry.track.artwork_url ? { artworkUrl: entry.track.artwork_url } : {}),
              },
            }));
            await NativeAudio.setQueue({ items, startIndex: selectedIndex, autoPlay: true });
            const activeId = entries[selectedIndex].assetId;
            const rate = nativeOptionsRef.current.trackSpeeds[String(full.id)] ?? nativeOptionsRef.current.trackSpeeds.global ?? 1;
            await NativeAudio.setRate({ assetId: activeId, rate }).catch(() => undefined);
            if ((opts.startAt ?? 0) > 0) {
              await NativeAudio.setCurrentTime({ assetId: activeId, time: opts.startAt! }).catch(() => undefined);
              setPosition(opts.startAt!);
            }

            const baseline = Math.max(0, opts.startAt ?? 0);
            const deadline = Date.now() + (opts.patient ? PATIENT_TIMEOUT_MS : SOURCE_TIMEOUT_MS);
            while (Date.now() < deadline) {
              if (superseded()) return true;
              const playback = nativePlaybackRef.current;
              if (playback.assetId !== activeId) break;
              if (playback.ended) return true;
              if (nativeQueueErrorsRef.current.has(activeId)) break;
              if (playback.playing && playback.position >= baseline + 0.18) {
                attemptingRef.current = false;
                fallbackDepthRef.current = attempt;
                activeKeyRef.current = sourceCandidate.key;
                skipRef.current = skip;
                rememberSourceResult(full.id, sourceCandidate.key, true);
                recordPlayedTrack(full);
                setBlocked(false);
                setResumedFrom(null);
                setFailedTrack(null);
                setErrorMessage(null);
                setStatus('playing');
                statusRef.current = 'playing';
                playbackIntentRef.current = true;
                if (tried.length > 0) toast(`That stream failed — playing from a backup source (${sourceCandidate.label}).`);
                if (skippedListItems > 0) toast('Unavailable tracks will be skipped by Android media controls.');
                return true;
              }
              await new Promise((resolve) => window.setTimeout(resolve, 160));
            }
          } catch {
            /* The current URL may be incompatible with the native decoder. */
          }

          rememberSourceResult(full.id, sourceCandidate.key, false);
          tried.push(sourceCandidate.label);
          if (superseded()) return true;
          await clearNativeQueue();
          if (superseded()) return true;
          nativePlaybackRef.current.active = true;
          attemptingRef.current = true;
        }

        return false;
      } catch {
        if (superseded()) return true;
        await clearNativeQueue();
        return false;
      } finally {
        if (!superseded()) attemptingRef.current = false;
      }
    },
    [clearNativeQueue, ensureNativeAudio, makeNativeEntry, releaseSource, resolveNativeSource, setBlocked, setPosition],
  );

  const loadAndPlay = useCallback(
    async (track: SCTrack, opts: LoadOptions = {}) => {
      playbackIntentRef.current = opts.startPaused !== true;
      const token = ++loadToken.current;
      const skip = new Set(opts.skip ?? []);
      const attempt = opts.attempt ?? 0;
      const superseded = () => token !== loadToken.current;

      skipRef.current = skip;
      fallbackDepthRef.current = Math.max(fallbackDepthRef.current, attempt);
      if (attempt === 0) fallbackDepthRef.current = 0;

      attemptingRef.current = true;
      // JACo's storage bucket serves CORS headers, so opt those uploads into
      // CORS. Leave SoundCloud and third-party streams in native no-CORS mode;
      // their CDNs may not expose the headers a Web Audio graph would require.
      audio.crossOrigin = track.jacos ? 'anonymous' : null;
      // A fresh start (no saved second handed in) abandons the old spot: the
      // last session's position belongs to the last session's song.
      if (opts.startAt === undefined && attempt === 0) clearResumeEntry();
      // Mark the handoff before pausing/replacing the old source. Android may
      // tear down a background media session if it observes a real pause at
      // every track boundary, even though the queue is meant to keep playing.
      currentTrackRef.current = track;
      statusRef.current = 'loading';
      setCurrent(track);
      setStatus('loading');
      setErrorMessage(null);
      setDuration((track.duration || 0) / 1000);
      if (isAndroidNative && !nativeDisabledRef.current && !opts.forceHtml && !opts.startPaused) {
        const nativeStarted = await loadNativeAndPlay(track, opts, token, skip, attempt);
        if (nativeStarted || superseded()) return;
        nativePlaybackRef.current.active = false;
        nativePlaybackRef.current.playing = false;
        currentTimeRef.current = 0;
        setCurrentTimeState(0);
      }
      if (opts.mobileQueueHandoff && isMobileDevice()) {
        // Keep the last media resource attached while a phone resolves the next
        // queue item. Removing src here creates a long "no media" gap while the
        // page is backgrounded, which can make mobile browsers drop the native
        // audio session. Stop a manually skipped track, but do not emit a
        // redundant pause when the queue advanced because playback ended.
        try {
          if (!opts.naturalEnd && !audio.ended && !audio.paused) audio.pause();
        } catch {
          /* best effort */
        }
        try {
          hlsRef.current?.stopLoad();
        } catch {
          /* an old HLS instance may already be detached */
        }
      } else {
        releaseSource();
      }

      /**
       * Is this element already pointed at the source we just attached?
       *
       * A load that raced another one (our own probe, a stop, a second press)
       * can be left with `src === ""`; `play()` then rejects with NotSupportedError
       * and the whole press looks like "nothing happens, press again". Re-arming
       * once is cheap and turns that into a normal play.
       */
      const rearm = async () => {
        const src = audio.currentSrc || audio.getAttribute('src') || '';
        if (src) return;
        const chain = await buildAudioChain(track).catch(() => []);
        const first = chain[0];
        if (!first) throw new Error('lost the stream while preparing it');
        const url = await first.resolveUrl();
        activeKeyRef.current = first.key;
        await attachSource(track, url, first.kind, first.key, token, skip, attempt, opts.patient === true, opts);
      };

      /** `true` when sound is actually coming out. */
      const play = async (override?: { startAt?: number }): Promise<boolean> => {
        try {
          // Keep the shared element on its native output path. A
          // MediaElementAudioSourceNode permanently captures it, and a
          // cross-origin SoundCloud source without CORS then produces silence;
          // disconnecting that node cannot restore the browser's native path.
          try {
            await audio.play();
          } catch (playErr) {
            const name = playErr instanceof Error ? playErr.name : '';
            // Nothing attached (raced load) and not an autoplay refusal → re-arm.
            if ((name === 'NotSupportedError' || name === 'AbortError') && !isAutoplayBlock(playErr)) {
              await rearm();
              await audio.play();
            } else {
              throw playErr;
            }
          }
          const startAt = override?.startAt ?? opts.startAt;
          if (typeof startAt === 'number' && startAt > 1) {
            const at = startAt;
            try {
              audio.currentTime = at;
            } catch {
              /* seeking before metadata is best-effort */
            }
            // HLS and freshly-attached blobs often ignore the first seek; set
            // it again once the element knows its duration, and only if the
            // user has not already moved the playhead somewhere else.
            const reapply = () => {
              if (Math.abs(audio.currentTime - at) > 1.5 && audio.currentTime < 1) {
                try {
                  audio.currentTime = at;
                } catch {
                  /* ignore */
                }
              }
            };
            audio.addEventListener('loadedmetadata', reapply, { once: true });
            window.setTimeout(reapply, 900);
          }
          // playback actually started — remember it for the Library page
          recordPlayedTrack(track);
          setBlocked(false);
          setResumedFrom(null);
          return true;
        } catch (err) {
          if (superseded()) return false;
          // Browsers block audio that starts without a user gesture (autoplay
          // policy) and that used to be indistinguishable from "this track is
          // broken": the bar said paused forever until the page was reloaded,
          // which is the one refresh that regrants activation. Name it instead.
          const blocked = isAutoplayBlock(err);
          if (blocked) {
            setBlocked(true);
            setStatus('paused');
            setErrorMessage('Press play to start audio.');
          } else {
            setStatus('paused');
          }
          return false;
        }
      };

      const finishPreparedPaused = (): boolean => {
        if (!opts.startPaused) return false;
        const requested = opts.startAt;
        const at = typeof requested === 'number' && Number.isFinite(requested)
          ? Math.max(0, requested)
          : Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
        if (at > 0) {
          const reapply = () => {
            if (superseded()) return;
            if (Math.abs(audio.currentTime - at) > 1.5 && audio.currentTime < 1) {
              try {
                audio.currentTime = at;
              } catch {
                /* seek when metadata arrives */
              }
            }
            setPosition(at);
          };
          try {
            audio.currentTime = at;
          } catch {
            /* seek when metadata arrives */
          }
          if (audio.readyState < 1) audio.addEventListener('loadedmetadata', reapply, { once: true });
          window.setTimeout(reapply, 900);
          setPosition(at);
        } else {
          setPosition(Number.isFinite(audio.currentTime) ? audio.currentTime : 0);
        }
        attemptingRef.current = false;
        fallbackDepthRef.current = attempt;
        playbackIntentRef.current = false;
        resumeAfterForegroundRef.current = false;
        statusRef.current = 'paused';
        setStatus('paused');
        setBlocked(false);
        setResumedFrom(null);
        setPendingStart(null);
        setFailedTrack(null);
        setErrorMessage(null);
        return true;
      };

      /**
       * "It loaded but nothing happened, press it five times."
       *
       * A source can answer `canplay` and still never produce sound: the element
       * stays paused (a lost user gesture, a suspended context, a stream that
       * dies the moment it starts). That used to leave the button spinning
       * forever. Now the press escalates on its own — re-play, then the next
       * source in the chain, then an uploaded copy — so one press is enough.
       */
      const ensurePlaying = async (): Promise<boolean> => {
        for (let attemptNo = 0; attemptNo < 3; attemptNo += 1) {
          if (superseded()) return false;
          if (!audio.paused) {
            /*
             * `play()` resolved but no sound is coming out yet.
             *
             * A starved buffer keeps the element "playing" with the clock
             * frozen at 0 for as long as it takes to fill — which is the five
             * silent seconds. If the element has not advanced within a moment,
             * this source is not delivering and the next one gets the press.
             */
            if (audio.readyState >= 3 || audio.currentTime > 0.15) return true;
            await new Promise<void>((resolve) => {
              const guard = window.setTimeout(resolve, 900);
              const tick = () => {
                if (audio.currentTime > 0.15 || audio.readyState >= 3) {
                  window.clearTimeout(guard);
                  audio.removeEventListener('timeupdate', tick);
                  resolve();
                }
              };
              audio.addEventListener('timeupdate', tick);
            });
            if (superseded()) return false;
            if (audio.readyState >= 3 || audio.currentTime > 0.15) return true;
          }
          try {
            await audio.play();
            if (!audio.paused && (audio.readyState >= 3 || audio.currentTime > 0.15)) return true;
          } catch (err) {
            if (isAutoplayBlock(err)) {
              setBlocked(true);
              setStatus('paused');
              setErrorMessage('Press play to start audio.');
              return false;
            }
          }
          await new Promise((r) => window.setTimeout(r, 220));
        }
        return false;
      };

      const tried: string[] = [];
      const mobileHlsDownloadAttempts = new Set<string>();

      /**
       * Tracks that came out of likes, playlists or history were stored with
       * the signed URLs of the day they were saved, and those expire. Before
       * telling the user a song is dead, ask SoundCloud for a fresh copy of it
       * and walk the chain once more.
       */
      /**
       * Last-chance retry with freshly signed URLs.
       *
       * The old version carried `skip` forward — so the retry skipped every
       * source it had just failed on and concluded "no working source" without
       * trying anything. A reload worked because it started clean: that is
       * exactly the "refresh and press play again" bug. Now the retry clears
       * the source memory for this track and rebuilds the chain from scratch,
       * with a longer per-source timeout (a cold CDN often answers slowly the
       * first time it is asked).
       */
      const retryWithFreshTrack = (): boolean => {
        if (opts.forceFresh) return false;
        forgetTrackSource(track.id);
        void loadRef.current(track, {
          skip: new Set(['cache']),
          attempt,
          forceFresh: true,
          patient: true,
          mobileQueueHandoff: opts.mobileQueueHandoff,
          forceHtml: opts.forceHtml,
          startPaused: opts.startPaused,
          startAt: opts.startAt,
          naturalEnd: opts.naturalEnd,
        });
        return true;
      };

      try {
        /* ---- 1. the cache: instant, offline, known to have worked before ---- */
        if (!skip.has('cache')) {
          const cached = await getCachedAudio(track.id);
          if (superseded()) return;
          if (cached) {
            if (opts.mobileQueueHandoff && isMobileDevice()) releaseSource();
            const url = URL.createObjectURL(cached);
            objectUrlRef.current = url;
            activeKeyRef.current = 'cache';
            audio.src = url;
            audio.load();
            const probe = waitForPlayable(audio, 8_000);
            try {
              await probe.promise;
              if (superseded()) {
                probe.cancel();
                return;
              }
              attemptingRef.current = false;
              if (finishPreparedPaused()) return;
              await play();
              return;
            } catch {
              probe.cancel();
              if (superseded()) return;
              // a damaged cache entry must never block the track
              await removeCachedAudio(track.id);
              releaseSource();
            }
          }
        }

        /* ---- 2. the network chain, best-known source first ---- */
        // Search rows arrive without stream formats, so ask SoundCloud for the
        // full track (by id, then by permalink) before deciding it is dead.
        const full = await hydrateTrack(track, { force: opts.forceFresh === true }).catch(() => track);
        if (superseded()) return;
        const chain = await buildAudioChain(full);
        if (superseded()) return;
        // On phones, use the browser-native progressive/file path ahead of
        // hls.js. HLS segments are fetched through JavaScript/MSE, which is a
        // poor handoff target when a phone backgrounds or locks the page.
        const playbackChain = isMobileDevice()
          ? [
              ...chain.filter((candidate) => candidate.kind === 'progressive'),
              ...chain.filter((candidate) => candidate.kind === 'file'),
              ...chain.filter((candidate) => candidate.kind === 'hls'),
            ]
          : chain;
        if (chain.length === 0) {
          // No stream at all is exactly the case an uploaded copy exists for.
          // This used to pop a card saying "add a mirror" while the same song
          // sat unblocked one tap away. Try the copies *first*, and only then
          // report the failure.
          if (!track.jacos) {
            const copy = await findUnblockedCopy(full);
            if (superseded()) return;
            if (copy) {
              noteUnblockSwitch(track.id);
              toast(`“${track.title}” has no stream — playing the unblocked version by ${copy.username}.`, { ttl: 6000 });
              void loadRef.current(songToTrack(copy), {
                attempt,
                startAt: opts.startAt,
                forceHtml: opts.forceHtml,
                startPaused: opts.startPaused,
              });
              return;
            }
          }
          if (retryWithFreshTrack()) return;
          if (opts.mobileQueueHandoff && isMobileDevice()) releaseSource();
          reportFailure(track, noSourceReason(full, !!getMirrorUrl()));
          return;
        }

        for (const source of playbackChain) {
          if (superseded()) return;
          if (skip.has(source.key)) continue;
          try {
            if (opts.mobileQueueHandoff && isMobileDevice() && source.kind === 'hls') {
              // hls.js fetches/feeds segments through page JavaScript. At a
              // phone queue boundary, prefer a complete local file rather than
              // relying on those JS-managed segment requests in the background.
              let downloaded: Blob | null = null;
              mobileHlsDownloadAttempts.add(source.key);
              try {
                downloaded = await source.download();
              } catch {
                /* try native HLS streaming below if a full copy is unavailable */
              }
              if (superseded()) return;
              if (downloaded && downloaded.size > 0) {
                try {
                  releaseSource();
                  const localUrl = URL.createObjectURL(downloaded);
                  objectUrlRef.current = localUrl;
                  activeKeyRef.current = source.key;
                  audio.src = localUrl;
                  audio.load();
                  const probe = waitForPlayable(audio, 12_000);
                  try {
                    await probe.promise;
                  } catch (err) {
                    probe.cancel();
                    throw err;
                  }
                  if (superseded()) return;
                  rememberSourceResult(track.id, source.key, true);
                  attemptingRef.current = false;
                  fallbackDepthRef.current = attempt;
                  if (finishPreparedPaused()) {
                    void putCachedAudio(track.id, downloaded, { title: track.title, source: source.key });
                    return;
                  }
                  if (await play() && await ensurePlaying()) {
                    void putCachedAudio(track.id, downloaded, { title: track.title, source: source.key });
                    return;
                  }
                  rememberSourceResult(track.id, source.key, false);
                  tried.push(`${source.label} (download)`);
                } catch {
                  if (superseded()) return;
                  rememberSourceResult(track.id, source.key, false);
                  tried.push(`${source.label} (download)`);
                }
                releaseSource();
              }
            }

            const url = await source.resolveUrl();
            if (superseded()) return;
            if (opts.mobileQueueHandoff && isMobileDevice()) releaseSource();
            activeKeyRef.current = source.key;
            await attachSource(track, url, source.kind, source.key, token, skip, attempt, opts.patient === true, opts);
            if (superseded()) return;

            rememberSourceResult(track.id, source.key, true);
            if (tried.length > 0) {
              toast(`That stream failed — playing from a backup source (${source.label}).`);
            }
            attemptingRef.current = false;
            fallbackDepthRef.current = attempt;
            if (finishPreparedPaused()) return;
            if (await play()) {
              if (await ensurePlaying()) {
                // Opportunistic whole-file downloads compete with the live
                // stream for the phone's radio and may be throttled on lock.
                // Keep that optimization to foreground desktop playback only.
                if (!isMobileDevice() && document.visibilityState === 'visible') {
                  void cacheTrackAudio(full, source).catch(() => null);
                }
                return;
              }
            }
            // loaded but silent: give the next source this press
            rememberSourceResult(track.id, source.key, false);
            tried.push(source.label);
            releaseSource();
          } catch {
            if (superseded()) return;
            rememberSourceResult(track.id, source.key, false);
            tried.push(source.label);
            releaseSource();
          }
        }

        if (superseded()) return;

        /* ---- 3. last resort: download the audio and play it from memory ---- */
        // Streaming can fail while downloading works (HLS quirks, CORS on
        // media, half-broken presets). Join the file ourselves, play the blob
        // and keep it in the cache so this track never has to be fetched again.
        for (const source of playbackChain) {
          if (superseded()) return;
          if (skip.has(source.key)) continue;
          if (opts.mobileQueueHandoff && isMobileDevice() && mobileHlsDownloadAttempts.has(source.key)) continue;
          try {
            const blob = await source.download();
            if (superseded()) return;
            if (!blob || blob.size === 0) continue;
            const url = URL.createObjectURL(blob);
            objectUrlRef.current = url;
            activeKeyRef.current = `${source.key} (download)`;
            audio.src = url;
            audio.load();
            const probe = waitForPlayable(audio, 12_000);
            try {
              await probe.promise;
            } catch (err) {
              probe.cancel();
              releaseSource();
              throw err;
            }
            if (superseded()) return;
            rememberSourceResult(track.id, source.key, true);
            // Silence is not a feature: the old version announced this and then
            // started the song from 0:00, which read as "the song paused and
            // jumped to the beginning" for no reason. Resuming from where the
            // listener already was makes the swap inaudible, so there is
            // nothing to announce.
            const resumeAt = resumeFromSeconds(audio);
            // keep what we just downloaded
            void putCachedAudio(track.id, blob, { title: track.title, source: source.key });
            attemptingRef.current = false;
            /* this path is a *recovery*: always come back to where the failure
               happened, not to the top of the file */
            if (finishPreparedPaused()) return;
            if (await play({ startAt: resumeAt ?? (audio.currentTime > 1 ? audio.currentTime : undefined) })) {
              if (await ensurePlaying()) return;
            }
            releaseSource();
          } catch {
            if (superseded()) return;
            releaseSource();
          }
        }

        if (superseded()) return;

        /* ---- 4. somebody else's unblocked copy of this song ---- */
        // Whatever went wrong — blocked region, dead CDN, no stream at all — an
        // uploaded copy is the answer if one exists. This runs on *every*
        // failure, not only on "SoundCloud refuses this track", because from the
        // listener's side the two are the same thing: it did not play.
        if (!track.jacos) {
          const copy = await findUnblockedCopy(full);
          if (superseded()) return;
          if (copy) {
            // Remember that this happened, but do not make it permanent: the
            // original gets tried again next time (see `noteUnblockSwitch`).
            noteUnblockSwitch(track.id);
            toast(`“${track.title}” would not play — playing the unblocked version by ${copy.username}.`, { ttl: 6000 });
            void loadRef.current(songToTrack(copy), {
              attempt,
              startAt: opts.startAt,
              forceHtml: opts.forceHtml,
              startPaused: opts.startPaused,
            });
            return;
          }
        }

        if (retryWithFreshTrack()) return;
        reportFailure(
          track,
          `No working source for “${track.title}” — tried ${tried.length} of ${chain.length} (${tried.join(', ')}).`,
        );
      } catch (err) {
        if (superseded()) return;
        // even a thrown error gets one last chance at an unblocked copy
        if (!track.jacos) {
          const copy = await findUnblockedCopy(track).catch(() => null);
          if (copy && !superseded()) {
            noteUnblockSwitch(track.id);
            toast(`“${track.title}” would not play — playing the unblocked version by ${copy.username}.`, { ttl: 6000 });
            void loadRef.current(songToTrack(copy), {
              attempt,
              startAt: opts.startAt,
              forceHtml: opts.forceHtml,
              startPaused: opts.startPaused,
            });
            return;
          }
        }
        if (superseded()) return;
        if (opts.mobileQueueHandoff && isMobileDevice()) releaseSource();
        const message = err instanceof Error ? err.message : 'Could not load this track.';
        playbackIntentRef.current = false;
        resumeAfterForegroundRef.current = false;
        setStatus('error');
        setErrorMessage(message);
      } finally {
        if (!superseded()) attemptingRef.current = false;
      }
    },
    [attachSource, audio, isAndroidNative, loadNativeAndPlay, releaseSource, reportFailure],
  );

  loadRef.current = loadAndPlay;

  const handleNativePlaybackError = useCallback((assetId: string, _message: string) => {
    const native = nativePlaybackRef.current;
    const track = currentTrackRef.current;
    if (!native.active || native.assetId !== assetId || attemptingRef.current || !track || !playbackIntentRef.current) return;
    if (fallbackDepthRef.current >= MAX_FALLBACKS) {
      native.playing = false;
      playbackIntentRef.current = false;
      statusRef.current = 'error';
      void NativeAudio.pause({ assetId }).catch(() => undefined);
      reportFailure(track, 'The native stream failed and no backup source could start. Try again or check your connection.');
      return;
    }
    const nextSkip = new Set(skipRef.current);
    if (native.sourceKey) nextSkip.add(native.sourceKey);
    skipRef.current = nextSkip;
    toast('Native stream failed — switching to a backup source…');
    void loadRef.current(track, {
      skip: nextSkip,
      attempt: fallbackDepthRef.current + 1,
      startAt: native.position > 2 ? native.position : undefined,
    });
  }, [reportFailure]);
  nativePlaybackErrorRef.current = handleNativePlaybackError;

  const addNativeTail = useCallback(async (track: SCTrack, insertFirst: boolean) => {
    const resolved = await resolveNativeSource(track);
    if (!nativePlaybackRef.current.active) {
      const item = resolved?.track ?? track;
      const next = insertFirst ? [item, ...upNextRef.current] : [...upNextRef.current, item];
      upNextRef.current = next;
      setUpNextState(next);
      persistUpNext(next);
      return true;
    }
    if (!resolved) {
      // Keep the item in Up next and switch this session to the HTML path, where
      // the full SoundCloud/mirror/unblocked-copy fallback chain can resolve it
      // when it plays. Do not silently drop a track from the listener's queue.
      const next = insertFirst ? [track, ...upNextRef.current] : [...upNextRef.current, track];
      upNextRef.current = next;
      setUpNextState(next);
      persistUpNext(next);
      nativeUpNextIdsRef.current = insertFirst
        ? [null, ...nativeUpNextIdsRef.current]
        : [...nativeUpNextIdsRef.current, null];
      const currentTrack = currentTrackRef.current;
      const native = nativePlaybackRef.current;
      const at = native.position;
      const shouldResume = playbackIntentRef.current && !native.ended;
      if (currentTrack) {
        // Invalidate any in-flight native queue preparation before clearing it.
        // The browser path can retain the requested item and use the full source
        // fallback chain; a paused player stays paused across this handoff.
        const handoffToken = ++loadToken.current;
        playbackIntentRef.current = shouldResume;
        attemptingRef.current = true;
        statusRef.current = 'loading';
        setStatus('loading');
        void clearNativeQueue().then(() => {
          if (loadToken.current !== handoffToken || currentTrackRef.current?.id !== currentTrack.id) return;
          void loadAndPlay(currentTrack, {
            startAt: at,
            forceHtml: true,
            startPaused: !shouldResume,
          });
        });
      }
      return true;
    }
    const pending = nativeQueueEntriesRef.current.filter((entry) => entry.section === 'tail' && !entry.promoted);
    const insertAt = insertFirst && pending.length > 0
      ? nativeQueueEntriesRef.current.findIndex((entry) => entry.assetId === pending[0].assetId)
      : nativeQueueEntriesRef.current.length;
    const entry = makeNativeEntry(resolved.track, resolved.url, resolved.source.key, 'tail', null);
    const volume = nativeOptionsRef.current.muted ? 0 : nativeOptionsRef.current.volume;
    try {
      await NativeAudio.queueAdd({
        index: Math.max(0, insertAt),
        items: [{
          assetId: entry.assetId,
          assetPath: entry.url,
          isUrl: true,
          volume,
          notificationMetadata: {
            title: entry.track.title,
            artist: mediaArtist(entry.track),
            album: 'JACos',
            ...(entry.track.artwork_url ? { artworkUrl: entry.track.artwork_url } : {}),
          },
        }],
      });
    } catch {
      toast(`Could not add “${track.title}” to the native queue.`);
      return false;
    }

    const entries = nativeQueueEntriesRef.current.slice();
    entries.splice(Math.max(0, insertAt), 0, entry);
    nativeQueueEntriesRef.current = entries;
    nativeQueueByIdRef.current = new Map(entries.map((item) => [item.assetId, item]));
    nativeUpNextIdsRef.current = entries.filter((item) => item.section === 'tail' && !item.promoted).map((item) => item.assetId);
    const existing = upNextRef.current;
    const next = insertFirst ? [resolved.track, ...existing] : [...existing, resolved.track];
    upNextRef.current = next;
    setUpNextState(next);
    persistUpNext(next);
    return true;
  }, [clearNativeQueue, loadAndPlay, makeNativeEntry, resolveNativeSource]);

  /* ---------------- up next (the editable tail of the queue) ---------------- */

  const setUpNext = useCallback((tracks: SCTrack[]) => {
    upNextRef.current = tracks;
    setUpNextState(tracks);
    persistUpNext(tracks);
  }, []);

  const playNext = useCallback(
    (track: SCTrack) => {
      if (!isFullTrack(track)) return;
      if (currentTrackRef.current?.id === track.id) return;
      if (nativePlaybackRef.current.active) {
        void addNativeTail(track, true).then((added) => {
          if (added) toast(`Playing “${track.title}” next.`);
        });
        return;
      }
      const next = [track, ...upNextRef.current];
      setUpNext(next);
      toast(`Playing “${track.title}” next.`);
    },
    [addNativeTail, setUpNext],
  );

  const addToQueue = useCallback(
    (track: SCTrack) => {
      if (!isFullTrack(track)) return;
      if (upNextRef.current.some((t) => t.id === track.id)) {
        toast(`“${track.title}” is already in the queue.`);
        return;
      }
      if (nativePlaybackRef.current.active) {
        void addNativeTail(track, false).then((added) => {
          if (added) toast(`Added “${track.title}” to the queue.`);
        });
        return;
      }
      setUpNext([...upNextRef.current, track]);
      toast(`Added “${track.title}” to the queue.`);
    },
    [addNativeTail, setUpNext],
  );

  const removeFromQueue = useCallback(
    (index: number) => {
      if (nativePlaybackRef.current.active) {
        const assetId = nativeUpNextIdsRef.current[index];
        if (assetId === undefined) return;
        if (assetId === null) {
          const next = upNextRef.current.filter((_, i) => i !== index);
          nativeUpNextIdsRef.current = nativeUpNextIdsRef.current.filter((_, i) => i !== index);
          upNextRef.current = next;
          setUpNextState(next);
          persistUpNext(next);
          return;
        }
        void NativeAudio.queueRemove({ assetId }).then(() => {
          const before = nativeQueueEntriesRef.current;
          const removedAt = before.findIndex((entry) => entry.assetId === assetId);
          const entries = before.filter((entry) => entry.assetId !== assetId);
          nativeQueueEntriesRef.current = entries;
          nativeQueueByIdRef.current = new Map(entries.map((entry) => [entry.assetId, entry]));
          nativeQueueErrorsRef.current.delete(assetId);
          // The queue can advance while queueRemove is in flight. Remove by the
          // stable asset ID instead of the stale Up Next row index.
          const upNextAt = nativeUpNextIdsRef.current.indexOf(assetId);
          if (upNextAt >= 0) {
            nativeUpNextIdsRef.current = nativeUpNextIdsRef.current.filter((id) => id !== assetId);
            const next = upNextRef.current.filter((_, i) => i !== upNextAt);
            upNextRef.current = next;
            setUpNextState(next);
            persistUpNext(next);
          }
          if (removedAt >= 0 && removedAt < nativeQueueIndexRef.current && nativeQueueIndexRef.current > 0) {
            nativeQueueIndexRef.current -= 1;
          }
          void NativeAudio.unload({ assetId }).catch(() => undefined);
        }).catch(() => toast('Could not remove that track from the native queue.'));
        return;
      }
      setUpNext(upNextRef.current.filter((_, i) => i !== index));
    },
    [setUpNext],
  );

  const clearUpNext = useCallback(() => {
    if (!nativePlaybackRef.current.active) {
      setUpNext([]);
      return;
    }
    const tracksAtClick = upNextRef.current.slice();
    const ids = nativeUpNextIdsRef.current.filter((assetId): assetId is string => typeof assetId === 'string');
    const token = loadToken.current;
    const generation = nativeQueueGenerationRef.current;
    void (async () => {
      for (const assetId of ids) {
        try {
          await NativeAudio.queueRemove({ assetId });
          await NativeAudio.unload({ assetId });
        } catch { /* best effort */ }
      }
      // Do not let a slow clear operation overwrite a newly selected queue.
      if (loadToken.current !== token || nativeQueueGenerationRef.current !== generation) return;
      const removed = new Set(ids);
      const entries = nativeQueueEntriesRef.current.filter((entry) => !removed.has(entry.assetId));
      nativeQueueEntriesRef.current = entries;
      nativeQueueByIdRef.current = new Map(entries.map((entry) => [entry.assetId, entry]));
      for (const assetId of ids) nativeQueueErrorsRef.current.delete(assetId);

      // Clear exactly the rows present when the user pressed Clear. Tracks
      // added while native removals were in flight stay queued.
      const removeCounts = new Map<SCTrack, number>();
      for (const track of tracksAtClick) removeCounts.set(track, (removeCounts.get(track) ?? 0) + 1);
      const currentIds = nativeUpNextIdsRef.current;
      const next: SCTrack[] = [];
      const nextIds: Array<string | null> = [];
      upNextRef.current.forEach((track, i) => {
        const count = removeCounts.get(track) ?? 0;
        if (count > 0) {
          removeCounts.set(track, count - 1);
          return;
        }
        next.push(track);
        if (nativePlaybackRef.current.active) nextIds.push(currentIds[i] ?? null);
      });
      nativeUpNextIdsRef.current = nativePlaybackRef.current.active ? nextIds : [];
      upNextRef.current = next;
      setUpNextState(next);
      persistUpNext(next);
    })();
  }, [setUpNext]);

  const jumpTo = useCallback(
    (index: number) => {
      const tail = upNextRef.current;
      if (index < 0 || index >= tail.length) return;
      if (nativePlaybackRef.current.active) {
        const assetId = nativeUpNextIdsRef.current[index];
        if (assetId === undefined) return;
        if (assetId !== null) {
          const skippedIds = nativeUpNextIdsRef.current
            .slice(0, index)
            .filter((id): id is string => typeof id === 'string');
          void (async () => {
            for (const skippedId of skippedIds) await NativeAudio.queueRemove({ assetId: skippedId });
            if (skippedIds.length > 0) {
              const skipped = new Set(skippedIds);
              const entries = nativeQueueEntriesRef.current.filter((entry) => !skipped.has(entry.assetId));
              nativeQueueEntriesRef.current = entries;
              nativeQueueByIdRef.current = new Map(entries.map((entry) => [entry.assetId, entry]));
              for (const skippedId of skippedIds) nativeQueueErrorsRef.current.delete(skippedId);
            }
            const remaining = tail.slice(index);
            nativeUpNextIdsRef.current = nativeUpNextIdsRef.current.slice(index);
            upNextRef.current = remaining;
            setUpNextState(remaining);
            persistUpNext(remaining);
            await NativeAudio.queueSelect({ assetId });
          })().catch(() => toast('Could not start that queued track.'));
          return;
        }
        // A deferred item has no native URL. Fall through to the shared
        // loader, which switches to HTML playback and retains JACos fallbacks.
      }
      const track = tail[index];
      setUpNext(tail.slice(index + 1));
      // Splice the picked track in as the queue's *current* entry so next/prev
      // and the source label keep pointing at the right list. The old current
      // track stays in history (index - 1) so Prev still works.
      const q = queueRef.current;
      const cut = Math.max(0, indexRef.current + 1);
      const extended = [...q.slice(0, cut), track, ...q.slice(cut)];
      setQueue(extended);
      setIndex(cut);
      queueRef.current = extended;
      indexRef.current = cut;
      void loadAndPlay(track, isMobileDevice() ? { mobileQueueHandoff: true } : undefined);
    },
    [loadAndPlay, setUpNext],
  );

  const playQueue = useCallback(
    (tracks: SCTrack[], startIndex: number, src: PlaySource, options?: { shuffle?: boolean }) => {
      // A list that arrived malformed must never take the page down with it.
      const list = Array.isArray(tracks) ? tracks : [];
      let playable = list.filter(isFullTrack);
      if (playable.length === 0) {
        toast('No streamable tracks in this list.');
        return;
      }
      // A normal playlist selection follows the playlist order, even if shuffle
      // was left on from another source. The Shuffle All actions opt in explicitly.
      if (src.type === 'playlist' || src.type === 'local') {
        const shouldShuffle = options?.shuffle === true;
        shuffleRef.current = shouldShuffle;
        setShuffle(shouldShuffle);
        writeString('shuffle', shouldShuffle ? '1' : '0');
      }
      const fullIndex = list.filter(isFullTrack).indexOf(list[startIndex] as SCTrack);
      let clamped = Math.max(0, Math.min(playable.length - 1, fullIndex === -1 ? 0 : fullIndex));
      setQueue(playable);
      setIndex(clamped);
      queueRef.current = playable;
      indexRef.current = clamped;
      setSource(src);
      // a new list replaces whatever was queued by hand from the old one
      upNextRef.current = [];
      setUpNextState([]);
      persistUpNext([]);
      const wanted = playable[clamped];
      const already = currentTrackRef.current;
      /*
       * Pressing a song in a list plays it. If it is already the current track
       * and paused, resume instead of reloading (that keeps your place); if it
       * is the current track and *playing*, leave it alone — the toggle lives on
       * the row's own button and in the player bar, not in the list press.
       */
      if (sameTrack(already, wanted) && status !== 'error') {
        if (nativePlaybackRef.current.active) {
          // The track is the same but the native queue may be a different list.
          void loadAndPlay(wanted, { startAt: getPlaybackPosition() });
          return;
        }
        // already the current song: never reload it. Playing means "leave it
        // alone", paused means "carry on from where it was".
        if (audio.paused && status !== 'loading') {
          playbackIntentRef.current = true;
          void audio.play().catch(() => {
            /* the next press is the gesture */
          });
        }
        return;
      }
      void loadAndPlay(wanted);
    },
    [audio, getPlaybackPosition, loadAndPlay, status],
  );

  const next = useCallback((naturalEnd = false) => {
    if (nativePlaybackRef.current.active) {
      void NativeAudio.queueNext().catch(() => undefined);
      return;
    }
    const handoff = isMobileDevice() ? { mobileQueueHandoff: true, naturalEnd } : undefined;
    const q = queueRef.current;
    if (q.length === 0) return;
    if (shuffleRef.current && q.length > 1) {
      let n = indexRef.current;
      while (n === indexRef.current) n = Math.floor(Math.random() * q.length);
      setIndex(n);
      indexRef.current = n;
      void loadAndPlay(q[n], handoff);
      return;
    }
    const n = indexRef.current + 1;
    if (n < q.length) {
      setIndex(n);
      indexRef.current = n;
      void loadAndPlay(q[n], handoff);
      return;
    }
    // queue finished: play the hand-queued tail before repeating anything
    const tail = upNextRef.current;
    if (tail.length > 0) {
      const [head, ...rest] = tail;
      upNextRef.current = rest;
      setUpNextState(rest);
      persistUpNext(rest);
      const extended = [...q, head];
      queueRef.current = extended;
      setQueue(extended);
      indexRef.current = extended.length - 1;
      setIndex(indexRef.current);
      void loadAndPlay(head, handoff);
      return;
    }
    if (repeatRef.current === 'all') {
      indexRef.current = 0;
      setIndex(0);
      void loadAndPlay(q[0], handoff);
    } else {
      playbackIntentRef.current = false;
      resumeAfterForegroundRef.current = false;
      setStatus('paused');
      audio.pause();
    }
  }, [audio, loadAndPlay]);

  const prev = useCallback(() => {
    if (nativePlaybackRef.current.active) {
      const native = nativePlaybackRef.current;
      const assetId = native.assetId;
      if (!assetId) return;
      if (native.position > 3) {
        void NativeAudio.setCurrentTime({ assetId, time: 0 }).then(() => {
          native.ended = false;
          setPosition(0);
        }).catch(() => undefined);
      } else {
        void NativeAudio.queuePrevious().catch(() => {
          void NativeAudio.setCurrentTime({ assetId, time: 0 }).then(() => {
            native.ended = false;
            setPosition(0);
          }).catch(() => undefined);
        });
      }
      return;
    }
    if (audio.currentTime > 3) {
      audio.currentTime = 0;
      return;
    }
    const q = queueRef.current;
    const n = indexRef.current - 1;
    if (n >= 0) {
      setIndex(n);
      void loadAndPlay(q[n], isMobileDevice() ? { mobileQueueHandoff: true } : undefined);
    } else {
      audio.currentTime = 0;
    }
  }, [audio, loadAndPlay, setPosition]);

  /* ---------------- honest play counting ---------------- */
  /*
   * A play counts only when at least three quarters of the track have been
   * actually *heard*.
   * We accumulate real elapsed playback time (wall clock while playing, capped
   * so a stalled stream doesn't count) instead of looking at `currentTime`,
   * because dragging the timeline to the end would otherwise register a play
   * without a single second of listening.
   */
  /** seconds listened since the last flush to the account */
  const spentRef = useRef(0);
  const listenedRef = useRef<{ trackId: number; seconds: number; counted: boolean; last: number }>({
    trackId: 0,
    seconds: 0,
    counted: false,
    last: 0,
  });

  useEffect(() => {
    const reset = () => {
      listenedRef.current = {
        trackId: currentTrackRef.current?.id ?? 0,
        seconds: 0,
        counted: false,
        last: Date.now(),
      };
    };
    reset();

    const tick = () => {
      const state = listenedRef.current;
      const track = currentTrackRef.current;
      if (!track) return;
      if (state.trackId !== track.id) {
        listenedRef.current = { trackId: track.id, seconds: 0, counted: false, last: Date.now() };
        return;
      }
      const now = Date.now();
      const delta = Math.min(1.5, Math.max(0, (now - state.last) / 1000));
      state.last = now;
      const native = nativePlaybackRef.current;
      if (native.active ? !native.playing : audio.paused || audio.ended || audio.readyState < 2) return;
      state.seconds += delta;
      // Listening time is *all* the time sound is coming out, not only the
      // songs that reach 75%: a track you stopped halfway still had your ears.
      spentRef.current += delta;

      const playbackDuration = getPlaybackDuration();
      const total =
        Number.isFinite(playbackDuration) && playbackDuration > 0 ? playbackDuration : (track.duration || 0) / 1000;
      /*
       * What counts as "played": three quarters of the song, actually heard.
       *
       * It has been 50%, then a third, then 20 seconds — each one a different
       * way of saying "almost anything counts". The number people care about is
       * how much of a song you sat through, so it is 75% now, and it is measured
       * in listened seconds: skipping past the middle does not count, because the
       * seconds either side are what add up. Playback speed does not change it —
       * the counter watches the clock, not the playhead, so a 3× listen still has
       * to last three quarters of the track's length.
       */
      const enough = total > 0 ? total * 0.75 : Infinity;
      if (!state.counted && total > 0 && state.seconds >= enough) {
        state.counted = true;
        if (isSignedIn()) void recordPlayForAccount(track, 0);
        else recordQualifiedPlay(track);
        // JACo's songs count as *your* plays too — same as a SoundCloud one,
        // instead of waiting for the very end of the file. Signed-in counts are
        // returned by Supabase; they are not first committed to browser storage.
      }
    };

    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [audio, current, getPlaybackDuration]);

  const handleNativeComplete = useCallback((assetId: string) => {
    const native = nativePlaybackRef.current;
    if (!native.active || native.assetId !== assetId) return;
    if (upNextRef.current.length > 0) {
      const [head, ...rest] = upNextRef.current;
      upNextRef.current = rest;
      setUpNextState(rest);
      persistUpNext(rest);
      const extended = [...queueRef.current, head];
      queueRef.current = extended;
      setQueue(extended);
      indexRef.current = extended.length - 1;
      setIndex(indexRef.current);
      void loadRef.current(head);
      return;
    }
    const track = currentTrackRef.current;
    const finalPosition = native.duration > 0 ? Math.max(native.position, native.duration) : native.position;
    native.position = finalPosition;
    native.playing = false;
    native.ended = true;
    playbackIntentRef.current = false;
    resumeAfterForegroundRef.current = false;
    statusRef.current = 'paused';
    setStatus('paused');
    setPosition(finalPosition);
    if (
      track &&
      !listenedRef.current.counted &&
      native.duration > 0 &&
      finalPosition >= native.duration * 0.75
    ) {
      listenedRef.current.counted = true;
      if (isSignedIn()) void recordPlayForAccount(track);
      else recordQualifiedPlay(track);
    }
  }, [setPosition]);
  nativeCompleteRef.current = handleNativeComplete;

  /* ---------------- listening time ---------------- */

  /**
   * Seconds actually listened, sent to the account.
   *
   * The leaderboard ranks *time spent listening*, which is not the same as the
   * number of songs started: a four-minute song listened to twice is eight
   * minutes, two one-minute songs are two minutes. This accumulates real
   * elapsed playback (the same clock the play counter uses, so a stalled or
   * paused stream adds nothing) and flushes it every half minute while
   * playing, plus once on pause, on a hidden tab and on unload.
   */
  useEffect(() => {
    let flushing = false;
    const flush = () => {
      if (flushing) return;
      const seconds = Math.floor(spentRef.current);
      if (seconds < 5) return;
      flushing = true;
      void addListenTime(seconds).then((total: number | null) => {
        if (total !== null) {
          spentRef.current = Math.max(0, spentRef.current - seconds);
          announceSocialChange();
        }
        // If the account RPC fails, keep these seconds in memory only and try
        // again while the current page remains open.
      }).finally(() => {
        flushing = false;
      });
    };
    const timer = window.setInterval(() => {
      if (!isPlaybackPaused() && !isPlaybackEnded()) flush();
    }, 30_000);
    const onHide = () => flush();
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    audio.addEventListener('pause', onHide);
    window.addEventListener('pagehide', onHide);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.clearInterval(timer);
      audio.removeEventListener('pause', onHide);
      window.removeEventListener('pagehide', onHide);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      flush();
    };
  }, [audio, isPlaybackPaused, isPlaybackEnded]);

  /* ---------------- continue where you left off ---------------- */

  // Save the spot (throttled by the audio element's own timeupdate cadence).
  useEffect(() => {
    const save = () => {
      const t = currentTrackRef.current;
      // A spot is only worth keeping if listening had actually started. The old
      // rule (>5 s of playhead) still matched a *stale* playhead from the last
      // track, so opening a song and reading its page put you 10 seconds in
      // before you pressed anything. Only real playback counts now.
      const at = getPlaybackPosition();
      const total = getPlaybackDuration();
      if (!t || !Number.isFinite(at)) return;
      if (at < 5 || listenedRef.current.seconds < 3) return;
      if (isPlaybackEnded() || isPlaybackPaused()) return;
      saveResumeEntry(
        t.id,
        at,
        Number.isFinite(total) && total > 0 ? total : (t.duration || 0) / 1000,
        t,
      );
    };
    const timer = window.setInterval(save, 1_000);
    window.addEventListener('pagehide', save);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('pagehide', save);
      save();
    };
  }, [getPlaybackPosition, getPlaybackDuration, isPlaybackEnded, isPlaybackPaused]);

  /**
   * Attach a track's audio and park the playhead at `at`, without starting
   * playback. Used when restoring the last session: the element needs a source
   * for `currentTime` to mean anything, and the bar should show the restored
   * second immediately.
   */
  const primeAt = useCallback(
    async (track: SCTrack, at: number) => {
      try {
        const chain = await buildAudioChain(track).catch(() => []);
        const cached = await getCachedAudio(track.id).catch(() => null);
        releaseSource();
        if (cached) {
          const url = URL.createObjectURL(cached);
          objectUrlRef.current = url;
          activeKeyRef.current = 'cache';
          audio.src = url;
        } else if (chain[0]) {
          const url = await chain[0].resolveUrl();
          activeKeyRef.current = chain[0].key;
          audio.src = url;
        } else {
          // no source yet: show the restored second anyway, so the UI is right
          setPendingStart(at);
          return;
        }
        audio.load();
        const apply = () => {
          try {
            audio.currentTime = Math.min(at, Math.max(0, (audio.duration || Infinity) - 0.5));
          } catch {
            /* duration not known yet — the loadedmetadata retry will fix it */
          }
        };
        if (audio.readyState >= 1) apply();
        else audio.addEventListener('loadedmetadata', apply, { once: true });
        setPendingStart(null);
      } catch {
        /* restoring is a convenience, never a reason to fail the boot */
      }
    },
    [audio, releaseSource],
  );

  /**
   * Offer the last session's track again — paused, at 0:00.
   *
   * It used to restore the saved second too, and that was the bug the user kept
   * hitting: press play on a song and it started 40 seconds in, because the app
   * remembered where the *last* listen stopped. A song starts at the beginning,
   * always. The track is still offered (so a refresh does not lose it), it just
   * begins from 0:00 like any other play.
   */
  const resumeLastSession = useCallback(async () => {
    if (resumeAppliedRef.current) return;
    resumeAppliedRef.current = true;
    const entry = getResumeEntry();
    if (!entry) return;
    const ageDays = (Date.now() - entry.updatedAt) / 86_400_000;
    if (ageDays > 30) {
      clearResumeEntry();
      return;
    }
    try {
      // Prefer the stored copy: a JACo's upload cannot be looked up on
      // SoundCloud at all, and its id is negative, so the old lookup always
      // failed for exactly the songs that most needed restoring.
      const stored = entry.track && entry.track.id === entry.trackId ? entry.track : null;
      const track = stored ?? (await getTrackById(entry.trackId).catch(() => null));
      if (!track) return;
      setCurrent(track);
      currentTrackRef.current = track;
      setDuration(Number.isFinite(entry.duration) && entry.duration > 0 ? entry.duration : (track.duration || 0) / 1000);
      setStatus('paused');
      /*
       * A refresh puts you back exactly where you were: same song, same
       * second, paused, with "Resume at 0:43" and one press to continue.
       *
       * This is the *only* place a saved position is used. Pressing a song
       * anywhere in the app always starts it at 0:00 — that was the other
       * complaint ("it remembered where I was when I pressed play") — because a
       * fresh press clears the saved spot on its way through `loadAndPlay`.
       */
      const at = Math.max(0, entry.position);
      setResumedFrom(at > 0 ? at : null);
      setPendingStart(at > 0 ? at : null);
      setQueue([track]);
      setIndex(0);
      setSource({ type: 'single', id: track.id, title: 'Resumed' });
      // load the audio (paused) so seeking and the duration are real
      void primeAt(track, at);
    } catch {
      /* offline, or the track is gone — resuming is a convenience, never a
         reason to fail the boot */
    }
  }, []);

  const dismissResume = useCallback(() => {
    clearResumeEntry();
    setResumedFrom(null);
  }, []);

  // A page unload is the one save that must not be missed. The interval save
  // covers a normal refresh, but a closed tab can be killed before it ticks.
  useEffect(() => {
    const save = () => {
      const t = currentTrackRef.current;
      if (!t || !Number.isFinite(audio.currentTime) || audio.currentTime < 5) return;
      if (audio.paused || audio.ended) return;
      saveResumeEntry(t.id, audio.currentTime, Number.isFinite(audio.duration) ? audio.duration : 0, t);
    };
    window.addEventListener('pagehide', save);
    return () => window.removeEventListener('pagehide', save);
  }, [audio]);

  /** Pause the native media element. */
  const pauseNow = useCallback(() => {
    playbackIntentRef.current = false;
    resumeAfterForegroundRef.current = false;
    statusRef.current = 'paused';
    setStatus('paused');
    if (nativePlaybackRef.current.active && nativePlaybackRef.current.assetId) {
      nativePlaybackRef.current.playing = false;
      void NativeAudio.pause({ assetId: nativePlaybackRef.current.assetId }).catch(() => undefined);
      return;
    }
    audio.pause();
  }, [audio]);

  const toggle = useCallback(() => {
    if (!current) return;
    // a press while the track is still being fetched is not a pause: pausing a
    // load is what made the first press "do nothing" and the second one work
    if (status === 'loading') return;
    // pressing play on a failed track retries the whole source chain
    if (status === 'error') {
      void loadAndPlay(current);
      return;
    }
    if (status === 'playing') {
      pauseNow();
      return;
    }
    // resuming a restored session: load the source, then jump to the saved second
    if (resumedFrom !== null) {
      const at = resumedFrom;
      void loadAndPlay(current, { startAt: at });
      return;
    }
    const native = nativePlaybackRef.current;
    if (native.active) {
      const assetId = native.assetId;
      if (!assetId) return;
      const total = native.duration || (current.duration || 0) / 1000;
      playbackIntentRef.current = true;
      const previousError = nativeQueueErrorsRef.current.get(assetId);
      if (previousError) {
        nativePlaybackErrorRef.current(assetId, previousError);
        return;
      }
      void (async () => {
        try {
          if (native.ended || (total > 0 && native.position >= total - 0.35)) {
            await NativeAudio.setCurrentTime({ assetId, time: 0 });
            setPosition(0);
            native.ended = false;
          }
          await NativeAudio.resume({ assetId });
          setBlocked(false);
        } catch {
          playbackIntentRef.current = false;
          native.playing = false;
          statusRef.current = 'paused';
          setStatus('paused');
        }
      })();
      return;
    }
    // A finished song played from the beginning, not from its last second: the
    // element is parked at the end, so `play()` would do nothing at all.
    const total = Number.isFinite(audio.duration) ? audio.duration : (current.duration || 0) / 1000;
    if (audio.ended || (total > 0 && audio.currentTime >= total - 0.35)) {
      try {
        audio.currentTime = 0;
      } catch {
        /* seek before metadata is best-effort */
      }
    }
    // resume in place; if the browser started blocked, this click is the
    // user gesture that unblocks it (no reload needed)
    playbackIntentRef.current = true;
    if (blockedRef.current) {
      void loadAndPlay(current);
      return;
    }
    void audio.play().then(
      () => setBlocked(false),
      (err) => {
        if (isAutoplayBlock(err)) {
          setBlocked(true);
          setErrorMessage('Press play to start audio.');
        }
        setStatus('paused');
      },
    );
  }, [audio, current, status, loadAndPlay, setBlocked, setPosition, resumedFrom, pauseNow]);

  const retry = useCallback(() => {
    if (current) void loadAndPlay(current, { forceFresh: true });
  }, [current, loadAndPlay]);

  const stopPlayback = useCallback(() => {
    // The diagnostic player uses its own media element. Invalidate a pending
    // queue load too, or its late play() could race the lab's test stream.
    loadToken.current += 1;
    attemptingRef.current = false;
    playbackIntentRef.current = false;
    resumeAfterForegroundRef.current = false;
    statusRef.current = 'paused';
    setStatus('paused');
    setErrorMessage(null);
    if (nativePlaybackRef.current.active) void clearNativeQueue();
    releaseSource();
  }, [clearNativeQueue, releaseSource]);

  const seekTo = useCallback(
    (seconds: number) => {
      if (!Number.isFinite(seconds)) return;
      const native = nativePlaybackRef.current;
      if (native.active) {
        const assetId = native.assetId;
        if (!assetId) return;
        const total = native.duration || duration;
        const target = Math.max(0, Math.min(seconds, total || seconds));
        native.ended = false;
        setPosition(target);
        void NativeAudio.setCurrentTime({ assetId, time: target }).catch(() => undefined);
        return;
      }
      audio.currentTime = Math.max(0, Math.min(seconds, audio.duration || seconds));
      setPosition(audio.currentTime);
    },
    [audio, duration, setPosition],
  );

  const setVolume = useCallback((v: number) => {
    const clamped = Math.max(0, Math.min(1, v));
    setVolumeState(clamped);
    writeString('volume', String(clamped));
    if (clamped > 0) {
      setMuted(false);
      writeString('muted', '0');
    }
  }, []);

  /**
   * Set the rate for the track that is playing (0.25×–3×, 0.05 steps). Other
   * tracks keep their own rate, and new ones start at 1×.
   */
  const setSpeed = useCallback(
    (v: number) => {
      if (!Number.isFinite(v)) return;
      const clamped = Math.round(Math.max(0.25, Math.min(3, v)) * 20) / 20;
      setSpeedState(clamped);
      setTrackSpeeds((prev) => {
        const next = { ...prev };
        const key = currentRef.current ? String(currentRef.current.id) : 'global';
        if (Math.abs(clamped - 1) < 0.001) delete next[key];
        else next[key] = clamped;
        try {
          writeString('track_speeds', JSON.stringify(next));
        } catch {
          /* storage full — the rate still applies to this session */
        }
        return next;
      });
    },
    [],
  );

  const setPitchFollowsSpeed = useCallback((v: boolean) => {
    setPitchFollowsSpeedState(v);
    writeString('pitch_follows_speed', v ? '1' : '0');
  }, []);

  const toggleMute = useCallback(() => {
    setMuted((m) => {
      writeString('muted', m ? '0' : '1');
      return !m;
    });
  }, []);

  const reorderNativeQueue = useCallback(async (enabled: boolean) => {
    if (!nativePlaybackRef.current.active || nativeQueueEntriesRef.current.length < 2) return;
    const original = nativeQueueEntriesRef.current.slice();
    const currentIndex = Math.max(0, Math.min(nativeQueueIndexRef.current, original.length - 1));
    const beforeAndCurrent = original.slice(0, currentIndex + 1);
    const remaining = original.slice(currentIndex + 1);
    const laterTracks = remaining.filter((entry) => entry.section === 'list');
    const laterTail = remaining.filter((entry) => entry.section === 'tail');
    if (enabled) {
      for (let i = laterTracks.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        [laterTracks[i], laterTracks[j]] = [laterTracks[j], laterTracks[i]];
      }
    } else {
      laterTracks.sort((a, b) => (a.listIndex ?? 0) - (b.listIndex ?? 0));
    }
    const reordered = [...beforeAndCurrent, ...laterTracks, ...laterTail];
    if (reordered.every((entry, i) => entry.assetId === original[i]?.assetId)) return;
    const activeId = nativePlaybackRef.current.assetId;
    const position = nativePlaybackRef.current.position;
    nativeQueueEntriesRef.current = reordered;
    nativeQueueByIdRef.current = new Map(reordered.map((entry) => [entry.assetId, entry]));
    nativeQueueIndexRef.current = beforeAndCurrent.length - 1;
    nativeUpNextIdsRef.current = reordered.filter((entry) => entry.section === 'tail' && !entry.promoted).map((entry) => entry.assetId);
    try {
      await NativeAudio.setQueue({
        items: reordered.map((entry) => ({
          assetId: entry.assetId,
          assetPath: entry.url,
          isUrl: true,
          volume: nativeOptionsRef.current.muted ? 0 : nativeOptionsRef.current.volume,
          notificationMetadata: {
            title: entry.track.title,
            artist: mediaArtist(entry.track),
            album: 'JACos',
            ...(entry.track.artwork_url ? { artworkUrl: entry.track.artwork_url } : {}),
          },
        })),
        startIndex: nativeQueueIndexRef.current,
        autoPlay: true,
      });
      if (activeId && position > 0) {
        await NativeAudio.setCurrentTime({ assetId: activeId, time: position }).catch(() => undefined);
        setPosition(position);
      }
    } catch {
      nativeQueueEntriesRef.current = original;
      nativeQueueByIdRef.current = new Map(original.map((entry) => [entry.assetId, entry]));
    }
  }, [setPosition]);

  const toggleShuffle = useCallback(() => {
    const next = !shuffleRef.current;
    shuffleRef.current = next;
    setShuffle(next);
    writeString('shuffle', next ? '1' : '0');
    if (nativePlaybackRef.current.active) void reorderNativeQueue(next);
  }, [reorderNativeQueue]);

  const cycleRepeat = useCallback(() => {
    const nextMode: RepeatMode = repeatRef.current === 'off' ? 'all' : repeatRef.current === 'all' ? 'one' : 'off';
    repeatRef.current = nextMode;
    setRepeat(nextMode);
    writeString('repeat', nextMode);
    if (nativePlaybackRef.current.active) {
      void NativeAudio.setRepeatMode({ mode: nextMode === 'off' ? 'none' : nextMode }).catch(() => undefined);
    }
  }, []);

  const toggleLike = useCallback((track: SCTrack) => {
    toggleLikedTrack(track);
    setLikedArr(getLikedTracks().map((t) => t.id));
  }, []);

  const isCurrent = useCallback((trackId: number) => current?.id === trackId, [current]);

  /* ---------------- audio element wiring ---------------- */

  // Keep the shared media element on the browser's native path. A
  // MediaElementAudioSourceNode captures it permanently and can silence
  // cross-origin SoundCloud URLs without CORS; the visualiser uses its safe
  // clock-based fallback instead of claiming ownership of the audio element.
  useEffect(() => {
    // Re-apply the listener's existing output setting at each track boundary;
    // changing sources must never reset their volume or mute choice.
    if (nativePlaybackRef.current.active && nativePlaybackRef.current.assetId) {
      void NativeAudio.setVolume({ assetId: nativePlaybackRef.current.assetId, volume: muted ? 0 : volume }).catch(() => undefined);
      return;
    }
    audio.volume = muted ? 0 : volume;
  }, [audio, volume, muted, current?.id]);

  useEffect(() => {
    // Some browsers drop the rate when a new source is attached, so this runs
    // on every speed change *and* whenever a track starts.
    if (nativePlaybackRef.current.active && nativePlaybackRef.current.assetId) {
      void NativeAudio.setRate({ assetId: nativePlaybackRef.current.assetId, rate: speed }).catch(() => undefined);
      return;
    }
    audio.playbackRate = speed;
    audio.defaultPlaybackRate = speed;
    // Pitch: by default it moves with the speed (faster = higher, slower =
    // deeper), which is what makes a 1.5× "sped up" play sound sped up. Turning
    // the option off hands pitch correction back to the browser, which keeps
    // voices natural for podcasts and language learning.
    const withPitch = audio as HTMLAudioElement & { preservesPitch?: boolean; mozPreservesPitch?: boolean };
    const keepPitch = !pitchFollowsSpeed;
    withPitch.preservesPitch = keepPitch;
    withPitch.mozPreservesPitch = keepPitch;
  }, [audio, speed, current, pitchFollowsSpeed]);

  // A new track brings its own rate: 1× unless it was changed before.
  useEffect(() => {
    if (!current) return;
    // an account that saved 8× before the ceiling existed comes back at 3×
    const own = Math.min(3, Math.max(0.25, trackSpeeds[String(current.id)] ?? trackSpeeds.global ?? 1));
    setSpeedState(own);
    // deliberately only when the track changes — editing the map for the
    // current track must not fight the audio element
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.id]);

  // release the object URL / hls instance when the app unmounts
  useEffect(
    () => () => {
      if (objectUrlRef.current) {
        try {
          URL.revokeObjectURL(objectUrlRef.current);
        } catch {
          /* ignore */
        }
        objectUrlRef.current = null;
      }
      destroyHls();
    },
    [destroyHls],
  );

  useEffect(() => {
    const onPlay = () => {
      if (nativePlaybackRef.current.active) return;
      playbackIntentRef.current = true;
      statusRef.current = 'playing';
      setStatus('playing');
      setBlocked(false);
      lastProgressRef.current = Date.now();
    };
    const onPause = () => {
      if (nativePlaybackRef.current.active) return;
      if (statusRef.current !== 'loading') statusRef.current = 'paused';
      setStatus((s) => (s === 'loading' ? s : 'paused'));
    };
    const onProgress = () => {
      if (nativePlaybackRef.current.active) return;
      lastProgressRef.current = Date.now();
      setPosition(audio.currentTime);
    };
    // A stream that stops advancing without firing `error` used to hang the
    // player forever (spinner, no sound, no message). Watch it and recover.
    const onWaiting = () => {
      lastProgressRef.current = lastProgressRef.current || Date.now();
    };
    const resumeAfterForeground = () => {
      // Background tabs throttle media events and timers. Start a fresh stall
      // window on return instead of mistaking that silence for a dead stream.
      lastProgressRef.current = Date.now();
      nativeLastAdvanceAtRef.current = Date.now();
      if (document.visibilityState !== 'visible' || !resumeAfterForegroundRef.current) return;
      resumeAfterForegroundRef.current = false;

      const track = currentTrackRef.current;
      if (!track || attemptingRef.current || statusRef.current === 'loading') return;
      const native = nativePlaybackRef.current;
      if (native.active) {
        const assetId = native.assetId;
        if (!assetId || native.ended || !playbackIntentRef.current) return;
        const playbackError = nativeQueueErrorsRef.current.get(assetId);
        if (playbackError) {
          nativePlaybackErrorRef.current(assetId, playbackError);
          return;
        }
        void NativeAudio.isPlaying({ assetId }).then(({ isPlaying }) => {
          if (!nativePlaybackRef.current.active || nativePlaybackRef.current.assetId !== assetId) return;
          if (isPlaying) {
            nativePlaybackRef.current.playing = true;
            statusRef.current = 'playing';
            setStatus('playing');
            return;
          }
          void NativeAudio.resume({ assetId }).then(() => {
            nativePlaybackRef.current.playing = true;
            statusRef.current = 'playing';
            setStatus('playing');
          }).catch(() => {
            nativePlaybackRef.current.playing = false;
            statusRef.current = 'paused';
            setStatus('paused');
          });
        }).catch(() => undefined);
        return;
      }
      if (!audio.paused || audio.ended) return;
      const at = audio.currentTime;
      const startAt = Number.isFinite(at) && at > 2 ? at : undefined;
      if (!audio.currentSrc || audio.readyState === 0) {
        void loadRef.current(track, { startAt });
        return;
      }
      void audio.play().then(
        () => {
          setBlocked(false);
          setErrorMessage(null);
        },
        (error) => {
          if (isAutoplayBlock(error)) {
            setBlocked(true);
            setStatus('paused');
            setErrorMessage('Press play to start audio.');
            return;
          }
          if (attemptingRef.current || currentTrackRef.current?.id !== track.id) return;
          const key = activeKeyRef.current;
          if (key) {
            const nextSkip = new Set(skipRef.current);
            nextSkip.add(key);
            skipRef.current = nextSkip;
          }
          void loadRef.current(track, {
            skip: new Set(skipRef.current),
            attempt: fallbackDepthRef.current + 1,
            startAt,
          });
        },
      );
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        if (playbackIntentRef.current) resumeAfterForegroundRef.current = true;
        lastProgressRef.current = Date.now();
        return;
      }
      resumeAfterForeground();
    };
    const onPageHide = () => {
      if (playbackIntentRef.current) resumeAfterForegroundRef.current = true;
      lastProgressRef.current = Date.now();
    };
    const onPageShow = () => resumeAfterForeground();
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);

    window.clearInterval(stallTimerRef.current);
    stallTimerRef.current = window.setInterval(() => {
      const t = currentTrackRef.current;
      if (!t || attemptingRef.current) return;
      if (document.visibilityState !== 'visible') {
        lastProgressRef.current = Date.now();
        return;
      }
      const native = nativePlaybackRef.current;
      if (native.active) {
        const assetId = native.assetId;
        if (!assetId || !playbackIntentRef.current || !native.playing || native.ended) return;
        if (Date.now() - nativeLastAdvanceAtRef.current <= STALL_TIMEOUT_MS || nativeStallProbeRef.current === assetId) return;
        nativeStallProbeRef.current = assetId;
        void (async () => {
          let at = native.position;
          try {
            const snapshot = await NativeAudio.getCurrentTime({ assetId });
            if (Number.isFinite(snapshot.currentTime)) at = snapshot.currentTime;
          } catch {
            /* If the asset disappeared, the stalled source still needs fallback. */
          }
          const live = nativePlaybackRef.current;
          if (!live.active || live.assetId !== assetId || !playbackIntentRef.current || live.ended) return;
          if (at > live.position + 0.15) {
            setPosition(at);
            return;
          }
          if (Date.now() - nativeLastAdvanceAtRef.current <= STALL_TIMEOUT_MS) return;
          const stalledTrack = currentTrackRef.current;
          if (!stalledTrack) return;
          if (fallbackDepthRef.current >= MAX_FALLBACKS) {
            live.playing = false;
            playbackIntentRef.current = false;
            void NativeAudio.pause({ assetId }).catch(() => undefined);
            reportFailure(stalledTrack, 'The native stream stalled and no backup source could start.');
            return;
          }
          const nextSkip = new Set(skipRef.current);
          if (live.sourceKey) nextSkip.add(live.sourceKey);
          skipRef.current = nextSkip;
          toast('Stream stalled — switching to a backup source…');
          void loadRef.current(stalledTrack, {
            skip: nextSkip,
            attempt: fallbackDepthRef.current + 1,
            startAt: Number.isFinite(at) && at > 2 ? at : undefined,
          });
        })().finally(() => {
          if (nativeStallProbeRef.current === assetId) nativeStallProbeRef.current = null;
        });
        return;
      }
      if (audio.paused || audio.ended || audio.readyState === 0) return;
      const idle = Date.now() - lastProgressRef.current;
      if (Number.isFinite(audio.currentTime) && idle > STALL_TIMEOUT_MS) {
        lastProgressRef.current = Date.now();
        const key = activeKeyRef.current;
        if (key) {
          const nextSkip = new Set(skipRef.current);
          nextSkip.add(key);
          skipRef.current = nextSkip;
        }
        /*
         * Keep the second we died at. A stalled pipe is a *pipe* problem: the
         * next source (often the cached copy) must pick up at the same place,
         * not restart the song, which is what made a stall feel like a glitch
         * that took you back to the beginning.
         */
        const at = audio.currentTime;
        toast('Stream stalled — switching to a backup source…');
        void loadRef.current(t, {
          skip: new Set(skipRef.current),
          attempt: fallbackDepthRef.current + 1,
          startAt: Number.isFinite(at) && at > 2 ? at : undefined,
        });
      }
    }, 5_000);
    const onDurationChange = () => {
      if (nativePlaybackRef.current.active) return;
      if (Number.isFinite(audio.duration)) setDuration(audio.duration);
      setPosition(audio.currentTime);
    };
    const onEnded = () => {
      if (nativePlaybackRef.current.active) return;
      const finished = currentTrackRef.current;
      /*
       * The tick already counted a finished song. If it could not (a background
       * tab throttles timers to once a minute), the playhead is the evidence of
       * what was heard — and it still has to be three quarters of the track, so
       * a drag to the end does not earn a play either way.
       */
      if (
        finished &&
        !listenedRef.current.counted &&
        Number.isFinite(audio.duration) &&
        audio.duration > 0 &&
        audio.currentTime >= audio.duration * 0.75
      ) {
        listenedRef.current.counted = true;
        if (isSignedIn()) void recordPlayForAccount(finished);
        else recordQualifiedPlay(finished);
      }
      if (repeatRef.current === 'one') {
        audio.currentTime = 0;
        void audio.play();
        return;
      }
      next(true);
    };
    const onError = () => {
      if (nativePlaybackRef.current.active) return;
      const t = currentTrackRef.current;
      // mid-probe or tearing the element down (empty src) — not a real failure
      if (attemptingRef.current || !t) return;

      /*
       * A source that dies mid-playback walks to the next one — and keeps the
       * position it died at.
       *
       * Without this the fallback reloaded the song from the top, which felt
       * exactly like the track "jumping back to the beginning" for no reason: the
       * audio had not stopped, it had changed pipes. The next source (or the
       * cached copy) picks up at the same second, so the seam is a half-second
       * gap instead of a restart.
       */
      const resumeAt = audio.currentTime;
      const key = activeKeyRef.current;
      if (fallbackDepthRef.current < MAX_FALLBACKS) {
        const nextSkip = new Set(skipRef.current);
        if (key) nextSkip.add(key);
        fallbackDepthRef.current += 1;
        void loadRef.current(t, {
          skip: nextSkip,
          attempt: fallbackDepthRef.current,
          startAt: Number.isFinite(resumeAt) && resumeAt > 2 ? resumeAt : undefined,
        });
        return;
      }

      const message = 'The stream failed to load. Try again, or check Settings → connection.';
      playbackIntentRef.current = false;
      resumeAfterForegroundRef.current = false;
      setStatus('error');
      setErrorMessage(message);
      toast(message, {
        actionLabel: 'Open on SoundCloud',
        onAction: () => window.open(scSourceUrl(t), '_blank', 'noopener'),
      });
    };
    audio.addEventListener('play', onPlay);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('durationchange', onDurationChange);
    audio.addEventListener('ended', onEnded);
    audio.addEventListener('error', onError);
    audio.addEventListener('timeupdate', onProgress);
    audio.addEventListener('progress', onProgress);
    audio.addEventListener('waiting', onWaiting);
    return () => {
      window.clearInterval(stallTimerRef.current);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
      audio.removeEventListener('play', onPlay);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('durationchange', onDurationChange);
      audio.removeEventListener('ended', onEnded);
      audio.removeEventListener('error', onError);
      audio.removeEventListener('timeupdate', onProgress);
      audio.removeEventListener('progress', onProgress);
      audio.removeEventListener('waiting', onWaiting);
    };
  }, [audio, next, reportFailure, scSourceUrl, setBlocked, setPosition]);

  // Autoplay policy blocked the start: the very next tap/keypress anywhere
  // starts the music, because that gesture is exactly what the browser wants.
  useEffect(() => {
    if (!blocked) return;
    const resume = () => {
      void audio.play().then(
        () => {
          setBlocked(false);
          setErrorMessage(null);
        },
        () => {
          /* still not allowed — wait for the explicit play button */
        },
      );
    };
    window.addEventListener('pointerdown', resume, { capture: true, once: true });
    window.addEventListener('keydown', resume, { capture: true, once: true });
    return () => {
      window.removeEventListener('pointerdown', resume, { capture: true });
      window.removeEventListener('keydown', resume, { capture: true });
    };
  }, [blocked, audio, setBlocked]);

  /*
   * Warm the next track only when a foreground desktop has spare bandwidth.
   *
   * A whole-file prefetch is optional, but it shares the network with the live
   * stream. On phones, the browser may throttle that fetch when the screen locks
   * while leaving <audio> alive; starting one four seconds into every song can
   * starve playback and sound like a mute. Mobile playback therefore stays on
   * the media element alone, and hidden desktop pages do not start a prefetch.
   */
  useEffect(() => {
    if (status !== 'playing' || !current || isMobileDevice() || document.visibilityState !== 'visible') return;
    const q = queueRef.current;
    const nextTrack = q[indexRef.current + 1] ?? upNextRef.current[0] ?? null;
    if (!nextTrack || nextTrack.id === current.id) return;
    const playingId = current.id;
    const timer = window.setTimeout(() => {
      if (document.visibilityState !== 'visible' || audio.paused || currentTrackRef.current?.id !== playingId) return;
      // best-effort: a failed prefetch is not a failed play
      void cacheTrackAudio(nextTrack).catch(() => null);
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [status, current, audio]);

  // Keep native media-session commands bound to the latest queue callbacks,
  // while registering the browser handlers only once for the provider lifetime.
  // Replacing/clearing a Media Session for every new track makes Android drop
  // its background playback service at exactly the song boundary.
  mediaSessionCommandsRef.current = {
    play: () => {
      const track = currentTrackRef.current;
      if (!track) return;
      const native = nativePlaybackRef.current;
      if (native.active && native.assetId) {
        const assetId = native.assetId;
        playbackIntentRef.current = true;
        const previousError = nativeQueueErrorsRef.current.get(assetId);
        if (previousError) {
          nativePlaybackErrorRef.current(assetId, previousError);
          return;
        }
        void (async () => {
          try {
            if (native.ended) {
              await NativeAudio.setCurrentTime({ assetId, time: 0 });
              native.ended = false;
              setPosition(0);
            }
            await NativeAudio.resume({ assetId });
            setBlocked(false);
          } catch {
            playbackIntentRef.current = false;
            native.playing = false;
            statusRef.current = 'paused';
            setStatus('paused');
          }
        })();
        return;
      }
      playbackIntentRef.current = true;
      void (async () => {
        try {
          if (!audio.paused) return;
          if (!audio.currentSrc || audio.readyState === 0) {
            await loadRef.current(track, resumedFrom === null ? undefined : { startAt: resumedFrom });
          } else {
            if (audio.ended) audio.currentTime = 0;
            await audio.play();
          }
          setBlocked(false);
        } catch (error) {
          if (isAutoplayBlock(error)) setBlocked(true);
        }
      })();
    },
    pause: () => pauseNow(),
    stop: () => {
      pauseNow();
      seekTo(0);
    },
    previous: () => prev(),
    next: () => next(),
    seekBackward: (seconds) => seekTo(getPlaybackPosition() - seconds),
    seekForward: (seconds) => seekTo(getPlaybackPosition() + seconds),
    seekTo: (seconds) => seekTo(seconds),
  };

  // Publish metadata by replacing it directly; do not clear the active session
  // between songs. On Android that brief "no session" gap can suspend the page
  // while the next source is being resolved in the background. A diagnostic
  // route can temporarily own navigator.mediaSession; its restore event puts
  // this app player's metadata back when the lab unmounts.
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    const mediaSession = navigator.mediaSession;
    const publishMetadata = () => {
      const track = currentTrackRef.current;
      if (!track) {
        try {
          mediaSession.metadata = null;
          mediaSession.playbackState = 'none';
        } catch {
          /* unsupported metadata state */
        }
        return;
      }
      if (typeof MediaMetadata !== 'undefined') {
        try {
          mediaSession.metadata = new MediaMetadata({
            title: track.title,
            artist: mediaArtist(track),
            artwork: track.artwork_url
              ? [
                  { src: track.artwork_url.replace(/-(large|original|t\d+x\d+)(?=\.)/i, '-t300x300'), sizes: '300x300', type: 'image/jpeg' },
                ]
              : [],
          });
        } catch {
          /* metadata is optional */
        }
      }
    };
    publishMetadata();
    window.addEventListener('jacos:media-session-restore', publishMetadata);
    return () => window.removeEventListener('jacos:media-session-restore', publishMetadata);
  }, [current]);

  // One persistent set of OS handlers; their commands read the latest refs.
  // The playback lab can temporarily take over these browser-global handlers,
  // then ask the shared player to reinstall them when the lab closes.
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    const mediaSession = navigator.mediaSession;
    const actions: MediaSessionAction[] = [
      'play', 'pause', 'stop', 'previoustrack', 'nexttrack',
      'seekbackward', 'seekforward', 'seekto',
    ];
    const setHandler = (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
      try {
        mediaSession.setActionHandler(action, handler);
      } catch {
        // Action handlers vary by browser; one unsupported action must not
        // prevent the rest of the lock-screen controls from working.
      }
    };

    const installHandlers = () => {
      setHandler('play', () => mediaSessionCommandsRef.current.play());
      setHandler('pause', () => mediaSessionCommandsRef.current.pause());
      setHandler('stop', () => mediaSessionCommandsRef.current.stop());
      setHandler('previoustrack', () => mediaSessionCommandsRef.current.previous());
      setHandler('nexttrack', () => mediaSessionCommandsRef.current.next());
      setHandler('seekbackward', (details) => mediaSessionCommandsRef.current.seekBackward(details?.seekOffset ?? 10));
      setHandler('seekforward', (details) => mediaSessionCommandsRef.current.seekForward(details?.seekOffset ?? 10));
      setHandler('seekto', (details) => {
        if (typeof details?.seekTime === 'number') mediaSessionCommandsRef.current.seekTo(details.seekTime);
      });
    };
    const restoreHandlers = () => {
      installHandlers();
      syncMediaSessionPlaybackRef.current();
    };

    installHandlers();
    window.addEventListener('jacos:media-session-restore', restoreHandlers);
    return () => {
      window.removeEventListener('jacos:media-session-restore', restoreHandlers);
      actions.forEach((action) => setHandler(action, null));
      try {
        mediaSession.metadata = null;
        mediaSession.playbackState = 'none';
      } catch {
        /* best effort */
      }
    };
  }, []);

  // Track the media element without marking an automatic queue handoff as a
  // pause. The old song is briefly paused while its source is replaced; keeping
  // playbackState='playing' across that gap lets Android keep its audio focus.
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    const mediaSession = navigator.mediaSession;
    const updatePosition = () => {
      const native = nativePlaybackRef.current;
      const transitioning = playbackIntentRef.current && statusRef.current === 'loading';
      const nextDuration = (currentTrackRef.current?.duration ?? 0) / 1000;
      const duration = transitioning
        ? nextDuration
        : native.active
          ? native.duration || nextDuration
          : audio.duration;
      const position = transitioning ? 0 : native.active ? native.position : audio.currentTime || 0;
      const playbackRate = native.active ? nativeOptionsRef.current.speed : audio.playbackRate;
      if (!Number.isFinite(duration) || duration <= 0 || typeof mediaSession.setPositionState !== 'function') return;
      try {
        mediaSession.setPositionState({
          duration,
          playbackRate: Number.isFinite(playbackRate) && playbackRate > 0 ? playbackRate : 1,
          position: Math.min(duration, Math.max(0, position)),
        });
      } catch {
        // Some engines do not expose position state consistently.
      }
    };
    const updatePlaybackState = () => {
      const native = nativePlaybackRef.current;
      const transitioning = playbackIntentRef.current && statusRef.current === 'loading';
      const activelyPlaying = transitioning || (
        native.active ? native.playing && !native.ended : !audio.paused && !audio.ended
      );
      try {
        mediaSession.playbackState = currentTrackRef.current
          ? activelyPlaying ? 'playing' : 'paused'
          : 'none';
      } catch {
        // Best effort; HTML media playback remains authoritative.
      }
      updatePosition();
    };

    syncMediaSessionPlaybackRef.current = updatePlaybackState;
    audio.addEventListener('timeupdate', updatePosition);
    audio.addEventListener('durationchange', updatePosition);
    audio.addEventListener('ratechange', updatePosition);
    audio.addEventListener('play', updatePlaybackState);
    audio.addEventListener('pause', updatePlaybackState);
    audio.addEventListener('ended', updatePlaybackState);
    audio.addEventListener('error', updatePlaybackState);
    updatePlaybackState();

    return () => {
      audio.removeEventListener('timeupdate', updatePosition);
      audio.removeEventListener('durationchange', updatePosition);
      audio.removeEventListener('ratechange', updatePosition);
      audio.removeEventListener('play', updatePlaybackState);
      audio.removeEventListener('pause', updatePlaybackState);
      audio.removeEventListener('ended', updatePlaybackState);
      audio.removeEventListener('error', updatePlaybackState);
      if (syncMediaSessionPlaybackRef.current === updatePlaybackState) {
        syncMediaSessionPlaybackRef.current = () => {};
      }
    };
  }, [audio]);

  // State changes that do not emit a media event (for example a source lookup
  // failing while the page is hidden) still need to update the OS session.
  useEffect(() => {
    syncMediaSessionPlaybackRef.current();
  }, [status, current]);

  // Keyboard shortcuts (space / arrows), ignored while typing
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && target.closest('textarea, select, [contenteditable="true"]')) return;
      // A focused range/text input keeps Space for itself (typing, adjusting) —
      // but a *button* or tab that still has focus must not swallow the
      // shortcut, or Space silently re-activates it instead of playing.
      if (target && target.closest('input') && !target.closest('.pb-seek, input[type="range"]')) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      switch (e.code) {
        case 'Space':
          e.preventDefault();
          toggle();
          break;
        case 'ArrowRight':
          seekTo(getPlaybackPosition() + 5);
          break;
        case 'ArrowLeft':
          seekTo(getPlaybackPosition() - 5);
          break;
        case 'ArrowUp':
          e.preventDefault();
          setVolume(volume + 0.06);
          break;
        case 'ArrowDown':
          e.preventDefault();
          setVolume(volume - 0.06);
          break;
        case 'KeyL':
          if (current) toggleLike(current);
          break;
        default:
          break;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [audio, toggle, seekTo, getPlaybackPosition, setVolume, volume, current, toggleLike]);


  // "Continue where you left off": put last session's track back in the bar,
  // paused at the saved second, so one press resumes exactly there.
  useEffect(() => {
    // Restoring where you were is the default (the user asked for exactly this:
    // refresh → same track, same second, paused). Settings can still turn it off.
    if (readString('resume_on') === '0') return;
    const boot = () => void resumeLastSession();

    // Wait for the saved session to come back before deciding there was no
    // last session: `initAccount()` restores it asynchronously and swaps the
    // per-account library in. Booting in 350 ms meant a refresh while signed in
    // read the *guest* library, found no resume entry, and forgot the song.
    let waited = 0;
    const tick = window.setInterval(() => {
      waited += 250;
      const hasSession = isSignedIn();
      if (hasSession || waited >= 4_000) {
        window.clearInterval(tick);
        // one more beat so the account's snapshot is applied
        window.setTimeout(boot, 300);
      }
    }, 250);

    return () => window.clearInterval(tick);
  }, [resumeLastSession]);

  // In GitHub's Android emulator build, drive the real PlayerContext native
  // route with a test-owned local file. No hook is installed in release builds.
  const playQueueForSmokeRef = useRef(playQueue);
  playQueueForSmokeRef.current = playQueue;
  useEffect(() => {
    if (!isAndroidNative || import.meta.env.VITE_ANDROID_MEDIA_SMOKE !== '1') return;
    const smokeWindow = window as Window & {
      __jacosAndroidMediaSmoke?: (audioUrl: string) => Promise<string>;
      __jacosAndroidMediaSmokeResult?: string;
    };
    const smoke = async (audioUrl: string) => {
      if (!audioUrl.startsWith('file://')) throw new Error('The emulator did not provide a local test audio file.');
      const trackId = 9_999_999_991;
      const track: SCTrack = {
        id: trackId,
        title: 'JACos Android media smoke test',
        duration: 120_000,
        artwork_url: null,
        streamable: false,
        jacos: true,
        jacos_audio: audioUrl,
        jacos_username: 'JACos CI',
      };
      playQueueForSmokeRef.current([track], 0, { type: 'single', title: 'Android media smoke test' });

      const deadline = Date.now() + 25_000;
      while (Date.now() < deadline) {
        const native = nativePlaybackRef.current;
        if (currentTrackRef.current?.id === trackId && native.active && native.assetId) {
          try {
            const state = await NativeAudio.isPlaying({ assetId: native.assetId });
            if (state.isPlaying) {
              smokeWindow.__jacosAndroidMediaSmokeResult = 'playing';
              return 'playing';
            }
          } catch {
            /* The source loader is still preparing the local test asset. */
          }
        }
        await new Promise((resolve) => window.setTimeout(resolve, 200));
      }
      const message = `PlayerContext did not start native audio (status: ${statusRef.current}).`;
      smokeWindow.__jacosAndroidMediaSmokeResult = `error: ${message}`;
      throw new Error(message);
    };
    smokeWindow.__jacosAndroidMediaSmokeResult = 'ready';
    smokeWindow.__jacosAndroidMediaSmoke = smoke;
    return () => {
      if (smokeWindow.__jacosAndroidMediaSmoke === smoke) {
        delete smokeWindow.__jacosAndroidMediaSmoke;
        delete smokeWindow.__jacosAndroidMediaSmokeResult;
      }
    };
  }, [isAndroidNative]);

  const value: PlayerContextValue = {
    audio,
    queue,
    index,
    current,
    status,
    errorMessage,
    failedTrack,
    blocked,
    duration,
    currentTime,
    volume,
    speed,
    muted,
    shuffle,
    repeat,
    liked,
    source,
    upNext,
    resumedFrom,
    pendingStart,
    playQueue,
    playNext,
    addToQueue,
    removeFromQueue,
    jumpTo,
    clearUpNext,
    dismissResume,
    toggle,
    next,
    prev,
    seekTo,
    setVolume,
    setSpeed,
    trackSpeeds,
    pitchFollowsSpeed,
    setPitchFollowsSpeed,
    toggleMute,
    toggleShuffle,
    cycleRepeat,
    toggleLike,
    isCurrent,
    retry,
    stopPlayback,
  };

  return <PlayerContext.Provider value={value}>{children}</PlayerContext.Provider>;
}

export function usePlayer(): PlayerContextValue {
  const ctx = useContext(PlayerContext);
  if (!ctx) throw new Error('usePlayer must be used inside <PlayerProvider>');
  return ctx;
}
