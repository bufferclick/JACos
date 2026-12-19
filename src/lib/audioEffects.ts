/**
 * Optional Web Audio graph helpers for a CORS-clean media element.
 *
 * The shared player deliberately keeps its `<audio>` on the browser's native
 * output path: `createMediaElementSource` permanently captures an element, and
 * cross-origin SoundCloud media without CORS then produces silence. The player
 * no longer attaches that shared element here; its visualiser borrows analysers
 * only if a safe graph is provided.
 *
 * Bass boost and reverb were removed. This optional graph now contains only a
 * transparent limiter and analysers.
 */

/** Kept so old stored settings typecheck; nothing reads them any more. */
export interface TrackEffects {
  bass: number;
  reverb: number;
}

/** @deprecated effects were removed */
export const MAX_BASS = 0;
/** @deprecated effects were removed */
export const MAX_REVERB = 0;

/** @deprecated effects were removed — always 0 dB */
export function bassShelfDb(_pct: number): number {
  return 0;
}

/** @deprecated effects were removed — always 0 dB */
export function bassKickDb(_pct: number): number {
  return 0;
}

/** @deprecated effects were removed — always a dry signal */
export function reverbWet(_pct: number): number {
  return 0;
}

/** @deprecated effects were removed — always a dry signal */
export function reverbDry(_pct: number): number {
  return 1;
}

function clampPct(value: number, max: number): number {
  return Math.max(0, Math.min(max, Number.isFinite(value) ? value : 0));
}

export const DEFAULT_EFFECTS: TrackEffects = { bass: 0, reverb: 0 };

/** Always true now — no EQ, no reverb. */
export function isNeutral(_effects?: TrackEffects): boolean {
  return true;
}

interface Graph {
  ctx: AudioContext;
  source: MediaElementAudioSourceNode;
  /** feeding the visualiser: post-effects, pre-speakers */
  analyser: AnalyserNode;
  splitter: ChannelSplitterNode;
  analyserL: AnalyserNode;
  analyserR: AnalyserNode;
  limiter: DynamicsCompressorNode;
  master: GainNode;
}

let graph: Graph | null = null;
/** set when the element had to be taken back out of the graph (see below) */
let bypassed = false;
/** last settings applied, so resuming restores exactly them */
let currentEffects: TrackEffects = { ...DEFAULT_EFFECTS };

/**
 * Keep phone playback on the browser's native media path. Mobile browsers may
 * suspend a Web Audio context when the screen locks or the tab is backgrounded;
 * once a media element is routed through a MediaElementSource it cannot be
 * restored to native output. The graph only powers a non-essential limiter and
 * visualiser, so mobile devices use the native audio element for reliable
 * background playback.
 */
export function isMobileDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const userAgentData = (navigator as Navigator & { userAgentData?: { mobile?: boolean } }).userAgentData;
  const ios = /iPad|iPhone|iPod/i.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const mobileUa = /Android|\bMobile\b|Windows Phone|IEMobile/i.test(ua);
  const coarsePointer = typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches;
  const smallTouchScreen = typeof window !== 'undefined' &&
    navigator.maxTouchPoints > 0 &&
    Math.min(window.screen.width, window.screen.height) <= 900;

  // Some browsers let phones/tablets request the desktop site, which removes
  // "Mobile" from the UA and could let optional whole-file caching compete with
  // live playback. Touch/coarse-pointer signals catch those devices without
  // relying on the UA alone.
  return !!userAgentData?.mobile || ios || mobileUa ||
    (navigator.maxTouchPoints > 0 && coarsePointer) || smallTouchScreen;
}

export function shouldUseAudioGraph(): boolean {
  return !isMobileDevice();
}

/**
 * Route an audio element through the effect graph. Safe to call repeatedly; the
 * graph is built once (a MediaElementSource can only be created once per
 * element, and creating a second one throws).
 */
