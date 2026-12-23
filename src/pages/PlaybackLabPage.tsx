import { useCallback, useEffect, useRef, useState } from 'react';
import type Hls from 'hls.js';
import { getCachedAudio } from '../lib/audioCache';
import { currentUsername } from '../lib/account';
import { buildAudioChain, type AudioSource } from '../lib/mediaSources';
import { getLocalPlaylist } from '../lib/localLibrary';
import { getPlaylist, getTracksByIds, resolveUrl, type SCTrack } from '../lib/soundcloud';
import { getProfilePlaylist, type ProfilePlaylistTrack } from '../lib/supabase';
import { useDocumentTitle } from '../lib/router';
import { usePlayer } from '../state/PlayerContext';

type TransportMode = 'cache-first' | 'app-chain' | 'native-progressive' | 'native-hls' | 'hlsjs' | 'blob' | 'hls-download-handoff';
type HandoffMode = 'reuse' | 'release-first' | 'keep-until-ready' | 'preload-next';
type LabStatus = 'idle' | 'ready' | 'loading' | 'playing' | 'paused' | 'ended' | 'error';
type LogLevel = 'info' | 'good' | 'warn' | 'error';

interface LogEntry {
  id: number;
  time: string;
  message: string;
  level: LogLevel;
}

interface SourceOption {
  key: string;
  label: string;
  kind: AudioSource['kind'];
}

interface PreparedTrack {
  index: number;
  audio: HTMLAudioElement;
  sourceLabel: string;
  transport: TransportMode;
  sourceChoice: string;
}

interface Capabilities {
  userAgent: string;
  nativeHls: string;
  mp3: string;
  mediaSource: boolean;
  hlsJs: string;
  mediaSession: boolean;
}

const TRANSPORTS: { id: TransportMode; title: string; description: string }[] = [
  {
    id: 'cache-first',
    title: 'Stored browser copy → app chain',
    description: 'Mirrors the app’s cache-first path, then falls back through progressive/file and HLS candidates if no usable cached copy exists.',
  },
  {
    id: 'app-chain',
    title: 'App-like fallback chain',
    description: 'Progressive/file first, then HLS; tries the next source after a failure. HLS uses hls.js when supported.',
  },
  {
    id: 'native-progressive',
    title: 'Native progressive / file',
    description: 'A single direct URL on the browser’s HTML audio path. No hls.js and no source fallback.',
  },
  {
    id: 'native-hls',
    title: 'Native HLS playlist',
    description: 'Passes the HLS playlist straight to the browser. Tests native HLS support without JavaScript MSE.',
  },
  {
    id: 'hlsjs',
    title: 'hls.js → MediaSource',
    description: 'Forces hls.js for one HLS variant. Progressive-only tracks cannot use this method.',
  },
  {
    id: 'blob',
    title: 'Download → local Blob',
    description: 'Downloads one whole source first, then plays its local blob URL. May take a while and use significant data.',
  },
  {
    id: 'hls-download-handoff',
    title: 'Download HLS at handoff',
    description: 'App-like chain on the first track; on a later track that must use HLS, downloads the complete HLS audio before playing it.',
  },
];

const HANDOFFS: { id: HandoffMode; title: string; description: string }[] = [
  {
    id: 'reuse',
    title: 'Reuse one audio element',
    description: 'Replace the current element’s source at the boundary. Closest to a conventional single-player queue.',
  },
  {
    id: 'release-first',
    title: 'Release old source first',
    description: 'Pause and detach the old track before resolving the next one. This deliberately creates a session gap.',
  },
  {
    id: 'keep-until-ready',
    title: 'Keep old resource until ready',
    description: 'Resolve and buffer the next track on a second element, then switch only when it can play.',
  },
  {
    id: 'preload-next',
    title: 'Preload next on a second element',
    description: 'Resolve and buffer one track ahead while the current song plays, then hand off to that element.',
  },
];

interface PlaybackPreset {
  id: 'A' | 'B' | 'C' | 'D';
  title: string;
  description: string;
  transport: TransportMode;
  handoff: HandoffMode;
}

/** Keep the source chain fixed so the presets compare only handoff behavior. */
const PLAYBACK_PRESETS: PlaybackPreset[] = [
  {
    id: 'A',
    title: 'Standard',
    description: 'One audio player handles the whole queue; closest to a normal app session.',
    transport: 'app-chain',
    handoff: 'reuse',
  },
  {
    id: 'B',
    title: 'Preload next',
    description: 'Prepare the next track on a second player before the current one ends.',
    transport: 'app-chain',
    handoff: 'preload-next',
  },
  {
    id: 'C',
    title: 'Wait, then switch',
    description: 'Keep the current audio attached until the next track is ready.',
    transport: 'app-chain',
    handoff: 'keep-until-ready',
  },
  {
    id: 'D',
    title: 'Release, then load',
    description: 'Detach the current track before resolving the next one; tests a clean session reset.',
    transport: 'app-chain',
    handoff: 'release-first',
  },
];

const READY_STATE = ['nothing', 'metadata', 'current data', 'future data', 'enough data'];
const NETWORK_STATE = ['empty', 'idle', 'loading', 'no source'];

function fmtClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function profilePlaylistSnapshot(track: ProfilePlaylistTrack): SCTrack {
  const user = track.username
    ? {
        id: 0,
        permalink: track.user_permalink ?? '',
        permalink_url: track.user_permalink ? `https://soundcloud.com/${track.user_permalink}` : '',
        username: track.username,
        avatar_url: null,
      }
    : undefined;
  return {
    id: track.id,
    title: track.title,
    duration: track.duration,
    artwork_url: track.artwork_url,
    permalink_url: track.permalink_url ?? undefined,
    permalink: track.permalink ?? undefined,
    ...(user ? { user } : {}),
  };
}

function isAutoplayError(error: unknown): boolean {
  return error instanceof DOMException
    ? error.name === 'NotAllowedError' || error.name === 'SecurityError'
    : error instanceof Error && /notallowed|user gesture|user interaction/i.test(`${error.name} ${error.message}`);
}

/** Do not put short-lived SoundCloud signatures or query tokens in the event log. */
function safeSourceLabel(source: string): string {
  if (!source) return 'no source';
  if (source.startsWith('blob:')) return 'blob: local audio';
  try {
    const url = new URL(source, window.location.href);
    return `${url.origin}${url.pathname}`;
  } catch {
    return source.split('?')[0].slice(0, 180);
  }
}

function waitForPlayable(audio: HTMLAudioElement, timeoutMs = 20_000): { promise: Promise<void>; cancel: () => void } {
  let cleanup = () => {};
  const promise = new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error);
      else resolve();
    };
    const ready = () => {
      if (audio.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) finish();
    };
    const failed = () => {
      const mediaError = audio.error;
      finish(new Error(mediaError ? `MediaError ${mediaError.code}${mediaError.message ? `: ${mediaError.message}` : ''}` : 'The audio element reported an error.'));
    };
    const timer = window.setTimeout(() => finish(new Error(`Timed out waiting for playable audio (${Math.round(timeoutMs / 1000)}s).`)), timeoutMs);
    cleanup = () => {
      window.clearTimeout(timer);
      audio.removeEventListener('loadeddata', ready);
      audio.removeEventListener('canplay', ready);
      audio.removeEventListener('canplaythrough', ready);
      audio.removeEventListener('error', failed);
    };
    audio.addEventListener('loadeddata', ready);
    audio.addEventListener('canplay', ready);
    audio.addEventListener('canplaythrough', ready);
    audio.addEventListener('error', failed);
    ready();
  });
  return {
    promise,
    cancel: () => {
      cleanup();
      void promise.catch(() => undefined);
    },
  };
}

function sortMobileFirst(sources: AudioSource[]): AudioSource[] {
  return [
    ...sources.filter((source) => source.kind === 'progressive'),
    ...sources.filter((source) => source.kind === 'file'),
    ...sources.filter((source) => source.kind === 'hls'),
  ];
}

function chooseAttempts(
  sources: AudioSource[],
  mode: TransportMode,
  selectedKey: string,
): AudioSource[] {
  if (selectedKey !== 'auto') {
    const exact = sources.find((source) => source.key === selectedKey);
    if (!exact) throw new Error('That source is not available for this track. Choose Auto or rescan the track.');
    if (mode === 'native-progressive' && exact.kind === 'hls') {
      throw new Error('The selected source is HLS. Choose Native HLS or hls.js for this source.');
    }
    if ((mode === 'native-hls' || mode === 'hlsjs') && exact.kind !== 'hls') {
      throw new Error('The selected source is not HLS. Choose a progressive method or select an HLS variant.');
    }
    return [exact];
  }

  const ordered = sortMobileFirst(sources);
  if (mode === 'native-progressive') {
    const first = ordered.find((source) => source.kind !== 'hls');
    return first ? [first] : [];
  }
  if (mode === 'native-hls' || mode === 'hlsjs') {
    const first = ordered.find((source) => source.kind === 'hls');
    return first ? [first] : [];
  }
  if (mode === 'blob') return ordered.length ? [ordered[0]] : [];
  return ordered;
}

function mediaErrorLabel(audio: HTMLAudioElement): string | null {
  if (!audio.error) return null;
  const names: Record<number, string> = {
    1: 'MEDIA_ERR_ABORTED',
    2: 'MEDIA_ERR_NETWORK',
    3: 'MEDIA_ERR_DECODE',
    4: 'MEDIA_ERR_SRC_NOT_SUPPORTED',
  };
  return `${names[audio.error.code] ?? `MediaError ${audio.error.code}`}${audio.error.message ? `: ${audio.error.message}` : ''}`;
}

