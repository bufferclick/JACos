import { useEffect, useRef } from 'react';

/**
 * Live audio visualiser for the now-playing bar.
 *
 * Taps the player's audio element through a Web Audio `MediaElementSource`.
 * Two caveats worth knowing:
 *  - a media element can only be captured once, and the graph must stay alive
 *    for playback to keep working, so the source/analyser pair is cached per
 *    element in a module-level map;
 *  - a cross-origin stream would taint a *drawing* canvas, but `AnalyserNode`
 *    never reads pixels, so CORS does not matter here (SoundCloud's CDN does
 *    allow it anyway).
 *
 * If the browser refuses Web Audio (or the element is already connected by
 * something else), it falls back to a gently breathing pseudo-visualiser so
 * the bar still feels alive rather than dead space.
 */
interface Tap {
  ctx: AudioContext;
  analyser: AnalyserNode;
  data: Uint8Array;
}

const taps = new WeakMap<HTMLAudioElement, Tap | 'failed'>();

function tapFor(audio: HTMLAudioElement): Tap | null {
  const existing = taps.get(audio);
  if (existing === 'failed') return null;
  if (existing) return existing;

  try {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) throw new Error('no Web Audio');
    const ctx = new Ctor();
    const source = ctx.createMediaElementSource(audio);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 128;
    analyser.smoothingTimeConstant = 0.75;
    source.connect(analyser);
    // Must still reach the speakers — the graph replaces the default output.
    analyser.connect(ctx.destination);
    const tap: Tap = { ctx, analyser, data: new Uint8Array(analyser.frequencyBinCount) };
    taps.set(audio, tap);
    return tap;
  } catch {
    taps.set(audio, 'failed');
    return null;
  }
}

export default function Visualizer({
  audio,
  playing,
  bars = 18,
  height = 22,
}: {
  audio: HTMLAudioElement;
  playing: boolean;
  bars?: number;
  height?: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx2d = canvas.getContext('2d');
    if (!ctx2d) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cssWidth = bars * 5;
    canvas.width = cssWidth * dpr;
    canvas.height = height * dpr;
    ctx2d.scale(dpr, dpr);

    let raf = 0;
    let phase = 0;
    const tap = tapFor(audio);
    if (tap && tap.ctx.state === 'suspended' && playing) void tap.ctx.resume().catch(() => undefined);

    const draw = () => {
      raf = requestAnimationFrame(draw);
      ctx2d.clearRect(0, 0, cssWidth, height);
      const barW = 2.4;
      const gap = (cssWidth - bars * barW) / Math.max(1, bars - 1);

      if (tap) {
        if (tap.ctx.state === 'suspended' && playing) void tap.ctx.resume().catch(() => undefined);
        tap.analyser.getByteFrequencyData(tap.data as Uint8Array<ArrayBuffer>);
        for (let i = 0; i < bars; i += 1) {
          // Lower frequencies carry the music; sample the useful half of the FFT.
          const idx = Math.floor((i / bars) * (tap.data.length * 0.72));
          const v = playing ? tap.data[idx] / 255 : 0;
          const h = Math.max(1.5, v * height);
          ctx2d.fillStyle = `rgba(255, 85, 0, ${0.45 + v * 0.55})`;
          ctx2d.fillRect(i * (barW + gap), (height - h) / 2, barW, h);
        }
      } else {
        phase += playing ? 0.09 : 0.02;
        for (let i = 0; i < bars; i += 1) {
          const wave = Math.sin(phase + i * 0.55) * 0.5 + 0.5;
          const h = Math.max(1.5, (playing ? 0.25 + wave * 0.75 : 0.12) * height);
          ctx2d.fillStyle = `rgba(255, 85, 0, ${playing ? 0.35 + wave * 0.4 : 0.22})`;
          ctx2d.fillRect(i * (barW + gap), (height - h) / 2, barW, h);
        }
      }
    };
    draw();

    return () => cancelAnimationFrame(raf);
  }, [audio, playing, bars, height]);

  return (
    <canvas
      ref={canvasRef}
      className="pb-viz"
      style={{ width: bars * 5, height }}
      aria-hidden="true"
    />
  );
}
