/**
 * Stereo visualiser for the now-playing bar.
 *
 * Two design rules, both learned the hard way:
 *
 *  1. **Never break playback.** Capturing a media element with Web Audio is
 *     permanent for that element's lifetime: once `createMediaElementSource`
 *     succeeds, all of its sound flows through the graph, and if the graph is
 *     ever torn down (the canvas unmounting, a re-render replacing the effect)
 *     the sound stops. That is why an earlier version could leave the app in a
 *     dead state after a refresh. So the graph is created exactly once, cached
 *     for the life of the page, never disconnected, and every failure path
 *     leaves the plain `<audio>` untouched.
 *
 *  2. **Stereo means stereo.** The analyser is fed through a ChannelSplitter,
 *     so the left half of the bars responds to the left channel and the right
 *     half to the right. A mono upload shows both halves moving together,
 *     which is the honest result.
 *
 * Smoothing is deliberately *low* (0.55): high smoothing looks nice but lags
 * behind the beat, and the visualiser should hit on the kick.
 */
import { useEffect, useRef } from 'react';

interface Tap {
  ctx: AudioContext;
  analyserL: AnalyserNode;
  analyserR: AnalyserNode;
  dataL: Uint8Array;
  dataR: Uint8Array;
}

let tap: Tap | null = null;
let tapFailed = false;

function ensureTap(audio: HTMLAudioElement): Tap | null {
  if (tap) return tap;
  if (tapFailed) return null;
  try {
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) throw new Error('no Web Audio');

    const ctx = new Ctor();
    const source = ctx.createMediaElementSource(audio);

    // split L/R so the two halves of the visualiser are honest
    const splitter = ctx.createChannelSplitter(2);
    const analyserL = ctx.createAnalyser();
    const analyserR = ctx.createAnalyser();
    analyserL.fftSize = 512;
    analyserR.fftSize = 512;
    analyserL.smoothingTimeConstant = 0.55;
    analyserR.smoothingTimeConstant = 0.55;

    source.connect(splitter);
    splitter.connect(analyserL, 0);
    splitter.connect(analyserR, 1);

    // …and the audio still has to reach the speakers. The analysers are taps,
    // not filters: source → destination is the untouched signal.
    source.connect(ctx.destination);

    tap = {
      ctx,
      analyserL,
      analyserR,
      dataL: new Uint8Array(analyserL.frequencyBinCount),
      dataR: new Uint8Array(analyserR.frequencyBinCount),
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
  width = 96,
  height = 26,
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
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    g.scale(dpr, dpr);

    const t = ensureTap(audio);
    if (t && t.ctx.state === 'suspended' && playing) void t.ctx.resume().catch(() => undefined);

    const barsPerSide = Math.max(6, Math.floor(width / 6));
    const barW = 2.2;
    const gapPx = 1.6;
    let raf = 0;
    let fallbackPhase = 0;
    /** peak-hold, so the bars kick on the beat and settle smoothly after */
    const peaks = new Float32Array(barsPerSide * 2);

    const levelAt = (data: Uint8Array, ratio: number): number => {
      // Log-ish spacing: the low end carries the beat, so give it more bins.
      const maxBin = Math.floor(data.length * 0.62);
      const lo = Math.floor(Math.pow(ratio, 1.6) * maxBin);
      const hi = Math.max(lo + 1, Math.floor(Math.pow(ratio + 1 / barsPerSide, 1.6) * maxBin));
      let sum = 0;
      for (let i = lo; i < hi && i < data.length; i += 1) sum += data[i];
      return sum / (hi - lo) / 255;
    };

    const draw = () => {
      raf = requestAnimationFrame(draw);
      if (t && t.ctx.state === 'suspended' && playing) void t.ctx.resume().catch(() => undefined);

      g.clearRect(0, 0, width, height);
      const totalBars = barsPerSide * 2;
      const sideWidth = barsPerSide * (barW + gapPx);

      for (let i = 0; i < totalBars; i += 1) {
        const leftSide = i < barsPerSide;
        const idx = leftSide ? i : totalBars - 1 - i; // mirror outward from the centre
        const ratio = (idx % barsPerSide) / barsPerSide;
        let v: number;
        if (t) {
          if (playing) {
            t.analyserL.getByteFrequencyData(t.dataL as Uint8Array<ArrayBuffer>);
            t.analyserR.getByteFrequencyData(t.dataR as Uint8Array<ArrayBuffer>);
            v = levelAt(leftSide ? t.dataL : t.dataR, ratio) * 1.45;
          } else {
            v = 0;
          }
        } else {
          fallbackPhase += playing ? 0.14 : 0.03;
          v = playing ? 0.25 + (Math.sin(fallbackPhase + i * 0.7) * 0.5 + 0.5) * 0.65 : 0.08;
        }
        v = Math.min(1, Math.max(0, v));

        // fast attack (hits on the beat), slower release (looks smooth)
        const target = v * height;
        peaks[i] = target > peaks[i] ? target : peaks[i] * 0.82 + target * 0.18;
        const h = Math.max(1.5, peaks[i]);

        const x = leftSide
          ? barsPerSide * (barW + gapPx) - (idx % barsPerSide + 1) * (barW + gapPx)
          : sideWidth + 3 + (idx % barsPerSide) * (barW + gapPx);
        const alpha = 0.42 + v * 0.58;
        g.fillStyle = `rgba(255, 85, 0, ${alpha.toFixed(3)})`;
        g.fillRect(x, (height - h) / 2, barW, h);
      }
    };
    draw();

    return () => cancelAnimationFrame(raf);
  }, [audio, playing, width, height]);

  return <canvas ref={canvasRef} className="pb-viz" style={{ width, height }} aria-hidden="true" />;
}
