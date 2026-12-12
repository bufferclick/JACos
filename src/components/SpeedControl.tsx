import { useEffect, useRef, useState } from 'react';
import { usePlayer } from '../state/PlayerContext';
import { DEFAULT_EFFECTS, MAX_BASS, MAX_REVERB, isNeutral } from '../lib/audioEffects';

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
  const { effects, setEffects } = usePlayer();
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

  const commit = (raw: string) => {
    const n = Number(raw.replace(',', '.'));
    if (Number.isFinite(n)) setSpeed(n);
  };

  return (
    <div className="speed-wrap" ref={wrap}>
      <button
        className={`pb-speed${speed !== 1 || !isNeutral(effects) ? ' is-custom' : ''}`}
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Playback speed ${speed}×`}
        title="Playback speed"
      >
        {speed}×
        {!isNeutral(effects) && <span className="pb-speed-fx" aria-hidden="true">fx</span>}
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
              min={0.1}
              max={10}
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

          {/* ---- bass boost / reverb: also saved per song ---- */}
          <div className="fx-block">
            <div className="fx-title">
              <span>Sound</span>
              {!isNeutral(effects) && (
                <button className="linkish fx-reset" onClick={() => setEffects(DEFAULT_EFFECTS)}>
                  Reset
                </button>
              )}
            </div>
            <label className="fx-knob">
              <span className="fx-label">
                Bass boost <strong>{effects.bass > 0 ? `+${effects.bass.toFixed(0)} dB` : 'off'}</strong>
              </span>
              <input
                type="range"
                min={0}
                max={MAX_BASS}
                step={1}
                value={effects.bass}
                onChange={(e) => setEffects({ bass: Number(e.target.value) })}
                aria-label="Bass boost"
                list="bass-marks"
              />
              <datalist id="bass-marks">
                <option value="0" /><option value="24" /><option value="60" /><option value="150" />
              </datalist>
            </label>
            <label className="fx-knob">
              <span className="fx-label">
                Reverb <strong>{effects.reverb > 0 ? `${effects.reverb.toFixed(0)}%` : 'off'}</strong>
              </span>
              <input
                type="range"
                min={0}
                max={MAX_REVERB}
                step={5}
                value={effects.reverb}
                onChange={(e) => setEffects({ reverb: Number(e.target.value) })}
                aria-label="Reverb"
              />
            </label>
            <p className="fx-hint">
              Bass up to <strong>+150 dB</strong>, reverb up to <strong>500 %</strong>. Saved for{' '}
              <strong>this song</strong>, like the speed — and “Custom download” bakes it into the file.
            </p>
          </div>

          <p className="speed-hint">
            0.1× to 10×. This rate belongs to <strong>this song</strong> — the next track starts at 1× again.
          </p>
        </div>
      )}
    </div>
  );
}