export default function PlaybackLabPage() {
  useDocumentTitle('Mobile playback lab');
  const {
    queue: appQueue,
    index: appQueueIndex,
    volume: savedVolume,
    muted: savedMuted,
    stopPlayback,
  } = usePlayer();

  const [input, setInput] = useState('');
  const [queue, setQueue] = useState<SCTrack[]>([]);
  const [queueIndex, setQueueIndex] = useState(0);
  const [queueTitle, setQueueTitle] = useState('No test queue loaded');
  const [queueBusy, setQueueBusy] = useState(false);
  const [presetId, setPresetId] = useState<PlaybackPreset['id'] | 'custom'>('A');
  const [transport, setTransport] = useState<TransportMode>('app-chain');
  const [handoff, setHandoff] = useState<HandoffMode>('reuse');
  const [sourceChoice, setSourceChoice] = useState('auto');
  const [sourceOptions, setSourceOptions] = useState<SourceOption[]>([]);
  const [autoAdvance, setAutoAdvance] = useState(true);
  const [ownMediaSession, setOwnMediaSession] = useState(true);
  const [holdSessionDuringHandoff, setHoldSessionDuringHandoff] = useState(true);
  const [testVolume, setTestVolume] = useState(savedVolume);
  const [testMuted, setTestMuted] = useState(savedMuted);
  const [status, setStatus] = useState<LabStatus>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [snapshot, setSnapshot] = useState<{
    currentTime: number;
    duration: number;
    readyState: number;
    networkState: number;
    paused: boolean;
    ended: boolean;
    buffered: string;
    currentSrc: string;
    sessionState: string;
    error: string | null;
  } | null>(null);
  const [capabilities, setCapabilities] = useState<Capabilities | null>(null);

  const audioHostRef = useRef<HTMLDivElement | null>(null);
  const audioElementsRef = useRef<Set<HTMLAudioElement>>(new Set());
  const activeAudioRef = useRef<HTMLAudioElement | null>(null);
  const activeTrackRef = useRef<SCTrack | null>(null);
  const activeAudioIndexRef = useRef(new Map<HTMLAudioElement, number>());
  const audioTrackRef = useRef(new Map<HTMLAudioElement, SCTrack>());
  const audioSourceLabelRef = useRef(new Map<HTMLAudioElement, string>());
  const audioRoleRef = useRef(new Map<HTMLAudioElement, 'active' | 'standby'>());
  const audioListenersRef = useRef(new Map<HTMLAudioElement, Array<[string, EventListener]>>());
  const lastTimeLogRef = useRef(new Map<HTMLAudioElement, number>());
  const hlsByAudioRef = useRef(new Map<HTMLAudioElement, Hls>());
  const objectUrlByAudioRef = useRef(new Map<HTMLAudioElement, string>());
  const preparedRef = useRef<PreparedTrack | null>(null);
  const sourceCacheRef = useRef(new Map<number, AudioSource[]>());
  const sourcePromiseRef = useRef(new Map<number, Promise<AudioSource[]>>());
  const currentQueueRef = useRef<SCTrack[]>([]);
  const currentIndexRef = useRef(0);
  const presetRef = useRef('A · Standard');
  const transportRef = useRef(transport);
  const handoffRef = useRef(handoff);
  const sourceChoiceRef = useRef(sourceChoice);
  const autoAdvanceRef = useRef(autoAdvance);
  const testVolumeRef = useRef(testVolume);
  const testMutedRef = useRef(testMuted);
  const sessionEnabledRef = useRef(ownMediaSession);
  const holdSessionRef = useRef(holdSessionDuringHandoff);
  const statusRef = useRef<LabStatus>(status);
  const sessionOwnedRef = useRef(false);
  const playIndexRef = useRef<(index: number, reason: string) => Promise<void>>(async () => undefined);
  const runIdRef = useRef(0);
  const logIdRef = useRef(0);
  const startedAtRef = useRef(Date.now());
  const logRef = useRef<(message: string, level?: LogLevel) => void>(() => undefined);
  const publishSessionRef = useRef<(state?: 'handoff') => void>(() => undefined);

  currentQueueRef.current = queue;
  currentIndexRef.current = queueIndex;
  transportRef.current = transport;
  handoffRef.current = handoff;
  sourceChoiceRef.current = sourceChoice;
  autoAdvanceRef.current = autoAdvance;
  testVolumeRef.current = testVolume;
  testMutedRef.current = testMuted;
  sessionEnabledRef.current = ownMediaSession;
  holdSessionRef.current = holdSessionDuringHandoff;
  statusRef.current = status;

  const log = useCallback((message: string, level: LogLevel = 'info') => {
    const elapsed = Math.max(0, Date.now() - startedAtRef.current);
    const time = `${String(Math.floor(elapsed / 60_000)).padStart(2, '0')}:${String(Math.floor((elapsed % 60_000) / 1000)).padStart(2, '0')}.${String(elapsed % 1000).padStart(3, '0')}`;
    const entry = { id: ++logIdRef.current, time, message, level } satisfies LogEntry;
    setEntries((previous) => [...previous.slice(-299), entry]);
  }, []);
  logRef.current = log;

  const setLabStatus = useCallback((next: LabStatus) => {
    statusRef.current = next;
    setStatus(next);
  }, []);

  const applyMediaSession = useCallback((override?: 'handoff') => {
    if (!sessionEnabledRef.current || typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const session = navigator.mediaSession;
    const track = activeTrackRef.current;
    const audio = activeAudioRef.current;
    if (!track) {
      try {
        session.metadata = null;
      } catch {
        // Metadata is optional.
      }
    } else if (typeof MediaMetadata !== 'undefined') {
      try {
        session.metadata = new MediaMetadata({
          title: track.title,
          artist: track.user?.username ?? 'SoundCloud',
          album: queueTitle,
          artwork: track.artwork_url
            ? [{
                src: track.artwork_url.replace(/-(large|original|t\d+x\d+)(?=\.)/i, '-t300x300'),
                sizes: '300x300',
                type: 'image/jpeg',
              }]
            : [],
        });
      } catch {
        // MediaMetadata artwork is optional and varies by browser.
      }
    }
    try {
      if (!track) {
        session.playbackState = 'none';
      } else if (override === 'handoff' && holdSessionRef.current) {
        session.playbackState = 'playing';
      } else {
        session.playbackState = audio && !audio.paused && !audio.ended ? 'playing' : 'paused';
      }
      if (audio && Number.isFinite(audio.duration) && audio.duration > 0 && typeof session.setPositionState === 'function') {
        session.setPositionState({
          duration: audio.duration,
          playbackRate: Number.isFinite(audio.playbackRate) && audio.playbackRate > 0 ? audio.playbackRate : 1,
          position: Math.min(audio.duration, Math.max(0, audio.currentTime || 0)),
        });
      }
    } catch {
      // Position state and playbackState are best-effort diagnostics.
    }
  }, [queueTitle]);
  publishSessionRef.current = (state) => applyMediaSession(state);

  const createAudio = useCallback((role: 'active' | 'standby' = 'active'): HTMLAudioElement => {
    const audio = new Audio();
    audio.preload = 'auto';
    audio.setAttribute('playsinline', '');
    audio.className = 'playback-lab-audio';
    audio.dataset.playbackLabRole = role;
    audio.volume = testVolumeRef.current;
    audio.muted = testMutedRef.current;
    audioRoleRef.current.set(audio, role);
    audioElementsRef.current.add(audio);
    if (audioHostRef.current) audioHostRef.current.appendChild(audio);

    const add = (name: string, listener: EventListener) => {
      audio.addEventListener(name, listener);
      const listeners = audioListenersRef.current.get(audio) ?? [];
      listeners.push([name, listener]);
      audioListenersRef.current.set(audio, listeners);
    };

    const observedEvents = [
      'loadstart', 'emptied', 'loadedmetadata', 'loadeddata', 'canplay', 'canplaythrough',
      'playing', 'play', 'pause', 'waiting', 'stalled', 'suspend', 'abort', 'seeking',
      'seeked', 'ratechange', 'volumechange', 'error',
    ];
    for (const eventName of observedEvents) {
      add(eventName, () => {
        const active = activeAudioRef.current === audio;
        const label = audioTrackRef.current.get(audio)?.title ?? 'unassigned element';
        const roleName = audioRoleRef.current.get(audio) ?? role;
        const failure = eventName === 'error' ? mediaErrorLabel(audio) : null;
        logRef.current(
          `${eventName}${active ? ' [active]' : ` [${roleName}]`} · ${label} · t=${fmtClock(audio.currentTime)} · ready=${audio.readyState} · paused=${audio.paused}${failure ? ` · ${failure}` : ''}`,
          eventName === 'error' ? 'error' : eventName === 'stalled' || eventName === 'waiting' ? 'warn' : 'info',
        );
        if (active) {
          if (eventName === 'playing') {
            statusRef.current = 'playing';
            setStatus('playing');
          } else if (eventName === 'pause' && statusRef.current !== 'loading' && !audio.ended) {
            statusRef.current = 'paused';
            setStatus('paused');
          } else if (eventName === 'error') {
            statusRef.current = 'error';
            setStatus('error');
            setErrorMessage(failure ?? 'The media element reported an error.');
          }
          publishSessionRef.current();
        }
      });
    }

    add('timeupdate', () => {
      const active = activeAudioRef.current === audio;
      const last = lastTimeLogRef.current.get(audio) ?? -100;
      if (audio.currentTime - last >= 12 || audio.currentTime < last) {
        lastTimeLogRef.current.set(audio, audio.currentTime);
        logRef.current(`${active ? 'timeupdate [active]' : 'timeupdate [standby]'} · ${audioTrackRef.current.get(audio)?.title ?? 'unassigned'} · ${fmtClock(audio.currentTime)} / ${fmtClock(audio.duration)} · ready=${audio.readyState}`);
      }
      if (active) publishSessionRef.current();
    });

    add('ended', () => {
      if (activeAudioRef.current !== audio) {
        logRef.current(`ended [standby] · ${audioTrackRef.current.get(audio)?.title ?? 'unassigned'}`, 'warn');
        return;
      }
      const index = activeAudioIndexRef.current.get(audio) ?? currentIndexRef.current;
      logRef.current(`Active track ended at index ${index}. auto-advance=${autoAdvanceRef.current}.`);
      if (autoAdvanceRef.current && index + 1 < currentQueueRef.current.length) {
        void playIndexRef.current(index + 1, 'natural ended handoff');
      } else {
        statusRef.current = 'ended';
        setStatus('ended');
        publishSessionRef.current();
      }
    });

    return audio;
  }, []);

  const clearAudioSource = useCallback((audio: HTMLAudioElement, removeElement = false) => {
    const hls = hlsByAudioRef.current.get(audio);
    if (hls) {
      try {
        hls.destroy();
      } catch {
        // Ignore a best-effort MSE cleanup error.
      }
      hlsByAudioRef.current.delete(audio);
    }
    const objectUrl = objectUrlByAudioRef.current.get(audio);
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
      objectUrlByAudioRef.current.delete(audio);
    }
    try {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    } catch {
      // The element may already be detached or in an error state.
    }
    audioTrackRef.current.delete(audio);
    audioSourceLabelRef.current.delete(audio);
    activeAudioIndexRef.current.delete(audio);
    if (activeAudioRef.current === audio) activeAudioRef.current = null;
    if (removeElement) {
      for (const [eventName, listener] of audioListenersRef.current.get(audio) ?? []) {
        audio.removeEventListener(eventName, listener);
      }
      audioListenersRef.current.delete(audio);
      audioElementsRef.current.delete(audio);
      audioRoleRef.current.delete(audio);
      lastTimeLogRef.current.delete(audio);
      audio.remove();
    }
  }, []);

  const getSourcesFor = useCallback(async (track: SCTrack): Promise<AudioSource[]> => {
    const cached = sourceCacheRef.current.get(track.id);
    if (cached) return cached;
    const pending = sourcePromiseRef.current.get(track.id);
    if (pending) return pending;
    const request = buildAudioChain(track)
      .then((sources) => {
        sourceCacheRef.current.set(track.id, sources);
        return sources;
      })
      .finally(() => sourcePromiseRef.current.delete(track.id));
    sourcePromiseRef.current.set(track.id, request);
    return request;
  }, []);

  const attachSource = useCallback(async (
    audio: HTMLAudioElement,
    track: SCTrack,
    source: AudioSource,
    mode: TransportMode,
    runId: number,
    reason: string,
  ): Promise<void> => {
    clearAudioSource(audio, false);
    audio.preload = 'auto';
    audio.volume = testVolumeRef.current;
    audio.muted = testMutedRef.current;
    audioTrackRef.current.set(audio, track);

    logRef.current(`Resolving ${source.label} (${source.kind}) for “${track.title}” via ${mode}; handoff reason: ${reason}.`);
    const signedUrl = await source.resolveUrl();
    if (runId !== runIdRef.current) throw new Error('This test was superseded by a newer action.');
    let finalUrl = signedUrl;
    let usingBlob = false;
    const downloadWholeTrack = mode === 'blob' || (mode === 'hls-download-handoff' && reason !== 'initial' && reason !== 'preload' && source.kind === 'hls');
    if (downloadWholeTrack) {
      logRef.current(`Downloading the complete ${source.kind.toUpperCase()} source before playback. This can take time and data.`);
      const blob = await source.download();
      if (runId !== runIdRef.current) throw new Error('This test was superseded while the download was running.');
      if (!blob.size) throw new Error('The downloaded audio was empty.');
      finalUrl = URL.createObjectURL(blob);
      objectUrlByAudioRef.current.set(audio, finalUrl);
      usingBlob = true;
      logRef.current(`Downloaded ${Math.round(blob.size / 1024)} KiB (${blob.type || 'unknown MIME'}); using a local blob URL.`, 'good');
    }

    const wantsHlsJs = !usingBlob && source.kind === 'hls' && (
      mode === 'cache-first' || mode === 'app-chain' || mode === 'hlsjs' || mode === 'hls-download-handoff'
    );
    if (wantsHlsJs) {
      const { default: HlsJs } = await import('hls.js');
      if (runId !== runIdRef.current) throw new Error('This test was superseded while hls.js loaded.');
      if (HlsJs.isSupported()) {
        const hls = new HlsJs({ enableWorker: true, lowLatencyMode: false, backBufferLength: 30 });
        hlsByAudioRef.current.set(audio, hls);
        const fatal = new Promise<never>((_resolve, reject) => {
          hls.on(HlsJs.Events.ERROR, (_event, data) => {
            const detail = `hls.js fatal error: ${data?.details ?? data?.type ?? 'unknown'}`;
            logRef.current(`hls.js ERROR · fatal=${Boolean(data?.fatal)} · ${data?.details ?? data?.type ?? 'unknown detail'}`, data?.fatal ? 'error' : 'warn');
            if (data?.fatal) {
              reject(new Error(detail));
              if (activeAudioRef.current === audio) {
                statusRef.current = 'error';
                setStatus('error');
                setErrorMessage(detail);
              }
            }
          });
          hls.on(HlsJs.Events.MANIFEST_PARSED, () => logRef.current('hls.js manifest parsed.'));
          hls.on(HlsJs.Events.LEVEL_LOADED, (_event, data) => logRef.current(`hls.js level loaded${data?.details?.totalduration ? ` (${Math.round(data.details.totalduration)}s)` : ''}.`));
        });
        void fatal.catch(() => undefined);
        hls.loadSource(finalUrl);
        hls.attachMedia(audio);
        logRef.current(`Attached HLS through hls.js / MediaSource: ${safeSourceLabel(finalUrl)}.`);
        const probe = waitForPlayable(audio, 20_000);
        try {
          await Promise.race([probe.promise, fatal]);
        } finally {
          probe.cancel();
        }
      } else if (mode === 'hlsjs') {
        throw new Error('hls.js reports MediaSource is not supported in this browser.');
      } else {
        logRef.current('hls.js is unsupported here; falling back to the browser-native HLS path.', 'warn');
        audio.src = finalUrl;
        audio.load();
        const probe = waitForPlayable(audio, 20_000);
        try {
          await probe.promise;
        } finally {
          probe.cancel();
        }
      }
    } else {
      audio.src = finalUrl;
      audio.load();
      logRef.current(`Set HTMLAudioElement source to ${safeSourceLabel(finalUrl)}${usingBlob ? ' (downloaded copy)' : ''}.`);
      const probe = waitForPlayable(audio, 20_000);
      try {
        await probe.promise;
      } finally {
        probe.cancel();
      }
    }

    if (runId !== runIdRef.current) throw new Error('This test was superseded while waiting for media data.');
    audioTrackRef.current.set(audio, track);
    audioSourceLabelRef.current.set(audio, `${source.label}${usingBlob ? ' · downloaded blob' : ''}`);
    logRef.current(`Playable readiness reached: readyState=${audio.readyState}, networkState=${audio.networkState}, duration=${fmtClock(audio.duration)}. This is not proof of audible output.`, 'good');
  }, [clearAudioSource]);

  const attachCachedBlob = useCallback(async (
    audio: HTMLAudioElement,
    track: SCTrack,
    blob: Blob,
    runId: number,
  ) => {
    clearAudioSource(audio, false);
    audio.preload = 'auto';
    audio.volume = testVolumeRef.current;
    audio.muted = testMutedRef.current;
    audioTrackRef.current.set(audio, track);
    const localUrl = URL.createObjectURL(blob);
    objectUrlByAudioRef.current.set(audio, localUrl);
    audio.src = localUrl;
    audio.load();
    logRef.current(`Attached the stored browser copy (${Math.round(blob.size / 1024)} KiB, ${blob.type || 'unknown MIME'}) as a local blob.`);
    const probe = waitForPlayable(audio, 15_000);
    try {
      await probe.promise;
    } finally {
      probe.cancel();
    }
    if (runId !== runIdRef.current) throw new Error('This test was superseded while waiting for the cached copy.');
    audioTrackRef.current.set(audio, track);
    audioSourceLabelRef.current.set(audio, 'Stored browser audio cache');
    logRef.current(`Cached copy reached playable readiness (readyState=${audio.readyState}). This is not proof of audible output.`, 'good');
  }, [clearAudioSource]);

  const scanTrack = useCallback(async (track: SCTrack): Promise<AudioSource[]> => {
    try {
      const sources = await getSourcesFor(track);
      if (currentQueueRef.current[currentIndexRef.current]?.id === track.id) {
        setSourceOptions(sources.map(({ key, label, kind }) => ({ key, label, kind })));
        if (sourceChoiceRef.current !== 'auto' && !sources.some((source) => source.key === sourceChoiceRef.current)) {
          setSourceChoice('auto');
          sourceChoiceRef.current = 'auto';
        }
      }
      return sources;
    } catch (error) {
      if (currentQueueRef.current[currentIndexRef.current]?.id === track.id) {
        setSourceOptions([]);
      }
      throw error;
    }
  }, [getSourcesFor]);

  const preloadNext = useCallback(async (index: number, sessionRunId: number) => {
    if (handoffRef.current !== 'preload-next' || !autoAdvanceRef.current) return;
    const nextIndex = index + 1;
    const track = currentQueueRef.current[nextIndex];
    if (!track) return;
    const transportAtStart = transportRef.current;
    const sourceChoiceAtStart = sourceChoiceRef.current;
    if (
      preparedRef.current?.index === nextIndex &&
      preparedRef.current.transport === transportAtStart &&
      preparedRef.current.sourceChoice === sourceChoiceAtStart
    ) return;
    if (preparedRef.current) {
      clearAudioSource(preparedRef.current.audio, true);
      preparedRef.current = null;
    }
    const spare = createAudio('standby');
    audioTrackRef.current.set(spare, track);
    audioRoleRef.current.set(spare, 'standby');
    logRef.current(`Preloading next queue item ${nextIndex + 1}/${currentQueueRef.current.length}: “${track.title}”.`);
    try {
      if (transportAtStart === 'cache-first' && sourceChoiceAtStart === 'auto') {
        const cached = await getCachedAudio(track.id);
        if (sessionRunId !== runIdRef.current || handoffRef.current !== 'preload-next' || transportRef.current !== transportAtStart || sourceChoiceRef.current !== sourceChoiceAtStart) {
          clearAudioSource(spare, true);
          return;
        }
        if (cached) {
          try {
            await attachCachedBlob(spare, track, cached, sessionRunId);
            if (sessionRunId !== runIdRef.current || handoffRef.current !== 'preload-next' || transportRef.current !== transportAtStart || sourceChoiceRef.current !== sourceChoiceAtStart) {
              clearAudioSource(spare, true);
              return;
            }
            preparedRef.current = {
              index: nextIndex,
              audio: spare,
              sourceLabel: 'Stored browser audio cache',
              transport: transportAtStart,
              sourceChoice: sourceChoiceAtStart,
            };
            logRef.current(`Cached next track is staged on a second media element.`, 'good');
            return;
          } catch (error) {
            if (sessionRunId !== runIdRef.current) throw error;
            logRef.current(`Cached preload failed; will try network sources: ${errorText(error)}.`, 'warn');
            clearAudioSource(spare, false);
          }
        } else {
          logRef.current(`No stored browser copy for “${track.title}”; preloading from the network chain.`);
        }
      }
      const sources = await scanTrack(track);
      if (sessionRunId !== runIdRef.current || handoffRef.current !== 'preload-next' || transportRef.current !== transportAtStart || sourceChoiceRef.current !== sourceChoiceAtStart || currentQueueRef.current[nextIndex]?.id !== track.id) {
        clearAudioSource(spare, true);
        return;
      }
      const attempts = chooseAttempts(sources, transportAtStart === 'cache-first' ? 'app-chain' : transportAtStart, sourceChoiceAtStart);
      if (!attempts.length) throw new Error('No source matches the selected method for the next track.');
      let picked: AudioSource | null = null;
      let lastError: unknown = null;
      for (const candidate of attempts) {
        try {
          await attachSource(spare, track, candidate, transportAtStart, sessionRunId, 'preload');
          picked = candidate;
          break;
        } catch (error) {
          if (sessionRunId !== runIdRef.current || transportRef.current !== transportAtStart || sourceChoiceRef.current !== sourceChoiceAtStart) throw error;
          lastError = error;
          logRef.current(`Preload failed for ${candidate.label}: ${errorText(error)}.`, 'warn');
          clearAudioSource(spare, false);
          if (transportAtStart !== 'cache-first' && transportAtStart !== 'app-chain' && transportAtStart !== 'hls-download-handoff') throw error;
        }
      }
      if (!picked) throw lastError instanceof Error ? lastError : new Error('All preload sources failed.');
      if (sessionRunId !== runIdRef.current || handoffRef.current !== 'preload-next' || transportRef.current !== transportAtStart || sourceChoiceRef.current !== sourceChoiceAtStart) {
        clearAudioSource(spare, true);
        return;
      }
      preparedRef.current = {
        index: nextIndex,
        audio: spare,
        sourceLabel: picked.label,
        transport: transportAtStart,
        sourceChoice: sourceChoiceAtStart,
      };
      logRef.current(`Next track is staged on a second media element: ${picked.label}.`, 'good');
    } catch (error) {
      clearAudioSource(spare, true);
      if (sessionRunId === runIdRef.current) logRef.current(`Could not preload the next track: ${errorText(error)}. It will resolve at handoff instead.`, 'warn');
    }
  }, [attachCachedBlob, attachSource, clearAudioSource, createAudio, scanTrack]);

  const playIndex = useCallback(async (index: number, reason: string) => {
    const tracks = currentQueueRef.current;
    const track = tracks[index];
    if (!track) {
      logRef.current(`No track at queue index ${index}.`, 'warn');
      return;
    }
    const runId = ++runIdRef.current;
    const strategy = handoffRef.current;
    const previousAudio = activeAudioRef.current;
    const previousIndex = previousAudio ? activeAudioIndexRef.current.get(previousAudio) : undefined;
    const prepared = preparedRef.current;
    const staged = strategy === 'preload-next' && prepared?.index === index &&
      prepared.transport === transportRef.current && prepared.sourceChoice === sourceChoiceRef.current
      ? prepared
      : null;
    if (prepared && !staged) {
      preparedRef.current = null;
      clearAudioSource(prepared.audio, true);
      logRef.current('Discarded a stale preloaded element because the selected track, source, or handoff no longer matches.');
    } else if (staged) {
      preparedRef.current = null;
    }

    let target: HTMLAudioElement;
    if (staged) {
      target = staged.audio;
      audioRoleRef.current.set(target, 'active');
      target.dataset.playbackLabRole = 'active';
      logRef.current(`Using the already-staged second element for “${track.title}” via ${staged.sourceLabel}.`);
    } else if (strategy === 'reuse' && previousAudio) {
      target = previousAudio;
      clearAudioSource(target, false);
      logRef.current('Handoff strategy: reuse the active HTMLAudioElement.');
    } else {
      target = createAudio('active');
      if (strategy === 'release-first' && previousAudio) {
        activeAudioRef.current = null;
        logRef.current('Handoff strategy: pausing and releasing the previous resource before resolving the next one.', 'warn');
        clearAudioSource(previousAudio, true);
      } else if (strategy === 'keep-until-ready' && previousAudio) {
        logRef.current('Handoff strategy: leaving the previous media resource attached until the next track is ready.');
      } else if (strategy === 'preload-next' && previousAudio) {
        logRef.current('Preload handoff: keeping the current element while the staged element starts.');
      }
    }

    currentIndexRef.current = index;
    setQueueIndex(index);
    activeTrackRef.current = track;
    activeAudioIndexRef.current.set(target, index);
    audioTrackRef.current.set(target, track);
    audioRoleRef.current.set(target, 'active');
    target.dataset.playbackLabRole = 'active';
    setErrorMessage(null);
    setLabStatus('loading');
    const isHandoff = reason !== 'initial' && reason !== 'start';
    logRef.current(`Test ${index + 1}/${tracks.length}: “${track.title}” · preset=${presetRef.current} · transport=${transportRef.current} · handoff=${strategy} · reason=${reason}.`);
    publishSessionRef.current(isHandoff ? 'handoff' : undefined);

    try {
      if (!staged) {
        let loadedFromCache = false;
        if (transportRef.current === 'cache-first' && sourceChoiceRef.current === 'auto') {
          const cached = await getCachedAudio(track.id);
          if (runId !== runIdRef.current) return;
          if (cached) {
            try {
              await attachCachedBlob(target, track, cached, runId);
              loadedFromCache = true;
            } catch (error) {
              if (runId !== runIdRef.current) return;
              logRef.current(`Stored copy was unavailable or damaged; falling back to network sources: ${errorText(error)}.`, 'warn');
              clearAudioSource(target, false);
            }
          } else {
            logRef.current(`No stored browser copy for “${track.title}”; using the network source chain.`);
          }
        } else if (transportRef.current === 'cache-first') {
          logRef.current('An exact source was selected, so the stored-copy shortcut is bypassed for this test.');
        }

        if (!loadedFromCache) {
          const sources = await scanTrack(track);
          if (runId !== runIdRef.current) return;
          const attemptMode = transportRef.current === 'cache-first' ? 'app-chain' : transportRef.current;
          const attempts = chooseAttempts(sources, attemptMode, sourceChoiceRef.current);
          if (!attempts.length) {
            if (transportRef.current === 'native-progressive') throw new Error('This track has no progressive/file source. Try App-like chain or another track.');
            if (transportRef.current === 'native-hls' || transportRef.current === 'hlsjs') throw new Error('This track has no HLS variant. Try App-like chain or another track.');
            throw new Error('No playable source was returned for this track.');
          }
          let selected: AudioSource | null = null;
          let lastError: unknown = null;
          for (const source of attempts) {
            try {
              await attachSource(target, track, source, transportRef.current, runId, reason === 'initial' || reason === 'start' ? 'initial' : reason);
              selected = source;
              break;
            } catch (error) {
              if (runId !== runIdRef.current) return;
              lastError = error;
              logRef.current(`${source.label} failed: ${errorText(error)}.`, 'warn');
              clearAudioSource(target, false);
              if (transportRef.current !== 'cache-first' && transportRef.current !== 'app-chain' && transportRef.current !== 'hls-download-handoff') throw error;
            }
          }
          if (!selected) throw lastError instanceof Error ? lastError : new Error('Every candidate source failed.');
        }
      }

      if (runId !== runIdRef.current) return;
      audioTrackRef.current.set(target, track);
      activeAudioIndexRef.current.set(target, index);
      audioRoleRef.current.set(target, 'active');
      activeAudioRef.current = target;
      activeTrackRef.current = track;
      target.volume = testVolumeRef.current;
      target.muted = testMutedRef.current;
      publishSessionRef.current(isHandoff ? 'handoff' : undefined);
      logRef.current('Calling HTMLMediaElement.play(). A resolved promise only confirms the browser accepted playback; it cannot confirm audible output.');
      await target.play();
      if (runId !== runIdRef.current) return;
      setLabStatus('playing');
      setErrorMessage(null);
      logRef.current(`play() promise resolved; paused=${target.paused}, readyState=${target.readyState}, currentTime=${target.currentTime.toFixed(2)}. This still does not prove sound reached the speaker.`, 'good');
      publishSessionRef.current();

      if (previousAudio && previousAudio !== target && previousAudio !== staged?.audio) {
        clearAudioSource(previousAudio, true);
      }
      if (strategy === 'preload-next' && autoAdvanceRef.current) void preloadNext(index, runId);
    } catch (error) {
      if (runId !== runIdRef.current) return;
      const blockedByPolicy = isAutoplayError(error);
      const message = blockedByPolicy
        ? 'The browser blocked play(). Tap Play in this page while it is foregrounded, then try the handoff again.'
        : errorText(error);
      setErrorMessage(message);
      setLabStatus('error');
      logRef.current(`Playback attempt failed: ${message}`, 'error');
      const canRestorePrevious = strategy === 'keep-until-ready' && previousAudio && previousAudio !== target && !previousAudio.paused;
      if (canRestorePrevious && previousIndex !== undefined) {
        activeAudioRef.current = previousAudio;
        activeTrackRef.current = audioTrackRef.current.get(previousAudio) ?? null;
        currentIndexRef.current = previousIndex;
        setQueueIndex(previousIndex);
        clearAudioSource(target, true);
        logRef.current('The next track failed; kept the old playing element active.', 'warn');
        publishSessionRef.current();
      } else if (blockedByPolicy) {
        // Keep the resolved source attached. The next foreground tap can retry
        // play() directly under a fresh user gesture instead of re-fetching it.
        activeAudioRef.current = target;
        activeTrackRef.current = track;
        activeAudioIndexRef.current.set(target, index);
        audioTrackRef.current.set(target, track);
        publishSessionRef.current();
      } else if (target !== previousAudio || activeAudioRef.current !== target) {
        clearAudioSource(target, true);
        publishSessionRef.current();
      }
    }
  }, [attachSource, clearAudioSource, createAudio, preloadNext, scanTrack, setLabStatus]);
  playIndexRef.current = playIndex;

  const installQueue = useCallback((tracks: SCTrack[], title: string, startIndex = 0) => {
    runIdRef.current += 1;
    for (const audio of [...audioElementsRef.current]) clearAudioSource(audio, true);
    activeAudioRef.current = null;
    activeTrackRef.current = null;
    preparedRef.current = null;
    currentQueueRef.current = tracks;
    currentIndexRef.current = Math.max(0, Math.min(startIndex, Math.max(0, tracks.length - 1)));
    setQueue(tracks);
    setQueueIndex(currentIndexRef.current);
    setQueueTitle(title);
    setSourceOptions([]);
    setSourceChoice('auto');
    sourceChoiceRef.current = 'auto';
    setErrorMessage(null);
    setSnapshot(null);
    setLabStatus(tracks.length ? 'ready' : 'idle');
    logRef.current(`Loaded ${tracks.length} track${tracks.length === 1 ? '' : 's'} into the isolated lab queue: ${title}.`);
    if (tracks.length) publishSessionRef.current();
  }, [clearAudioSource, setLabStatus]);

  const loadFromInput = useCallback(async (event?: React.FormEvent<HTMLFormElement>) => {
    event?.preventDefault();
    const value = input.trim();
    if (!value) return;
    setQueueBusy(true);
    setErrorMessage(null);
    const safeInput = /^\d{5,}$/.test(value) ? `playlist ID ${value}` : safeSourceLabel(value);
    logRef.current(`Resolving test input: ${safeInput}.`);
    try {
      let playlistId: number | null = null;
      let profilePlaylistRef: { username: string; id: string } | null = null;
      if (/^\d{5,}$/.test(value)) playlistId = Number(value);
      else {
        try {
          const parsed = new URL(value, window.location.href);
          const isJacosHost = parsed.origin === window.location.origin
            || parsed.hostname === 'jac-os.pages.dev'
            || parsed.hostname.endsWith('.jac-os.pages.dev');
          if (isJacosHost) {
            const profileMatch = parsed.pathname.match(/^\/playlist\/@([^/]+)\/([^/]+)\/?$/i);
            if (profileMatch) {
              profilePlaylistRef = {
                username: decodeURIComponent(profileMatch[1]),
                id: decodeURIComponent(profileMatch[2]),
              };
            } else {
              const match = parsed.pathname.match(/^\/playlist\/(\d{5,})(?:\/|$)/i);
              if (match) playlistId = Number(match[1]);
            }
          }
        } catch {
          // Let SoundCloud's resolver provide the useful URL error below.
        }
      }

      let tracks: SCTrack[] = [];
      let title = 'SoundCloud track';
      if (profilePlaylistRef) {
        const { username, id } = profilePlaylistRef;
        const local = currentUsername()?.toLowerCase() === username.toLowerCase() ? getLocalPlaylist(id) : null;
        if (local) {
          tracks = local.tracks;
          title = local.name;
        } else {
          const playlist = await getProfilePlaylist(username, id);
          if (!playlist) throw new Error(`Could not load @${username}’s JACos playlist “${id}”. It may be private or unavailable; try “Use app queue” instead.`);
          const ids = playlist.tracks.map((track) => track.id).filter((trackId) => Number.isFinite(trackId));
          const hydrated = await getTracksByIds(ids).catch(() => [] as SCTrack[]);
          const byId = new Map(hydrated.map((track) => [track.id, track]));
          tracks = playlist.tracks.map((snapshot) => {
            const fallback = profilePlaylistSnapshot(snapshot);
            const full = byId.get(snapshot.id);
            if (!full) return fallback;
            return {
              ...full,
              title: full.title || snapshot.title,
              duration: full.duration || snapshot.duration,
              artwork_url: full.artwork_url ?? snapshot.artwork_url,
              permalink_url: full.permalink_url ?? snapshot.permalink_url ?? undefined,
              permalink: full.permalink ?? snapshot.permalink ?? undefined,
            };
          }).filter((track) => typeof track.duration === 'number');
          title = playlist.name;
        }
      } else if (playlistId !== null) {
        const playlist = await getPlaylist(playlistId);
        tracks = (playlist.tracks ?? []).filter((track): track is SCTrack => typeof track?.duration === 'number');
        title = playlist.title;
      } else {
        const resolved = await resolveUrl(value);
        if (resolved.kind === 'track') {
          tracks = [resolved.track];
          title = resolved.track.title;
        } else if (resolved.kind === 'playlist') {
          const playlist = await getPlaylist(resolved.playlist.id);
          tracks = (playlist.tracks ?? []).filter((track): track is SCTrack => typeof track?.duration === 'number');
          title = playlist.title;
        } else {
          throw new Error('That link resolves to a profile, not a track or playlist. Paste a SoundCloud or JACos playlist link, a SoundCloud track link, or playlist ID.');
        }
      }
      if (!tracks.length) throw new Error('No playable track entries were found in that playlist.');
      installQueue(tracks, title);
    } catch (error) {
      setErrorMessage(errorText(error));
      logRef.current(`Could not load test queue: ${errorText(error)}`, 'error');
    } finally {
      setQueueBusy(false);
    }
  }, [input, installQueue]);

  const useMainPlayerQueue = useCallback(() => {
    if (!appQueue.length) return;
    const start = Math.min(Math.max(0, appQueueIndex), appQueue.length - 1);
    const tracks = appQueue.slice(start);
    installQueue(tracks, 'Current app-player queue snapshot');
    logRef.current('Copied the currently loaded app-player queue into the lab. The app player stays paused; test playback uses separate audio elements.');
  }, [appQueue, appQueueIndex, installQueue]);

  const togglePlay = useCallback(() => {
    const audio = activeAudioRef.current;
    if (audio && !audio.paused && !audio.ended) {
      audio.pause();
      return;
    }
    if (audio && (statusRef.current === 'paused' || statusRef.current === 'error') && audio.src && !audio.error) {
      if (audio.ended) {
        try { audio.currentTime = 0; } catch { /* metadata may not be seekable */ }
      }
      void audio.play().then(() => {
        setLabStatus('playing');
        logRef.current('Manual Play tap accepted by the browser. This is not an acoustic measurement.', 'good');
      }).catch((error: unknown) => {
        const message = isAutoplayError(error) ? 'The browser still blocked playback. Check the device’s media/volume state.' : errorText(error);
        setErrorMessage(message);
        setLabStatus('error');
        logRef.current(`Manual play() failed: ${message}`, 'error');
      });
      return;
    }
    const start = Math.min(currentIndexRef.current, Math.max(0, currentQueueRef.current.length - 1));
    void playIndexRef.current(start, statusRef.current === 'error' ? 'retry' : 'start');
  }, [setLabStatus]);

  const stopLab = useCallback(() => {
    runIdRef.current += 1;
    for (const audio of [...audioElementsRef.current]) clearAudioSource(audio, true);
    activeAudioRef.current = null;
    activeTrackRef.current = null;
    preparedRef.current = null;
    setSnapshot(null);
    setErrorMessage(null);
    setLabStatus(currentQueueRef.current.length ? 'ready' : 'idle');
    logRef.current('Stopped and detached all lab audio elements. The app’s saved volume and mute settings were not changed.');
    publishSessionRef.current();
  }, [clearAudioSource, setLabStatus]);

  const setTestLevel = useCallback((volume: number, muted: boolean) => {
    testVolumeRef.current = volume;
    testMutedRef.current = muted;
    setTestVolume(volume);
    setTestMuted(muted);
    for (const audio of audioElementsRef.current) {
      audio.volume = volume;
      audio.muted = muted;
    }
    logRef.current(`Test-only output changed: ${Math.round(volume * 100)}%${muted ? ', muted' : ', unmuted'}. Saved player preferences remain ${Math.round(savedVolume * 100)}%${savedMuted ? ', muted' : ', unmuted'}.`);
  }, [savedMuted, savedVolume]);

  const applyPreset = (preset: PlaybackPreset) => {
    if (['loading', 'playing', 'paused'].includes(statusRef.current)) return;
    setPresetId(preset.id);
    presetRef.current = `${preset.id} · ${preset.title}`;
    setTransport(preset.transport);
    transportRef.current = preset.transport;
    setHandoff(preset.handoff);
    handoffRef.current = preset.handoff;
    setSourceChoice('auto');
    sourceChoiceRef.current = 'auto';
    setAutoAdvance(true);
    autoAdvanceRef.current = true;
    setOwnMediaSession(true);
    sessionEnabledRef.current = true;
    setHoldSessionDuringHandoff(true);
    holdSessionRef.current = true;
    if (statusRef.current === 'error') {
      setErrorMessage(null);
      setLabStatus(currentQueueRef.current.length ? 'ready' : 'idle');
    }
    logRef.current(`Preset ${preset.id} selected: ${preset.title}. Automatic track advance and lab lock-screen controls are enabled.`);
  };

  const markCustomSettings = (description: string) => {
    setPresetId('custom');
    presetRef.current = 'Custom settings';
    logRef.current(`${description} Custom settings are now active.`);
  };

  useEffect(() => {
    stopPlayback();
    logRef.current('Playback Lab opened. The shared app player has been paused; all experiments use separate HTMLAudioElement instances.');
    logRef.current('The page can report media events and playhead movement, but it cannot measure whether the phone speaker actually emitted sound.', 'warn');
    const audio = document.createElement('audio');
    setCapabilities({
      userAgent: navigator.userAgent,
      nativeHls: `${audio.canPlayType('application/vnd.apple.mpegurl') || 'no'} / ${audio.canPlayType('application/x-mpegURL') || 'no'}`,
      mp3: audio.canPlayType('audio/mpeg') || 'no',
      mediaSource: typeof MediaSource !== 'undefined' && MediaSource.isTypeSupported('audio/mp4; codecs="mp4a.40.2"'),
      hlsJs: 'checking…',
      mediaSession: 'mediaSession' in navigator,
    });
    void import('hls.js').then(({ default: HlsJs }) => {
      setCapabilities((previous) => previous ? { ...previous, hlsJs: HlsJs.isSupported() ? 'supported' : 'not supported' } : previous);
    }).catch(() => setCapabilities((previous) => previous ? { ...previous, hlsJs: 'failed to load' } : previous));
    return () => {
      runIdRef.current += 1;
      for (const element of [...audioElementsRef.current]) clearAudioSource(element, true);
      preparedRef.current = null;
    };
  }, [clearAudioSource, stopPlayback]);

  useEffect(() => {
    const track = queue[queueIndex];
    setSourceOptions([]);
    if (!track) return;
    let current = true;
    void getSourcesFor(track).then((sources) => {
      if (!current) return;
      setSourceOptions(sources.map(({ key, label, kind }) => ({ key, label, kind })));
      if (sourceChoiceRef.current !== 'auto' && !sources.some((source) => source.key === sourceChoiceRef.current)) {
        setSourceChoice('auto');
        sourceChoiceRef.current = 'auto';
      }
      logRef.current(`Source list ready for “${track.title}”: ${sources.length} candidate${sources.length === 1 ? '' : 's'}.`);
    }).catch((error) => {
      if (current) logRef.current(`Could not enumerate sources for “${track.title}”: ${errorText(error)}`, 'warn');
    });
    return () => { current = false; };
  }, [getSourcesFor, queue, queueIndex]);

  useEffect(() => {
    for (const audio of audioElementsRef.current) {
      audio.volume = testVolume;
      audio.muted = testMuted;
    }
  }, [testVolume, testMuted]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const audio = activeAudioRef.current;
      if (!audio) {
        setSnapshot(null);
        return;
      }
      let buffered = 'none';
      try {
        const ranges: string[] = [];
        for (let i = 0; i < audio.buffered.length; i += 1) ranges.push(`${fmtClock(audio.buffered.start(i))}–${fmtClock(audio.buffered.end(i))}`);
        if (ranges.length) buffered = ranges.join(', ');
      } catch {
        buffered = 'unavailable';
      }
      setSnapshot({
        currentTime: Number.isFinite(audio.currentTime) ? audio.currentTime : 0,
        duration: Number.isFinite(audio.duration) ? audio.duration : 0,
        readyState: audio.readyState,
        networkState: audio.networkState,
        paused: audio.paused,
        ended: audio.ended,
        buffered,
        currentSrc: safeSourceLabel(audio.currentSrc || audio.src),
        sessionState: 'mediaSession' in navigator ? navigator.mediaSession.playbackState : 'unsupported',
        error: mediaErrorLabel(audio),
      });
      publishSessionRef.current();
    }, 500);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const record = (name: string) => () => {
      const audio = activeAudioRef.current;
      const media = audio
        ? `paused=${audio.paused}, ended=${audio.ended}, t=${fmtClock(audio.currentTime)}, ready=${audio.readyState}, network=${audio.networkState}, source=${safeSourceLabel(audio.currentSrc || audio.src)}`
        : 'no active audio element';
      logRef.current(
        `${name}: visibility=${document.visibilityState}, online=${navigator.onLine}, ${media}, Media Session=${'mediaSession' in navigator ? navigator.mediaSession.playbackState : 'unsupported'}.`,
        name === 'offline' ? 'warn' : 'info',
      );
    };
    const onVisibility = record('visibilitychange');
    const onFreeze = record('freeze');
    const onResume = record('resume');
    const onPageHide = record('pagehide');
    const onPageShow = record('pageshow');
    const onOnline = record('online');
    const onOffline = record('offline');
    document.addEventListener('visibilitychange', onVisibility);
    document.addEventListener('freeze', onFreeze);
    document.addEventListener('resume', onResume);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      document.removeEventListener('freeze', onFreeze);
      document.removeEventListener('resume', onResume);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const restoreAppSession = useCallback(() => {
    if (sessionOwnedRef.current) {
      sessionOwnedRef.current = false;
      window.dispatchEvent(new Event('jacos:media-session-restore'));
    }
  }, []);

  const registerLabSession = useCallback(() => {
    if (!('mediaSession' in navigator)) return;
    const session = navigator.mediaSession;
    const supportedActions: MediaSessionAction[] = [];
    const unsupportedActions: MediaSessionAction[] = [];
    const setHandler = (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
      try {
        session.setActionHandler(action, handler);
        if (handler) supportedActions.push(action);
      } catch {
        // Android/Chrome support differs by action; keep the others available.
        unsupportedActions.push(action);
      }
    };
    const goNext = () => {
      const next = currentIndexRef.current + 1;
      if (next < currentQueueRef.current.length) void playIndexRef.current(next, 'lock-screen next');
      else logRef.current('Lock-screen next requested, but the lab queue has no following track.', 'warn');
    };
    const goPrevious = () => {
      const audio = activeAudioRef.current;
      if (audio && audio.currentTime > 3) {
        audio.currentTime = 0;
        return;
      }
      const previous = currentIndexRef.current - 1;
      if (previous >= 0) void playIndexRef.current(previous, 'lock-screen previous');
      else if (audio) audio.currentTime = 0;
    };
    setHandler('play', () => {
      const audio = activeAudioRef.current;
      if (audio) void audio.play().catch((error: unknown) => logRef.current(`Lock-screen play failed: ${errorText(error)}`, 'error'));
      else if (currentQueueRef.current.length) void playIndexRef.current(currentIndexRef.current, 'lock-screen play');
    });
    setHandler('pause', () => activeAudioRef.current?.pause());
    setHandler('stop', () => stopLab());
    setHandler('nexttrack', goNext);
    setHandler('previoustrack', goPrevious);
    setHandler('seekbackward', (details) => {
      const audio = activeAudioRef.current;
      if (audio) audio.currentTime = Math.max(0, audio.currentTime - (details?.seekOffset ?? 10));
    });
    setHandler('seekforward', (details) => {
      const audio = activeAudioRef.current;
      if (audio) audio.currentTime = Math.min(audio.duration || Infinity, audio.currentTime + (details?.seekOffset ?? 10));
    });
    setHandler('seekto', (details) => {
      const audio = activeAudioRef.current;
      if (audio && typeof details?.seekTime === 'number') audio.currentTime = Math.max(0, Math.min(audio.duration || Infinity, details.seekTime));
    });
    logRef.current(
      `Media Session handlers supported: ${supportedActions.join(', ') || 'none'}${unsupportedActions.length ? `; unsupported: ${unsupportedActions.join(', ')}` : ''}.`,
      unsupportedActions.length ? 'warn' : 'info',
    );
  }, [stopLab]);

  useEffect(() => {
    if (!ownMediaSession || !('mediaSession' in navigator)) {
      restoreAppSession();
      return;
    }
    // The shared PlayerProvider also installs persistent handlers on mount.
    // Register after the shell's mount effects so this explicit diagnostic
    // override wins regardless of React's parent/child effect ordering.
    const timer = window.setTimeout(() => {
      sessionOwnedRef.current = true;
      registerLabSession();
      applyMediaSession();
      logRef.current('Lab owns Media Session metadata/actions. Lock-screen buttons target the isolated test element.');
    }, 0);
    return () => {
      window.clearTimeout(timer);
      restoreAppSession();
    };
  }, [applyMediaSession, ownMediaSession, registerLabSession, restoreAppSession]);

  useEffect(() => {
    if (handoff === 'preload-next') return;
    if (preparedRef.current) {
      clearAudioSource(preparedRef.current.audio, true);
      preparedRef.current = null;
      logRef.current('Discarded the staged next track because the handoff method changed.');
    }
  }, [clearAudioSource, handoff]);

  useEffect(() => {
    const prepared = preparedRef.current;
    if (!prepared || (prepared.transport === transport && prepared.sourceChoice === sourceChoice)) return;
    preparedRef.current = null;
    clearAudioSource(prepared.audio, true);
    logRef.current('Discarded the staged next track because the source method or exact variant changed.');
  }, [clearAudioSource, sourceChoice, transport]);

  const activeTrack = queue[queueIndex] ?? null;
  const nextTrack = queue[queueIndex + 1] ?? null;
  const canUseMainQueue = appQueue.length > 0;
  const selectedPreset = PLAYBACK_PRESETS.find((preset) => preset.id === presetId) ?? null;
  const selectedPresetName = selectedPreset ? `${selectedPreset.id} · ${selectedPreset.title}` : 'Custom settings';
  const presetLocked = queueBusy || ['loading', 'playing', 'paused'].includes(status);
  const clientIdError = Boolean(errorMessage && /client_id/i.test(errorMessage));
  const statusLabel = status === 'ready' ? 'Ready' : status.charAt(0).toUpperCase() + status.slice(1);

  const copyDiagnostics = useCallback(async () => {
    const audio = activeAudioRef.current;
    const current = currentQueueRef.current[currentIndexRef.current];
    const report = [
      'JACos Playback Lab report',
      `Time: ${new Date().toISOString()}`,
      `Page path: ${window.location.pathname}`,
      `Preset: ${presetRef.current}`,
      `Transport: ${transportRef.current}`,
      `Handoff: ${handoffRef.current}`,
      `Exact source: ${sourceChoiceRef.current}`,
      `Auto advance: ${autoAdvanceRef.current}`,
      `Own Media Session: ${sessionEnabledRef.current}; keep playing during handoff: ${holdSessionRef.current}`,
      `App saved volume/mute: ${Math.round(savedVolume * 100)}% / ${savedMuted ? 'muted' : 'unmuted'}`,
      `Test-only volume/mute: ${Math.round(testVolumeRef.current * 100)}% / ${testMutedRef.current ? 'muted' : 'unmuted'}`,
      `Status: ${statusRef.current}`,
      `Track: ${current ? `${current.title} (id ${current.id})` : 'none'}; index ${currentIndexRef.current + 1}/${currentQueueRef.current.length}`,
      `Document visibility: ${document.visibilityState}; online: ${navigator.onLine}; Media Session: ${'mediaSession' in navigator ? navigator.mediaSession.playbackState : 'unsupported'}`,
      `Active source: ${audio ? audioSourceLabelRef.current.get(audio) ?? 'unknown' : 'none'}`,
      `Media element: ${audio ? `paused=${audio.paused}, ended=${audio.ended}, time=${audio.currentTime}, duration=${audio.duration}, readyState=${audio.readyState}, networkState=${audio.networkState}, volume=${audio.volume}, muted=${audio.muted}, src=${safeSourceLabel(audio.currentSrc || audio.src)}` : 'none'}`,
      `Capabilities: ${capabilities ? `native HLS=${capabilities.nativeHls}; MP3=${capabilities.mp3}; MSE audio/mp4=${capabilities.mediaSource}; hls.js=${capabilities.hlsJs}; Media Session=${capabilities.mediaSession}` : 'checking'}`,
      `User agent: ${navigator.userAgent}`,
      '',
      'Event log (newest at bottom):',
      ...entries.map((entry) => `${entry.time} [${entry.level}] ${entry.message}`),
    ].join('\n');
    try {
      await navigator.clipboard.writeText(report);
      logRef.current('Diagnostic report copied to clipboard. It contains no signed stream query tokens.', 'good');
    } catch (error) {
      setErrorMessage(`Could not copy diagnostics: ${errorText(error)}`);
      logRef.current(`Clipboard copy failed: ${errorText(error)}`, 'warn');
    }
  }, [capabilities, entries, savedMuted, savedVolume]);

  const clearLog = useCallback(() => {
    setEntries([]);
    startedAtRef.current = Date.now();
    logRef.current('Event log cleared; diagnostic clock restarted.');
  }, []);

  return (
    <div className="page container playback-lab">
      <header className="playback-lab-head">
        <div className="page-eyebrow">DEVICE TEST · ISOLATED PREVIEW</div>
        <h1>Mobile playback lab</h1>
        <p>Load a queue, pick a preset, and tell me which one stays audible through a locked-screen track change. Tests use isolated audio elements, not the normal player.</p>
      </header>

      <div className="playback-lab-warning" role="note">
        <strong>Diagnostic preview, not a claimed fix.</strong>
        <span>Media events, a resolved <code>play()</code> promise, or a moving playhead cannot prove that sound reached the speaker. Start a test audibly, lock the phone through a track change, then report what you actually heard.</span>
      </div>

      <section className="playback-lab-card playback-lab-load">
        <div className="playback-lab-section-heading">
          <div><span className="playback-lab-step">01</span><h2>Choose a real test queue</h2></div>
          <span className="playback-lab-muted">SoundCloud track/playlist, ID, or JACos playlist link</span>
        </div>
        <form className="playback-lab-load-form" onSubmit={(event) => void loadFromInput(event)}>
          <input
            className="text-input"
            value={input}
            onChange={(event) => setInput(event.target.value)}
            placeholder="Paste SoundCloud or JACos playlist URL"
            aria-label="SoundCloud or JACos playlist URL"
            inputMode="url"
          />
          <button className="btn btn-orange-solid" type="submit" disabled={queueBusy || !input.trim()}>
            {queueBusy ? 'Loading…' : 'Load test queue'}
          </button>
          {canUseMainQueue && (
            <button className="btn btn-outline" type="button" onClick={useMainPlayerQueue} disabled={queueBusy}>
              Use app queue ({appQueue.length})
            </button>
          )}
        </form>
        <p className="playback-lab-help">Tip: if the playlist is already loaded in JACos, copy the current player queue here. The shared player is paused while this lab runs.</p>
        {queue.length > 0 && (
          <div className="playback-lab-queue-summary">
            <span><strong>{queueTitle}</strong> · {queue.length} track{queue.length === 1 ? '' : 's'}</span>
            <span>Test starts at {queueIndex + 1} of {queue.length}</span>
          </div>
        )}
      </section>

      <div className="playback-lab-columns playback-lab-simple-columns">
        <div className="playback-lab-controls">
          <section className="playback-lab-card playback-lab-presets-card">
            <div className="playback-lab-section-heading">
              <div><span className="playback-lab-step">02</span><h2>Choose a test preset</h2></div>
              <span className="playback-lab-muted">4 quick tests</span>
            </div>
            <p className="playback-lab-preset-intro">All four use the same app-like stream path; each changes only how tracks switch, so the results are easy to compare.</p>
            <div className="playback-lab-presets">
              {PLAYBACK_PRESETS.map((preset) => (
                <button
                  className={`playback-lab-option playback-lab-preset${presetId === preset.id ? ' is-selected' : ''}`}
                  type="button"
                  key={preset.id}
                  disabled={presetLocked}
                  aria-pressed={presetId === preset.id}
                  onClick={() => applyPreset(preset)}
                >
                  <span className="playback-lab-preset-letter">{preset.id}</span>
                  <span className="playback-lab-option-copy"><strong>{preset.title}</strong><small>{preset.description}</small></span>
                </button>
              ))}
            </div>
            <p className="playback-lab-help">
              Try a preset, start in the foreground, then lock the phone through a track change. Tell me the letter and whether the next track stayed audible.
              {presetLocked ? ' Stop the current test before switching presets.' : ''}
            </p>
          </section>

          <section className="playback-lab-card playback-lab-quick-output">
            <div className="playback-lab-section-heading">
              <div><span className="playback-lab-step">03</span><h2>Test volume</h2></div>
              <span className="playback-lab-muted">Not saved</span>
            </div>
            <div className="playback-lab-level-row">
              <label htmlFor="lab-volume">Output <strong>{Math.round(testVolume * 100)}%</strong></label>
              <input id="lab-volume" type="range" min="0" max="1" step="0.01" value={testVolume} onChange={(event) => setTestLevel(Number(event.target.value), testMuted)} />
              <button className={`btn ${testMuted ? 'btn-outline' : 'btn-ghost'}`} type="button" onClick={() => setTestLevel(testVolume, !testMuted)}>
                {testMuted ? 'Unmute test' : 'Mute test'}
              </button>
            </div>
            <p className="playback-lab-help">Only the lab audio changes. Your saved app setting stays at {Math.round(savedVolume * 100)}% / {savedMuted ? 'muted' : 'unmuted'}.</p>
          </section>
        </div>

        <div className="playback-lab-monitor">
          <section className="playback-lab-card playback-lab-player-card">
            <div className="playback-lab-section-heading">
              <div><span className="playback-lab-step">04</span><h2>Test monitor</h2></div>
              <span className={`playback-lab-status is-${status}`}>{statusLabel}</span>
            </div>
            <div className="playback-lab-active-preset">
              <span>Selected preset</span>
              <strong>{selectedPresetName}</strong>
            </div>
            {activeTrack ? (
              <div className="playback-lab-now-playing">
                <strong>{activeTrack.title}</strong>
                <span>{activeTrack.user?.username ?? 'Unknown artist'} · {queueIndex + 1}/{queue.length}</span>
                {nextTrack && <small>Next: {nextTrack.title}</small>}
              </div>
            ) : (
              <p className="playback-lab-empty">Load a track or playlist to begin a test.</p>
            )}
            <div className="playback-lab-controls-row">
              <button className="btn btn-orange-solid" type="button" onClick={togglePlay} disabled={!queue.length || status === 'loading'}>
                {status === 'playing' ? 'Pause test' : status === 'loading' ? 'Loading…' : status === 'paused' ? 'Resume test' : status === 'error' ? 'Retry test' : 'Start test'}
              </button>
              <button className="btn btn-outline" type="button" onClick={() => void playIndexRef.current(Math.min(queueIndex + 1, queue.length - 1), 'manual next')} disabled={queue.length < 2 || queueIndex >= queue.length - 1}>Next track</button>
              <button className="btn btn-ghost" type="button" onClick={stopLab} disabled={status === 'idle' || status === 'ready'}>Stop test</button>
            </div>
            {snapshot && (
              <div className="playback-lab-progress">
                <span>{fmtClock(snapshot.currentTime)}</span>
                <input
                  type="range"
                  min="0"
                  max={Math.max(snapshot.duration, 0.1)}
                  step="0.1"
                  value={Math.min(snapshot.currentTime, snapshot.duration || 0)}
                  aria-label="Seek test audio"
                  disabled={!snapshot.duration}
                  onChange={(event) => {
                    const audio = activeAudioRef.current;
                    if (audio) audio.currentTime = Number(event.target.value);
                  }}
                />
                <span>{fmtClock(snapshot.duration)}</span>
              </div>
            )}
            {errorMessage && (
              <div className="playback-lab-error" role="alert">
                {clientIdError && <strong>SoundCloud connection issue — this is not a preset result.</strong>}
                <span>{errorMessage}</span>
                {clientIdError && <small>No track audio started. Retry after the bridge recovers; if this keeps happening, tell me the connection error persisted.</small>}
              </div>
            )}
          </section>

          {queue.length > 0 && (
            <section className="playback-lab-card playback-lab-queue-card">
              <div className="playback-lab-section-heading"><h2>Test queue</h2><span className="playback-lab-muted">{queue.length} tracks</span></div>
              <ol className="playback-lab-track-list">
                {queue.slice(0, 10).map((track, index) => (
                  <li key={`${track.id}-${index}`} className={queueIndex === index ? 'is-current' : ''}>
                    <button type="button" onClick={() => void playIndexRef.current(index, 'queue selection')}>
                      <span className="playback-lab-track-number">{String(index + 1).padStart(2, '0')}</span>
                      <span className="playback-lab-track-copy"><strong>{track.title}</strong><small>{track.user?.username ?? 'Unknown artist'} · {fmtClock((track.duration || 0) / 1000)}</small></span>
                      {queueIndex === index && <span className="playback-lab-current-tag">current</span>}
                    </button>
                  </li>
                ))}
              </ol>
              {queue.length > 10 && <p className="playback-lab-help">Showing the first 10 of {queue.length} tracks. Automatic advance continues through the full queue.</p>}
            </section>
          )}
        </div>
      </div>

      <details className="playback-lab-card playback-lab-advanced">
        <summary>
          <span>Advanced options &amp; diagnostics</span>
          <small>Custom playback methods, browser details, and the report to send me</small>
        </summary>
        <div className="playback-lab-advanced-body">
          <p className="playback-lab-help">You can ignore this for the four presets. If none of them works, these controls let us test a different source path or inspect what Android reported.</p>
          <div className="playback-lab-advanced-grid">
            <section className="playback-lab-card">
              <div className="playback-lab-section-heading">
                <div><span className="playback-lab-step">A1</span><h2>Playback method</h2></div>
                <span className="playback-lab-muted">7 source paths</span>
              </div>
              <div className="playback-lab-methods">
                {TRANSPORTS.map((option) => (
                  <button
                    className={`playback-lab-option${transport === option.id ? ' is-selected' : ''}`}
                    type="button"
                    key={option.id}
                    disabled={presetLocked}
                    aria-pressed={transport === option.id}
                    onClick={() => {
                      setTransport(option.id);
                      transportRef.current = option.id;
                      markCustomSettings(`Transport changed to ${option.title}.`);
                    }}
                  >
                    <span className="playback-lab-radio" aria-hidden="true" />
                    <span className="playback-lab-option-copy"><strong>{option.title}</strong><small>{option.description}</small></span>
                  </button>
                ))}
              </div>
              <label className="playback-lab-field">
                <span>Exact stream candidate</span>
                <select className="text-input" value={sourceChoice} disabled={presetLocked} onChange={(event) => {
                  setSourceChoice(event.target.value);
                  sourceChoiceRef.current = event.target.value;
                  markCustomSettings(`Source selection changed to ${event.target.value === 'auto' ? 'Auto' : sourceOptions.find((source) => source.key === event.target.value)?.label ?? event.target.value}.`);
                }}>
                  <option value="auto">Auto · choose candidate for the selected method</option>
                  {sourceOptions.map((source) => (
                    <option key={source.key} value={source.key}>{source.label} · {source.kind}</option>
                  ))}
                </select>
                <small>Variants are resolved for the current track. Signed CDN URLs are never shown or copied.</small>
              </label>
            </section>

            <section className="playback-lab-card">
              <div className="playback-lab-section-heading">
                <div><span className="playback-lab-step">A2</span><h2>Queue handoff</h2></div>
                <span className="playback-lab-muted">4 strategies</span>
              </div>
              <div className="playback-lab-methods">
                {HANDOFFS.map((option) => (
                  <button
                    className={`playback-lab-option${handoff === option.id ? ' is-selected' : ''}`}
                    type="button"
                    key={option.id}
                    disabled={presetLocked}
                    aria-pressed={handoff === option.id}
                    onClick={() => {
                      setHandoff(option.id);
                      handoffRef.current = option.id;
                      markCustomSettings(`Queue handoff changed to ${option.title}.`);
                    }}
                  >
                    <span className="playback-lab-radio" aria-hidden="true" />
                    <span className="playback-lab-option-copy"><strong>{option.title}</strong><small>{option.description}</small></span>
                  </button>
                ))}
              </div>
              <label className="playback-lab-check">
                <input type="checkbox" checked={autoAdvance} disabled={presetLocked} onChange={(event) => {
                  setAutoAdvance(event.target.checked);
                  autoAdvanceRef.current = event.target.checked;
                  markCustomSettings(`Automatic queue advance ${event.target.checked ? 'enabled' : 'disabled'}.`);
                }} />
                <span><strong>Automatically start the next track</strong><small>Required for a natural locked-screen transition.</small></span>
              </label>
            </section>

            <section className="playback-lab-card">
              <div className="playback-lab-section-heading">
                <div><span className="playback-lab-step">A3</span><h2>Lock-screen session</h2></div>
                <span className="playback-lab-muted">Android Media Session</span>
              </div>
              <label className="playback-lab-check">
                <input type="checkbox" checked={ownMediaSession} disabled={presetLocked} onChange={(event) => {
                  setOwnMediaSession(event.target.checked);
                  sessionEnabledRef.current = event.target.checked;
                  markCustomSettings(`Lab Media Session ownership ${event.target.checked ? 'enabled' : 'disabled'}.`);
                }} />
                <span><strong>Let the lab own lock-screen metadata and buttons</strong><small>When on, lock-screen play/next/pause target the test queue.</small></span>
              </label>
              <label className={`playback-lab-check${!ownMediaSession ? ' is-disabled' : ''}`}>
                <input type="checkbox" checked={holdSessionDuringHandoff} disabled={!ownMediaSession || presetLocked} onChange={(event) => {
                  setHoldSessionDuringHandoff(event.target.checked);
                  holdSessionRef.current = event.target.checked;
                  markCustomSettings(`Lock-screen playback state will ${event.target.checked ? 'remain playing' : 'follow the active element'} during handoffs.`);
                }} />
                <span><strong>Keep reported session “playing” while next loads</strong><small>Changes Media Session state only; it does not create audio.</small></span>
              </label>
            </section>

            <details className="playback-lab-card playback-lab-details">
              <summary>Device capabilities &amp; test steps</summary>
              <div className="playback-lab-details-body">
                {capabilities ? (
                  <dl className="playback-lab-capabilities">
                    <div><dt>Native HLS</dt><dd>{capabilities.nativeHls}</dd></div>
                    <div><dt>MP3</dt><dd>{capabilities.mp3}</dd></div>
                    <div><dt>MediaSource audio/mp4</dt><dd>{capabilities.mediaSource ? 'supported' : 'not supported'}</dd></div>
                    <div><dt>hls.js</dt><dd>{capabilities.hlsJs}</dd></div>
                    <div><dt>Media Session API</dt><dd>{capabilities.mediaSession ? 'available' : 'not available'}</dd></div>
                    <div className="playback-lab-capability-wide"><dt>User agent</dt><dd>{capabilities.userAgent}</dd></div>
                  </dl>
                ) : <p className="playback-lab-help">Checking browser capabilities…</p>}
                <ol className="playback-lab-instructions">
                  <li>Start with preset A, or choose any preset before playback begins.</li>
                  <li>Keep phone media volume audible; start the test while the page is foregrounded.</li>
                  <li>Lock the Android screen and let the current track reach the next one.</li>
                  <li>Tell me the preset letter and whether you heard the next track. If all fail, copy the report below.</li>
                </ol>
              </div>
            </details>
          </div>

          <section className="playback-lab-card playback-lab-log-card">
            <div className="playback-lab-section-heading">
              <div><span className="playback-lab-step">A4</span><h2>Event log</h2></div>
              <div className="playback-lab-log-actions">
                <span className="playback-lab-muted">{entries.length} entries · local to this tab</span>
                <button className="btn btn-outline btn-sm" type="button" onClick={() => void copyDiagnostics()}>Copy report</button>
                <button className="btn btn-ghost btn-sm" type="button" onClick={clearLog}>Clear</button>
              </div>
            </div>
            <div className="playback-lab-log" role="log" aria-live="polite" aria-relevant="additions">
              {entries.length ? entries.slice(-120).map((entry) => (
                <div className={`playback-lab-log-entry is-${entry.level}`} key={entry.id}>
                  <time>{entry.time}</time><span>{entry.message}</span>
                </div>
              )) : <p className="playback-lab-empty">Events will appear here when you load and play a test.</p>}
            </div>
            <p className="playback-lab-help">Copy is manual. Signed stream URL query parameters are removed; nothing is uploaded automatically.</p>
          </section>
        </div>
      </details>

      <div ref={audioHostRef} className="playback-lab-audio-host" aria-hidden="true" />
    </div>
  );
}
