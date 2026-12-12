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
            <EffectKnob
              label="Bass boost"
              max={MAX_BASS}
              value={effects.bass}
              onChange={(bass) => setEffects({ bass })}
            />
            <EffectKnob
              label="Reverb"
              max={MAX_REVERB}
              value={effects.reverb}
              onChange={(reverb) => setEffects({ reverb })}
            />
            <p className="fx-hint">
              0–1000 %. Slide it, or type a number and press Enter. Everything is a percentage — 1000 % bass is
              extreme (and limited so it does not clip into a square wave). Saved for <strong>this song</strong>, and
              “Custom download” bakes it into the file.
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


/**
 * One effect knob: a slider *and* a number box.
 *
 * The slider is fine for nudging; the box is for "I want 437 %" — which is the
 * only way to reach a specific sound when the range runs to 1000. Typing is
 * clamped, never rejected, so a half-typed value can never leave the audio in a
 * state the UI cannot show.
 */
function EffectKnob({
  label,
  max,
  value,
  onChange,
}: {
  label: string;
  max: number;
  value: number;
  onChange: (next: number) => void;
}) {
  const [draft, setDraft] = useState(String(Math.round(value)));
  const [typing, setTyping] = useState(false);

  useEffect(() => {
    if (!typing) setDraft(String(Math.round(value)));
  }, [value, typing]);

  const commit = (raw: string) => {
    const n = Number(raw.replace(',', '.').replace(/[^0-9.]/g, ''));
    setTyping(false);
    if (!Number.isFinite(n)) {
      setDraft(String(Math.round(value)));
      return;
    }
    const clamped = Math.max(0, Math.min(max, Math.round(n)));
    setDraft(String(clamped));
    if (clamped !== value) onChange(clamped);
  };

  return (
    <div className="fx-knob">
      <div className="fx-label">
        <span>
          {label} <strong>{value > 0 ? `${Math.round(value)} %` : 'off'}</strong>
        </span>
        <span className="fx-number">
          <input
            className="text-input fx-input"
            value={draft}
            onChange={(e) => {
              setTyping(true);
              setDraft(e.target.value);
            }}
            onBlur={() => commit(draft)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                commit(draft);
                (e.currentTarget as HTMLInputElement).blur();
              }
            }}
            inputMode="numeric"
            aria-label={`${label} percent`}
            maxLength={5}
          />
          <span aria-hidden="true">%</span>
        </span>
      </div>
      <input
        type="range"
        min={0}
        max={max}
        step={5}
        value={Math.min(max, value)}
        onChange={(e) => onChange(Number(e.target.value))}
        aria-label={label}
      />
      <div className="fx-scale" aria-hidden="true">
        <span>0</span>
        <span>250</span>
        <span>500</span>
        <span>750</span>
        <span>{max}</span>
      </div>
    </div>
  );
}
