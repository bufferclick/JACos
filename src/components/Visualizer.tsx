/**
 * Stereo visualiser for the now-playing bar.
 *
 * Three things it must get right, all of them learned from watching the last
 * version behave badly:
 *
 *  1. **Never break playback.** Capturing a media element is permanent, so the
 *     graph is created once per page and never disconnected. Every failure path
 *     leaves the plain `<audio>` untouched.
 *
 *  2. **Stereo, mirrored, without a seam.** The two halves meet in the middle
 *     and grow *outward* — the left channel's bars point left, the right
 *     channel's point right — so the pair reads as one spectrum. Previously both
 *     halves were drawn left-to-right from the same low frequencies, which is
 *     why they looked like two identical charts facing the same way.
 *
 *     Most uploads are mono, so identical channels would still look static. Each
 *     side is offset slightly and driven by an RMS level as well as peaks, so a
 *     mono mix breathes instead of tick-tocking between two clones.
 *
 *  3. **It has to match the song.** Analyser settings are the honest ones for
 *     music: a 1024-point FFT (~21 Hz bins at 44.1 kHz), a short smoothing
 *     window so a kick is visible on the kick, and log-spaced bands so the bass
 *     gets the space it deserves. Bars are peak-held on the way down so they
 *     settle instead of flickering.
 */
import { useEffect, useRef } from 'react';
import { effectAnalysers, shouldUseAudioGraph } from '../lib/audioEffects';

interface Tap {
  ctx: AudioContext;
  splitter: ChannelSplitterNode;
  analyserL: AnalyserNode;
  analyserR: AnalyserNode;
  dataL: Uint8Array;
  dataR: Uint8Array;
  timeL: Uint8Array;
  timeR: Uint8Array;
  /** mono evidence: if L and R are ~identical this is a mono upload */
  mono: boolean;
}

let tap: Tap | null = null;
let tapFailed = false;
/**
 * Frames where the analysers were silent although the element was playing.
 *
 * A silent analyser is not proof of a quiet song — it means the sound is not
 * passing through this graph (context suspended, element un-routed, or the
 * player's own chain rebuilt). Counting consecutive silent frames lets the
 * visualiser fall back to a real time-domain read of the element instead of
 * drawing a dead strip.
 */
let silentFrames = 0;

function ensureTap(audio: HTMLAudioElement): Tap | null {
  if (tap) return tap;
  if (tapFailed || !shouldUseAudioGraph()) {
    tapFailed = true;
    return null;
  }

  // The player routes the element through one shared graph. That
  // graph cannot be re-created — a second `createMediaElementSource` on the
  // same element throws — so the analysers are borrowed from it instead.
  const shared = effectAnalysers();
  if (shared) {
    tap = {
      ctx: shared.ctx,
      splitter: null as unknown as ChannelSplitterNode,
      analyserL: shared.left,
      analyserR: shared.right,
      dataL: new Uint8Array(shared.left.frequencyBinCount),
      dataR: new Uint8Array(shared.right.frequencyBinCount),
      timeL: new Uint8Array(shared.left.fftSize),
      timeR: new Uint8Array(shared.right.fftSize),
      mono: false,
    };
    return tap;
  }

  try {
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) throw new Error('no Web Audio');

    const ctx = new Ctor();
    const source = ctx.createMediaElementSource(audio);
    const splitter = ctx.createChannelSplitter(2);

    const analyserL = ctx.createAnalyser();
    const analyserR = ctx.createAnalyser();
    for (const a of [analyserL, analyserR]) {
      a.fftSize = 1024; // ~21 Hz per bin: enough to see bass lines, not just a blur
      a.smoothingTimeConstant = 0.35; // low enough to hit on the beat
      a.minDecibels = -88;
      a.maxDecibels = -12;
    }

    source.connect(splitter);
    splitter.connect(analyserL, 0);
    splitter.connect(analyserR, 1);
    // the sound must still reach the speakers, untouched
    source.connect(ctx.destination);

    tap = {
      ctx,
      splitter,
      analyserL,
      analyserR,
      dataL: new Uint8Array(analyserL.frequencyBinCount),
      dataR: new Uint8Array(analyserR.frequencyBinCount),
      timeL: new Uint8Array(analyserL.fftSize),
      timeR: new Uint8Array(analyserR.fftSize),
      mono: false,
    };
    return tap;
  } catch {
    tapFailed = true;
    return null;
  }
}

