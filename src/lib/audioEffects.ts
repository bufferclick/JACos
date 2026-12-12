/**
 * Bass boost and reverb, per song.
 *
 * One Web Audio graph for the whole app: the `<audio>` element is routed
 * through a bass shelf and a reverb send, and out. Each track carries its own
 * settings (`track_effects` in storage), so a bass-boosted song stays
 * bass-boosted and the next one starts clean — same rule as speed.
 *
 * Kept deliberately small: two knobs the listener can actually hear, not a
 * rack of plugins.
 */

export interface TrackEffects {
  /** 0–1000 % bass boost (0 % off, 100 % strong, 1000 % absurd — on purpose) */
  bass: number;
  /** 0–1000 % reverb */
  reverb: number;
}

/** The ceiling for both knobs. Percent, not dB — but it goes to 1000 %. */
export const MAX_BASS = 1000;
export const MAX_REVERB = 1000;

/**
 * Bass mapping, in dB, on a curve rather than a straight line.
 *
 * The ceiling had to move: at 100 % a +24 dB shelf was still "I can't hear a
 * difference" on a phone. 1000 % now means **+50 dB** of low shelf plus a
 * resonant +22 dB kick at 65 Hz, which is genuinely extreme, while 100 % stays
 * exactly where it was (about +18 dB) so a setting that sounded right before
 * still sounds the same.
 *
 * `log1p` gives that spread: small values stay gentle, the top of the range
 * climbs steeply, and there is no cliff between 100 % and 101 %.
 */
const BASS_DB_AT_MAX = 50;
const BASS_KICK_AT_MAX = 22;
const BASS_S = 50; // curvature: dB(100) ≈ 18, dB(1000) = 50

function bassCurve(pct: number, atMax: number): number {
  const p = clampPct(pct, MAX_BASS);
  if (p <= 0) return 0;
  return (atMax * Math.log1p(p / BASS_S)) / Math.log1p(MAX_BASS / BASS_S);
}

/** Bass shelf gain for a percentage — shared with the offline re-render. */
export function bassShelfDb(pct: number): number {
  return bassCurve(pct, BASS_DB_AT_MAX);
}

/** Sub/kick peaking gain for a percentage — shared with the offline re-render. */
export function bassKickDb(pct: number): number {
  return bassCurve(pct, BASS_KICK_AT_MAX);
}

/**
 * Reverb, as a wet gain. Above 100 % the wet signal is louder than the dry one,
 * which is what "too much reverb" actually sounds like; the dry signal ducks
 * out of its way so the tail is audible instead of buried.
 */
export function reverbWet(pct: number): number {
  const ratio = clampPct(pct, MAX_REVERB) / MAX_REVERB;
  return 1.8 * Math.pow(ratio, 0.6);
}

/** Reverb dry level for a percentage — shared with the offline re-render. */
export function reverbDry(pct: number): number {
  const ratio = clampPct(pct, MAX_REVERB) / MAX_REVERB;
  return Math.max(0.15, 1 - 0.85 * Math.pow(ratio, 0.6));
}

function clampPct(value: number, max: number): number {
  return Math.max(0, Math.min(max, Number.isFinite(value) ? value : 0));
}

export const DEFAULT_EFFECTS: TrackEffects = { bass: 0, reverb: 0 };

export function isNeutral(effects: TrackEffects): boolean {
  return effects.bass === 0 && effects.reverb === 0;
}

interface Graph {
  ctx: AudioContext;
  source: MediaElementAudioSourceNode;
  /** feeding the visualiser: post-effects, pre-speakers */
  analyser: AnalyserNode;
  splitter: ChannelSplitterNode;
  analyserL: AnalyserNode;
  analyserR: AnalyserNode;
  bass: BiquadFilterNode;
  kick: BiquadFilterNode;
  limiter: DynamicsCompressorNode;
  dry: GainNode;
  wet: GainNode;
  convolver: ConvolverNode;
  master: GainNode;
}

let graph: Graph | null = null;
let impulse: AudioBuffer | null = null;
/** set when the element had to be taken back out of the graph (see below) */
let bypassed = false;
/** last settings applied, so resuming restores exactly them */
let currentEffects: TrackEffects = { ...DEFAULT_EFFECTS };

/** A smooth impulse response — a big room, short enough to stay musical. */
function makeImpulse(ctx: AudioContext, seconds = 3.1, decay = 2.1): AudioBuffer {
  const rate = ctx.sampleRate;
  const length = Math.floor(rate * seconds);
  const buffer = ctx.createBuffer(2, length, rate);
  for (let channel = 0; channel < 2; channel += 1) {
    const data = buffer.getChannelData(channel);
    for (let i = 0; i < length; i += 1) {
      // exponentially decaying noise = a plausible room
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, decay);
    }
  }
  return buffer;
}

