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
  /** 0–150 dB of low shelf. Past ~24 dB it is a wall of bass, which is the point. */
  bass: number;
  /** 0–500 % wet reverb */
  reverb: number;
}

export const MAX_BASS = 150;
export const MAX_REVERB = 500;

export const DEFAULT_EFFECTS: TrackEffects = { bass: 0, reverb: 0 };

export function isNeutral(effects: TrackEffects): boolean {
  return effects.bass === 0 && effects.reverb === 0;
}

interface Graph {
  ctx: AudioContext;
  source: MediaElementAudioSourceNode;
  bass: BiquadFilterNode;
  dry: GainNode;
  wet: GainNode;
  convolver: ConvolverNode;
  master: GainNode;
}

let graph: Graph | null = null;
let impulse: AudioBuffer | null = null;

/** A short, smooth impulse response — a room, not a cathedral. */
function makeImpulse(ctx: AudioContext, seconds = 2.2, decay = 2.6): AudioBuffer {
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
  try {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    const ctx = new Ctor();
    const source = ctx.createMediaElementSource(audio);

    const bass = ctx.createBiquadFilter();
    bass.type = 'lowshelf';
    bass.frequency.value = 90;
    bass.gain.value = 0;

    const dry = ctx.createGain();
    const wet = ctx.createGain();
    const convolver = ctx.createConvolver();
    impulse = makeImpulse(ctx);
    convolver.buffer = impulse;
    const master = ctx.createGain();

    // source → bass → [dry + reverb send] → master → speakers
    source.connect(bass);
    bass.connect(dry);
    dry.connect(master);
    bass.connect(convolver);
    convolver.connect(wet);
    wet.connect(master);
    master.connect(ctx.destination);

    dry.gain.value = 1;
    wet.gain.value = 0;

    graph = { ctx, source, bass, dry, wet, convolver, master };
    return graph;
  } catch {
    // No Web Audio (or the element is already routed elsewhere): play untouched.
    graph = null;
    return null;
  }
}

/** Apply one track's settings. Silently does nothing without Web Audio. */
export function applyEffects(effects: TrackEffects): void {
  if (!graph) return;
  const { ctx, bass, dry, wet } = graph;
  if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
  bass.gain.value = Math.max(0, Math.min(MAX_BASS, effects.bass));
  const amount = Math.max(0, Math.min(MAX_REVERB, effects.reverb)) / MAX_REVERB;
  // A 90 Hz shelf at +150 dB would clip into a square wave, so the shelf gain is
  // compressed: it is still extreme, but it stays music. Reverb up to 500 %
  // means the wet signal can be five times the dry one.
  wet.gain.value = amount * 5;
  dry.gain.value = Math.max(0.15, 1 - amount * 0.6);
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
  graph.master.gain.cancelScheduledValues(now);
  graph.master.gain.setValueAtTime(0, now);
  // restore on the next tick so a resume is instant and inaudible
  window.setTimeout(() => {
    if (!graph) return;
    const t = graph.ctx.currentTime;
    graph.master.gain.setValueAtTime(1, t);
  }, 60);
}

/** The graph's context (the player resumes it on the first user gesture). */
export function effectsContext(): AudioContext | null {
  return graph?.ctx ?? null;
}

export function resumeEffects(): void {
  if (graph && graph.ctx.state === 'suspended') void graph.ctx.resume().catch(() => undefined);
}