export function attachEffects(audio: HTMLAudioElement): Graph | null {
  if (!shouldUseAudioGraph()) return null;
  if (graph) return graph;
  if (bypassed) return null;
  try {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    const ctx = new Ctor();
    const source = ctx.createMediaElementSource(audio);

    // No EQ here any more: the element goes straight into a limiter that only
    // exists to keep peaks sane, then out.
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -1;
    limiter.knee.value = 6;
    limiter.ratio.value = 12;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.2;

    const master = ctx.createGain();

    // The visualiser's tap lives here too. A second `createMediaElementSource`
    // on the same element throws, which is why the bars stopped moving the
    // moment this graph existed: the old tap was built separately and failed.
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.35;
    analyser.minDecibels = -88;
    analyser.maxDecibels = -12;
    const splitter = ctx.createChannelSplitter(2);
    const analyserL = ctx.createAnalyser();
    const analyserR = ctx.createAnalyser();
    for (const a of [analyserL, analyserR]) {
      a.fftSize = 1024;
      a.smoothingTimeConstant = 0.35;
      a.minDecibels = -88;
      a.maxDecibels = -12;
    }

    // source → master → limiter → speakers
    //                     └→ analyser (plus a stereo split for the two-sided view)
    source.connect(master);
    master.connect(limiter);
    limiter.connect(ctx.destination);
    limiter.connect(analyser);
    limiter.connect(splitter);
    splitter.connect(analyserL, 0);
    splitter.connect(analyserR, 1);

    graph = { ctx, source, analyser, splitter, analyserL, analyserR, limiter, master };
    return graph;
  } catch {
    // No Web Audio (or the element is already routed elsewhere): play untouched.
    graph = null;
    return null;
  }
}

/**
 * Kept for the callers that still announce a track change: with no EQ and no
 * reverb there is nothing to set, only a suspended context to wake up.
 */
export function applyEffects(_effects?: TrackEffects): void {
  if (!graph || bypassed) return;
  void graph.ctx.resume().catch(() => undefined);
}

/**
 * Silence the chain now.
 *
 * There is no reverb tail to cut any more, so this is only the master gain:
 * mute for a frame so a hard pause produces no click, then restore.
 */
export function cutEffects(): void {
  if (!graph) return;
  const now = graph.ctx.currentTime;
  graph.master.gain.cancelScheduledValues(now);
  graph.master.gain.setValueAtTime(0, now);
  window.setTimeout(() => {
    if (!graph) return;
    graph.master.gain.setValueAtTime(1, graph.ctx.currentTime);
  }, 60);
}

/** The analysers the visualiser should read from, if the graph exists. */
export function effectAnalysers(): {
  ctx: AudioContext;
  left: AnalyserNode;
  right: AnalyserNode;
  mono: AnalyserNode;
} | null {
  if (!graph || bypassed) return null;
  return { ctx: graph.ctx, left: graph.analyserL, right: graph.analyserR, mono: graph.analyser };
}

/** The graph's context (the player resumes it on the first user gesture). */
export function effectsContext(): AudioContext | null {
  return graph?.ctx ?? null;
}

export function resumeEffects(): void {
  if (graph && graph.ctx.state === 'suspended') void graph.ctx.resume().catch(() => undefined);
}

/**
 * Resume and *wait* for it.
 *
 * `resume()` is asynchronous: starting `audio.play()` in the same tick means the
 * first fraction of a second — sometimes the whole first play, on a cold
 * context — is routed through a suspended graph and comes out silent. Awaiting
 * it before pressing play is what makes the first press audible.
 */
export async function resumeEffectsAsync(): Promise<void> {
  if (!graph) return;
  if (graph.ctx.state === 'suspended') {
    try {
      await graph.ctx.resume();
    } catch {
      /* autoplay policy — the next gesture will do it */
    }
  }
}

/**
 * Disconnect the graph's processing nodes and connect the source to its
 * destination directly. This changes routing but does not undo
 * `createMediaElementSource` or restore the element's native output path; a
 * CORS-restricted media source may still emit silence. Do not use this as a
 * recovery path for cross-origin media.
 */
export function detachEffects(audio: HTMLAudioElement): void {
  if (!graph) return;
  bypassed = true;
  try {
    graph.source.disconnect();
    graph.source.connect(graph.ctx.destination);
    void graph.ctx.resume().catch(() => undefined);
  } catch {
    /* nothing to bypass — plain playback continues */
  }
  void audio;
}

/** True after `detachEffects` — the analysers no longer receive audio. */
export function effectsBypassed(): boolean {
  return bypassed;
}
