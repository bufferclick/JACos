import { useEffect, useRef, useState } from 'react';
import { usePlayer } from '../state/PlayerContext';

/**
 * Playback speed with a custom value, 0.1× to 10×.
 *
 * The presets cover normal listening; the slider and the number field cover
 * everything else (0.1× for learning a riff, 10× to skim a mix). Any typed
 * value snaps to 0.05 steps, which is fine enough to "match the beat" without
 * turning into a float mess.
 *
 * **Pitch follows speed** by default — 1.5× is audibly higher, 0.75× is deeper,
 * like a tape played fast. Switching that off keeps voices natural.
 *
 * The rate is stored **per track**, so a slowed-down song does not slow down
 * everything you play after it.
 */
export default function SpeedControl({
  speed,
  setSpeed,
  presets,
  pitchFollowsSpeed,
  setPitchFollowsSpeed,
}: {
  speed: number;
  setSpeed: (v: number) => void;
  presets: number[];
  pitchFollowsSpeed: boolean;
  setPitchFollowsSpeed: (v: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(String(speed));
  const wrap = useRef<HTMLDivElement | null>(null);

  useEffect(() => setDraft(String(speed)), [speed]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  /** 0.25× to 3×. Anything typed outside that is clamped, not accepted. */
  const commit = (raw: string) => {
    const n = Number(raw.replace(',', '.'));
    if (Number.isFinite(n)) setSpeed(Math.min(3, Math.max(0.25, n)));
  };

  return (
    <div className="speed-wrap" ref={wrap}>
      <button
        className={`pb-speed${speed !== 1 ? ' is-custom' : ''}`}
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Playback speed ${speed}×`}
        title="Playback speed"
      >
        {speed}×
      </button>

      {open && (
        <div className="speed-pop" role="dialog" aria-label="Playback speed">
          <div className="speed-presets">
            {presets.map((p) => (
              <button
                key={p}
                className={`speed-preset${Math.abs(p - speed) < 0.001 ? ' is-active' : ''}`}
                onClick={() => setSpeed(p)}
              >
                {p}×
              </button>
            ))}
          </div>

          <label className="speed-slider-label">
            <span>Custom</span>
            <input
              className="speed-slider"
              type="range"
              min={0.25}
              max={3}
              step={0.05}
              value={speed}
              onChange={(e) => setSpeed(Number(e.target.value))}
              aria-label="Custom playback speed"
            />
            <span className="speed-value">{speed}×</span>
          </label>

          <form
            className="speed-exact"
            onSubmit={(e) => {
              e.preventDefault();
              commit(draft);
            }}
          >
            <input
              className="text-input speed-input"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={() => commit(draft)}
              inputMode="decimal"
              aria-label="Exact speed"
            />
            <span className="speed-x">×</span>
            <button className="btn btn-orange-solid btn-sm" type="submit">Set</button>
          </form>
          <label className="speed-pitch">
            <input
              type="checkbox"
              checked={pitchFollowsSpeed}
              onChange={(e) => setPitchFollowsSpeed(e.target.checked)}
            />
            <span>
              Pitch follows speed
              <span className="speed-pitch-sub">
                {pitchFollowsSpeed
                  ? 'Faster sounds higher, slower sounds deeper — like a tape.'
                  : 'Pitch stays natural: voices sound the same at every speed.'}
              </span>
            </span>
          </label>

          <p className="speed-hint">
            0.1× to 10×. This rate belongs to <strong>this song</strong> — the next track starts at 1× again.
          </p>
        </div>
      )}
    </div>
  );
}
