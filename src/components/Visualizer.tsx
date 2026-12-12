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
 *  2. **Stereo, without a seam.** Left channel drives the left half, right
 *     channel the right half, and the bars run as one continuous strip with no
 *     gap or size difference in the middle — the earlier version mirrored
 *     outward from the centre and looked like two charts stapled together.
 *
 *  3. **It has to match the song.** Analyser settings are the honest ones for
 *     music: a 1024-point FFT (~21 Hz bins at 44.1 kHz), a short smoothing
 *     window so a kick is visible on the kick, and log-spaced bands so the bass
 *     gets the space it deserves. Bars are peak-held on the way down so they
 *     settle instead of flickering.
 */
import { useEffect, useRef } from 'react';

interface Tap {
  ctx: AudioContext;
  splitter: ChannelSplitterNode;
  analyserL: AnalyserNode;
  analyserR: AnalyserNode;
  dataL: Uint8Array;
  dataR: Uint8Array;
  timeL: Uint8Array;
  timeR: Uint8Array;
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

    const t = ensureTap(audio);
    const resumeIfNeeded = () => {
      if (t && t.ctx.state === 'suspended' && playing) void t.ctx.resume().catch(() => undefined);
    };
    resumeIfNeeded();

    const BAR_W = 2;
    const GAP = 1;
    const count = Math.max(8, Math.floor(width / (BAR_W + GAP)));
    const half = Math.floor(count / 2);
    const peaks = new Float32Array(count);
    let raf = 0;
    let idlePhase = 0;

    /** log-spaced band level, 0..1 */
    const band = (data: Uint8Array, ratio: number): number => {
      const usable = Math.floor(data.length * 0.72); // above this it is mostly air
      const lo = Math.max(0, Math.floor(Math.pow(ratio, 1.7) * usable));
      const hi = Math.max(lo + 1, Math.floor(Math.pow(ratio + 1 / half, 1.7) * usable));
      let sum = 0;
      for (let i = lo; i < hi && i < data.length; i += 1) sum += data[i];
      return Math.min(1, sum / (hi - lo) / 190);
    };

    const draw = () => {
      raf = requestAnimationFrame(draw);
      resumeIfNeeded();

      g.clearRect(0, 0, width, height);

      let lData: Uint8Array | null = null;
      let rData: Uint8Array | null = null;
      if (t && playing) {
        t.analyserL.getByteFrequencyData(t.dataL as Uint8Array<ArrayBuffer>);
        t.analyserR.getByteFrequencyData(t.dataR as Uint8Array<ArrayBuffer>);
        lData = t.dataL;
        rData = t.dataR;
      }

      idlePhase += playing ? 0.16 : 0.03;
      const totalWidth = count * (BAR_W + GAP) - GAP;
      const offsetX = (width - totalWidth) / 2;

      for (let i = 0; i < count; i += 1) {
        // one continuous strip: left channel on the left half, right on the right
        const isLeft = i < half;
        const index = isLeft ? i : i - half;
        const ratio = index / Math.max(1, half - 1);
        let v: number;
        if (lData && rData) {
          v = band(isLeft ? lData : rData, ratio);
        } else {
          // silent or unsupported: a quiet idle breath so the bar never looks dead
          v = (Math.sin(idlePhase + i * 0.5) * 0.5 + 0.5) * (playing ? 0.12 : 0.05);
        }

        const targetH = Math.max(1.5, v * height);
        // instant attack, gentle release: this is what makes it feel synced
        peaks[i] = targetH > peaks[i] ? targetH : peaks[i] * 0.68 + targetH * 0.32;

        const x = offsetX + i * (BAR_W + GAP);
        const h = peaks[i];
        g.fillStyle = `rgba(255, 85, 0, ${(0.5 + v * 0.5).toFixed(3)})`;
        g.fillRect(x, (height - h) / 2, BAR_W, h);
      }
    };
    draw();

    return () => cancelAnimationFrame(raf);
  }, [audio, playing, width, height]);

  return <canvas ref={canvasRef} className="pb-viz" style={{ width, height }} aria-hidden="true" />;
}