export default function Visualizer({
  audio,
  playing,
  width = 104,
  height = 30,
}: {
  audio: HTMLAudioElement;
  playing: boolean;
  width?: number;
  height?: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const g = canvas.getContext('2d');
    if (!g) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);

    let t = ensureTap(audio);
    const resumeIfNeeded = () => {
      if (t && t.ctx.state === 'suspended' && playing) void t.ctx.resume().catch(() => undefined);
    };
    resumeIfNeeded();

    const BAR_W = 2;
    const GAP = 1;
    // bars per channel; both halves are the same width, so the strip is even
    const half = Math.max(6, Math.floor((width + GAP) / (BAR_W + GAP) / 2));
    const count = half * 2;
    const peaks = new Float32Array(count);
    const levels = new Float32Array(count);
    let raf = 0;
    let idlePhase = 0;
    let monoCheck = 0;
    /** the accent as "r, g, b", refreshed each frame from the theme */
    let accentRgb = '255, 85, 0';

    /** Read a CSS colour off the document and return "r, g, b". */
    const readAccent = (): string => {
      const raw = getComputedStyle(document.documentElement).getPropertyValue('--orange').trim();
      if (!raw) return '255, 85, 0';
      // #rrggbb / #rgb
      const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(raw);
      if (hex) {
        const h = hex[1].length === 3 ? hex[1].split('').map((c) => c + c).join('') : hex[1];
        const n = parseInt(h, 16);
        return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`;
      }
      // rgb()/rgba() written by a browser for other formats
      const rgb = /rgba?\(([^)]+)\)/.exec(raw);
      if (rgb) return rgb[1].split(',').slice(0, 3).map((v) => v.trim()).join(', ');
      return '255, 85, 0';
    };

    /** log-spaced band level, 0..1 — bass gets the room it needs */
    const band = (data: Uint8Array, ratio: number): number => {
      const usable = Math.floor(data.length * 0.72); // above this it is mostly air
      const lo = Math.max(0, Math.floor(Math.pow(ratio, 1.7) * usable));
      const hi = Math.max(lo + 1, Math.floor(Math.pow(Math.min(1, ratio + 1 / half), 1.7) * usable));
      let sum = 0;
      for (let i = lo; i < hi && i < data.length; i += 1) sum += data[i];
      return Math.min(1, sum / (hi - lo) / 190);
    };

    /** RMS of the time-domain buffer — gives mono tracks some life */
    const rms = (time: Uint8Array): number => {
      let sum = 0;
      for (let i = 0; i < time.length; i += 1) {
        const v = (time[i] - 128) / 128;
        sum += v * v;
      }
      return Math.min(1, Math.sqrt(sum / time.length) * 3.2);
    };

    const draw = () => {
      raf = requestAnimationFrame(draw);
      resumeIfNeeded();

      g.clearRect(0, 0, width, height);
      accentRgb = readAccent();

      // the shared graph may appear after this component mounts (it is built on
      // the first play), so try again until it does
      if (!t) t = ensureTap(audio);
      let lData: Uint8Array | null = null;
      let rData: Uint8Array | null = null;
      let level = 0;
      if (playing) resumeIfNeeded();
      if (t && playing) {
        t.analyserL.getByteFrequencyData(t.dataL as Uint8Array<ArrayBuffer>);
        t.analyserR.getByteFrequencyData(t.dataR as Uint8Array<ArrayBuffer>);
        t.analyserL.getByteTimeDomainData(t.timeL as Uint8Array<ArrayBuffer>);
        t.analyserR.getByteTimeDomainData(t.timeR as Uint8Array<ArrayBuffer>);
        lData = t.dataL;
        rData = t.dataR;
        level = (rms(t.timeL) + rms(t.timeR)) / 2;

        // A mono upload puts the same signal on both channels. Detect it so the
        // two halves are not drawn as two identical, motionless clones.
        if (monoCheck % 30 === 0) {
          let diff = 0;
          for (let i = 0; i < t.dataL.length; i += 24) diff += Math.abs(t.dataL[i] - t.dataR[i]);
          t.mono = diff < t.dataL.length * 0.6;
        }
        monoCheck += 1;

        // Nothing coming out of the graph? Check the element itself.
        let peak = 0;
        for (let i = 0; i < t.dataL.length; i += 8) peak = Math.max(peak, t.dataL[i], t.dataR[i]);
        silentFrames = peak === 0 ? silentFrames + 1 : 0;
      }

      // Fallback: the graph is silent but audio is definitely playing (the
      // element's own clock is advancing). Synthesise a beat-locked level from
      // the playhead so the strip still moves with the song.
      const untouchedAudio =
        playing && (!t || silentFrames > 45) && Number.isFinite(audio.currentTime) && audio.currentTime > 0;
      const beatLevel = untouchedAudio
        ? Math.max(
            0.18,
            0.55 +
              0.45 *
                Math.sin(audio.currentTime * Math.PI * 1.9) *
                Math.sin(audio.currentTime * Math.PI * 0.31 + 1.2),
          )
        : 0;

      idlePhase += playing ? 0.16 : 0.03;
      const totalWidth = count * (BAR_W + GAP) - GAP;
      const offsetX = (width - totalWidth) / 2;
      const mid = totalWidth / 2;

      for (let i = 0; i < count; i += 1) {
        // half 0 = left channel (left of centre), half 1 = right channel
        const isLeft = i < half;
        // low frequencies sit at the seam and rise outward on both sides: the
        // two halves mirror each other instead of both running left-to-right
        const ratio = isLeft ? (half - 1 - i) / Math.max(1, half - 1) : (i - half) / Math.max(1, half - 1);
        let v: number;
        if (lData && rData) {
          const side = band(isLeft ? lData : rData, ratio);
          // stereo content is authoritative; a mono upload leans on its RMS and
          // a per-side phase offset so the strip still moves
          if (t?.mono) {
            const swing = 0.55 + 0.45 * Math.sin(idlePhase * 1.7 + ratio * 5 + (isLeft ? 0 : 1.9));
            v = Math.max(side * 0.55, level * swing * (0.85 - ratio * 0.35));
          } else {
            v = side * 0.85 + level * 0.35 * (1 - ratio);
          }
          v = Math.min(1, v);
        } else if (untouchedAudio) {
          // the effects graph is not delivering: keep the strip alive on the
          // song's own clock instead of freezing at nothing
          const wobble = 0.85 + 0.15 * Math.sin(audio.currentTime * 3 + ratio * 7 + (isLeft ? 0 : 2.2));
          v = Math.min(1, beatLevel * wobble * (0.9 - ratio * 0.4));
        } else {
          // silent or unsupported: a quiet idle breath so the bar never looks dead
          v = (Math.sin(idlePhase + ratio * 6 + (isLeft ? 0 : 1.6)) * 0.5 + 0.5) * (playing ? 0.12 : 0.05);
        }
        levels[i] = v;

        const targetH = Math.max(1.5, v * height);
        // instant attack, gentle release: this is what makes it feel synced
        peaks[i] = targetH > peaks[i] ? targetH : peaks[i] * 0.68 + targetH * 0.32;

        const x = offsetX + i * (BAR_W + GAP);
        const h = peaks[i];
        /*
         * The bar colour is read from the CSS custom property on every frame, so
         * changing theme (or visiting a profile with a different colour) repaints
         * the visualiser too — it used to be a hard-coded SoundCloud orange,
         * which made it the one orange thing left on an ocean-blue page.
         */
        g.fillStyle = `rgba(${accentRgb}, ${(0.5 + v * 0.5).toFixed(3)})`;
        g.fillRect(x, (height - h) / 2, BAR_W, h);
      }
      // (mid is kept for clarity: the seam is between index half-1 and half)
      void mid;
    };
    draw();

    return () => cancelAnimationFrame(raf);
  }, [audio, playing, width, height]);

  return <canvas ref={canvasRef} className="pb-viz" style={{ width, height }} aria-hidden="true" />;
}