/**
 * Route an audio element through the effect graph. Safe to call repeatedly; the
 * graph is built once (a MediaElementSource can only be created once per
 * element, and creating a second one throws).
 */
export function attachEffects(audio: HTMLAudioElement): Graph | null {
  if (graph) return graph;
  if (bypassed) return null;
  try {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    const ctx = new Ctor();
    const source = ctx.createMediaElementSource(audio);

    const bass = ctx.createBiquadFilter();
    bass.type = 'lowshelf';
    bass.frequency.value = 110;
    bass.gain.value = 0;

    // A resonant nudge around 65 Hz gives the boost a physical thump instead of
    // just a warmer low end — this is the part you hear on small speakers.
    const kick = ctx.createBiquadFilter();
    kick.type = 'peaking';
    kick.frequency.value = 65;
    kick.Q.value = 0.9;
    kick.gain.value = 0;

    // Insurance: a boosted mix peaks far past 0 dBFS, and clipping is exactly
    // what made the old version unlistenable. The limiter only bites when the
    // bass is really pushed.
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -2;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.16;

    const dry = ctx.createGain();
    const wet = ctx.createGain();
    const convolver = ctx.createConvolver();
    impulse = makeImpulse(ctx);
    convolver.buffer = impulse;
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

    // source → bass → kick → [dry + reverb send] → master → limiter → speakers
    //                                                        └→ analyser (plus a
    //                                                           stereo split for
    //                                                           the two-sided view)
    source.connect(bass);
    bass.connect(kick);
    kick.connect(dry);
    dry.connect(master);
    kick.connect(convolver);
    convolver.connect(wet);
    wet.connect(master);
    master.connect(limiter);
    limiter.connect(ctx.destination);
    limiter.connect(analyser);
    limiter.connect(splitter);
    splitter.connect(analyserL, 0);
    splitter.connect(analyserR, 1);

    dry.gain.value = 1;
    wet.gain.value = 0;

    graph = { ctx, source, analyser, splitter, analyserL, analyserR, bass, kick, limiter, dry, wet, convolver, master };
    return graph;
  } catch {
    // No Web Audio (or the element is already routed elsewhere): play untouched.
    graph = null;
    return null;
  }
}

/** Apply one track's settings. Silently does nothing without Web Audio. */
export function applyEffects(effects: TrackEffects): void {
  currentEffects = { ...effects };
  if (!graph || bypassed) return;
  // An AudioContext created before the first gesture starts *suspended*, and a
  // suspended context silences everything routed through it — including a song
  // that is otherwise playing. Resuming here (from play/pause/seek handlers,
  // which are gestures) is what stops "the first press has no sound".
  void graph.ctx.resume().catch(() => undefined);
  const { ctx, bass, kick, dry, wet } = graph;
  if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
  bass.gain.value = bassShelfDb(effects.bass);
  kick.gain.value = bassKickDb(effects.bass);
  // 100 % reverb is a clearly wet room (the dry signal ducked almost in half),
  // not a cathedral of feedback: the tail is still short and the limiter holds
  // the peaks.
  wet.gain.value = reverbWet(effects.reverb);
  dry.gain.value = reverbDry(effects.reverb);
}

/**
 * Silence the effect chain now.
 *
 * Reverb is a 2.2-second convolution tail: pausing the element leaves the tail
 * ringing, which sounds like the song is still fading out somewhere. Pulling the
 * master to zero stops it in the same frame, and the next `applyEffects` brings
 * it back.
 */
export function cutEffects(): void {
  if (!graph) return;
  const now = graph.ctx.currentTime;
  const { master, wet, convolver } = graph;
  // The reverb tail lives inside the convolver; muting the output alone leaves
  // it *running* for another couple of seconds, which is audible the moment
  // anything else starts. Killing the wet send and restarting the convolver
  // drops the tail for real.
  wet.gain.cancelScheduledValues(now);
  wet.gain.setValueAtTime(0, now);
  try {
    convolver.buffer = null;
    convolver.buffer = impulse;
  } catch {
    /* older engines — the mute below still silences it */
  }
  master.gain.cancelScheduledValues(now);
  master.gain.setValueAtTime(0, now);
  // restore on the next tick so a resume is instant and inaudible
  window.setTimeout(() => {
    if (!graph) return;
    graph.master.gain.setValueAtTime(1, graph.ctx.currentTime);
    applyEffects(currentEffects);
  }, 70);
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
 * Take the audio element back out of the effects graph.
 *
 * `createMediaElementSource` cannot be undone, but it can be **bypassed**: the
 * element is re-attached to the destination directly, so sound comes out
 * untouched. That is the last resort when the graph is producing silence for
 * something that is definitely playing (media fetched without CORS is the usual
 * cause) — plain sound beats a silent "enhanced" one.
 *
 * The graph itself is kept alive so a later track can still use it.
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
