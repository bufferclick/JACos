import { useCallback, useEffect, useRef, useState } from 'react';
import { usePlayer } from '../state/PlayerContext';
import { artwork, type SCTrack } from '../lib/soundcloud';
import { navigate, soundcloudArtistPath, soundcloudTrackPath } from '../lib/router';
import { TrackArtwork } from './TrackRow';
import AddToPlaylistButton from './AddToPlaylistButton';
import QueuePanel from './QueuePanel';
import TrackMenu from './TrackMenu';
import Visualizer from './Visualizer';
import SpeedControl from './SpeedControl';

/** seconds -> "m:ss" */
function fmtClock(total: number): string {
  if (!Number.isFinite(total) || total < 0) return '0:00';
  const m = Math.floor(total / 60);
  const s = Math.floor(total % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

/**
 * SoundCloud-style bottom player bar.
 *
 * Layout, left to right — this is the part that used to feel cluttered:
 *   transport (shuffle, prev, play, next, repeat)   ← what you press constantly
 *   artwork + title/artist + the seek bar with elapsed / remaining time
 *   like, up-next, speed, add, … , volume            ← everything else
 *
 * The seek bar is the *only* timeline (the old thin line on top of the bar is
 * gone). It is a real range input underneath a styled track, which gives
 * keyboard support, precise clicking and drag for free on every browser and
 * every touch target — clicking it now lands where you clicked.
 */
export default function PlayerBar() {
  const {
    current,
    status,
    errorMessage,
    duration,
    volume,
    muted,
    shuffle,
    repeat,
    liked,
    audio,
    speed,
    pitchFollowsSpeed,
    setPitchFollowsSpeed,
    setSpeed,
    upNext,
    resumedFrom,
    dismissResume,
    toggle,
    next,
    prev,
    seekTo,
    setVolume,
    toggleMute,
    toggleShuffle,
    cycleRepeat,
    toggleLike,
    pendingStart,
  } = usePlayer();

  const [queueOpen, setQueueOpen] = useState(false);
  /**
   * The bar gets out of the way on a phone.
   *
   * It is fixed to the bottom, so anything it covers is unreachable — a menu
   * opened near the bottom had its last rows under the player. Scrolling or
   * tapping the page now collapses it to one thin row (cover, title, play) and
   * it comes back when you touch it. Tapping the title still opens the track,
   * so nothing in it is a trap.
   */
  const [minimised, setMinimised] = useState(false);
  const barRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 640px)');
    const collapse = (e: Event) => {
      if (!mq.matches) return;
      const target = e.target as HTMLElement | null;
      // touching the bar itself must not hide it
      if (target && barRef.current?.contains(target)) return;
      setMinimised(true);
    };
    const onScroll = () => collapse({ target: null } as unknown as Event);
    window.addEventListener('pointerdown', collapse, { passive: true });
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', collapse);
      window.removeEventListener('scroll', onScroll);
    };
  }, []);
  /** the phone "⋯" sheet: everything that does not fit in a phone bar */
  const [moreOpen, setMoreOpen] = useState(false);
  const [clock, setClock] = useState({ at: 0, total: 0 });
  /** null = not scrubbing; otherwise the second under the finger */
  const [scrub, setScrub] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  // 3× is the ceiling: beyond that the audio is artefact soup, and the play
  // counter cannot tell whether you listened to the song at all.
  const SPEED_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3];
  const hasCurrent = !!current;

  // body class accounts for the fixed bar when laying out page + footer
  useEffect(() => {
    document.body.classList.toggle('has-player', hasCurrent);
    return () => document.body.classList.remove('has-player');
  }, [hasCurrent]);

  /**
   * Progress used to be driven by a requestAnimationFrame loop defined *after*
   * the `if (!current) return null` guard, so on the very first mount the effect
   * never ran and the timeline sat still until something else re-rendered the
   * bar. It now always runs, reads the element directly, and also listens to
   * `timeupdate`/`durationchange` as a safety net (background tabs throttle rAF).
   */
  useEffect(() => {
    let raf = 0;
    const read = () => {
      const total = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : duration;
      const at = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
      setClock((prev) => (Math.abs(prev.at - at) < 0.05 && prev.total === total ? prev : { at, total }));
    };
    const tick = () => {
      read();
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    audio.addEventListener('timeupdate', read);
    audio.addEventListener('durationchange', read);
    audio.addEventListener('seeked', read);
    return () => {
      cancelAnimationFrame(raf);
      audio.removeEventListener('timeupdate', read);
      audio.removeEventListener('durationchange', read);
      audio.removeEventListener('seeked', read);
    };
  }, [audio, duration]);

  const seekToFraction = useCallback(
    (fraction: number) => {
      const total = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : duration;
      if (!(total > 0)) return;
      const target = Math.min(total, Math.max(0, fraction * total));
      seekTo(target);
      setClock((prev) => ({ ...prev, at: target }));
    },
    [audio, duration, seekTo],
  );

  if (!current) return null;

  const playing = status === 'playing';
  const loading = status === 'loading';
  const isLiked = liked.has(current.id);
  const artistName = current.user?.username;
  // A JACo's upload lives on JACo's (`/<user>/<song>`), not on SoundCloud
  // (`/soundcloud/<user>/<song>`). The bar used to send every song to the
  // SoundCloud route, so pressing your own upload's title landed on
  // "Couldn't load this track".
  const isJacos = !!(current as SCTrack & { jacos?: boolean }).jacos;
  const jacosUser = (current as SCTrack & { jacos_username?: string }).jacos_username || current.user?.permalink;
  const jacosSlug = (current as SCTrack & { jacos_slug?: string }).jacos_slug || current.permalink;
  const artistHref = isJacos && jacosUser
    ? `/${encodeURIComponent(jacosUser)}`
    : current.user
      ? soundcloudArtistPath(current.user.permalink)
      : undefined;
  const trackHref = isJacos && jacosUser && jacosSlug
    ? `/${encodeURIComponent(jacosUser)}/${encodeURIComponent(jacosSlug)}`
    : current.permalink && current.user
      ? soundcloudTrackPath(current.user.permalink, current.permalink)
      : current.permalink
        ? soundcloudTrackPath(undefined, current.permalink)
        : undefined;
  const artSrc = artwork(current.artwork_url, 't200x200');
  const total = clock.total;
  // A restored session has no audio element attached yet, so `clock.at` is 0
  // until something plays. Showing `pendingStart` means a refresh lands with
  // the slider and the clock already at 0:43 instead of at zero.
  const restoredAt = pendingStart !== null && clock.at < 0.5 ? pendingStart : null;
  const shown = scrub ?? restoredAt ?? clock.at;
  const fraction = total > 0 ? shown / total : 0;

  const secondsFromEvent = (clientX: number, el: HTMLElement): number => {
    const rect = el.getBoundingClientRect();
    const f = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    return f * (total > 0 ? total : 0);
  };

  const openSource = () => {
    if (trackHref) navigate(trackHref);
    else if (current.user) navigate(soundcloudArtistPath(current.user.permalink));
  };

  return (
    <div
      ref={barRef}
      className={`playerbar${minimised ? ' is-mini' : ''}`}
      role="region"
      aria-label="Now playing"
      onPointerDown={() => setMinimised(false)}
    >
      <div className="pb-inner">
        {/* ---- transport ---- */}
        <div className="pb-controls">
          <button className={`pb-icon pb-shuffle${shuffle ? ' is-on' : ''}`} onClick={toggleShuffle} aria-label="Shuffle" aria-pressed={shuffle} title="Shuffle">
            <svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2 5.5h3l7 9h6M2 14.5h3l2.2-2.8M18 5.5h-6l-2.4 3M15 3l3 2.5L15 8M15 12l3 2.5-3 2.5" /></svg>
          </button>
          <button className="pb-icon" onClick={prev} aria-label="Previous track" title="Previous">
            <svg viewBox="0 0 20 20" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M6 4h2v12H6zM16 4v12l-9.2-6z" /></svg>
          </button>
          <button className="pb-play" onClick={toggle} aria-label={playing ? 'Pause' : 'Play'} title={playing ? 'Pause' : 'Play'}>
            {loading ? (
              <span className="pb-spinner" aria-hidden="true" />
            ) : playing ? (
              <svg viewBox="0 0 24 24" width="17" height="17" fill="#fff" aria-hidden="true"><rect x="6.5" y="5" width="3.8" height="14" rx="0.9" /><rect x="13.7" y="5" width="3.8" height="14" rx="0.9" /></svg>
            ) : (
              <svg viewBox="0 0 24 24" width="19" height="19" fill="#fff" aria-hidden="true"><path d="M8.5 5.5v13a1 1 0 0 0 1.53.85l10.2-6.5a1 1 0 0 0 0-1.7L10 4.65a1 1 0 0 0-1.5.85Z" /></svg>
            )}
          </button>
          <button className="pb-icon" onClick={next} aria-label="Next track" title="Next">
            <svg viewBox="0 0 20 20" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M12 4h2v12h-2zM4 4v12l9.2-6z" /></svg>
          </button>
          <button className={`pb-icon pb-repeat${repeat !== 'off' ? ' is-on' : ''}`} onClick={cycleRepeat} aria-label={`Repeat: ${repeat}`} title={`Repeat: ${repeat}`} aria-pressed={repeat !== 'off'}>
            <svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 7.5h11l-2.8-2.8M17 12.5H6l2.8 2.8" /></svg>
            {repeat === 'one' && <span className="repeat-one-badge" aria-hidden="true">1</span>}
          </button>
        </div>

        {/* ---- artwork + title + timeline ---- */}
        <div className="pb-track">
          <button className="pb-art-btn" onClick={openSource} aria-label="Open this track's page">
            {artSrc ? <img className="player-art" src={artSrc} alt="" width={52} height={52} /> : <TrackArtwork track={current} size={52} />}
          </button>
          <div className="pb-meta">
            <div className="pb-titles">
              <div className="pb-title-row">
                <button className="pb-title" onClick={openSource} title={current.title}>{current.title}</button>
                {trackHref && <a className="pb-permalink" href={trackHref} title="Open this track's page">↗</a>}
              </div>
              <div className="pb-artist-row">
                {artistHref ? (
                  <a className="pb-artist" href={artistHref}>{artistName}</a>
                ) : (
                  <span className="pb-artist">{artistName ?? 'Unknown artist'}</span>
                )}
              </div>
            </div>

            {/* timeline: elapsed · bar (with hover ghost) · total */}
            <div className="pb-timeline">
              <span className="pb-clock pb-clock-now">{fmtClock(shown)}</span>
              <div
                className="pb-seek"
                onPointerMove={(e) => setHover(secondsFromEvent(e.clientX, e.currentTarget))}
                onPointerLeave={() => setHover(null)}
              >
                <div className="pb-seek-ghost" style={{ width: `${hover !== null && total > 0 ? Math.min(1, hover / total) * 100 : 0}%` }} />
                <div className="pb-seek-fill" style={{ width: `${Math.min(1, fraction) * 100}%` }} />
                <div className="pb-seek-thumb" style={{ left: `${Math.min(1, fraction) * 100}%` }} />
                {hover !== null && total > 0 && (
                  <span className="pb-seek-tip" style={{ left: `${Math.min(1, hover / total) * 100}%` }}>
                    {fmtClock(hover)}
                  </span>
                )}
                <input
                  className="pb-seek-input"
                  onClick={(e) => e.stopPropagation()}
                  onPointerDown={(e) => {
                    // dragging the timeline must never toggle playback
                    e.stopPropagation();
                  }}
                  type="range"
                  min={0}
                  max={Math.max(1, Math.round(total))}
                  step={1}
                  value={Math.round(shown)}
                  aria-label={`Seek — ${fmtClock(shown)} of ${fmtClock(total)}`}
                  aria-valuetext={`${fmtClock(shown)} of ${fmtClock(total)}`}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    setScrub(v);
                  }}
                  onPointerUp={(e) => {
                    const v = secondsFromEvent(e.clientX, e.currentTarget.closest('.pb-seek') as HTMLElement ?? e.currentTarget);
                    setScrub(null);
                    if (total > 0) seekToFraction(v / total);
                  }}
                  onKeyUp={() => {
                    if (scrub !== null) {
                      setScrub(null);
                      seekToFraction(total > 0 ? scrub / total : 0);
                    }
                  }}
                  onBlur={() => setScrub(null)}
                  disabled={total <= 0}
                />
              </div>
              <span className="pb-clock pb-clock-total">{fmtClock(total)}</span>
            </div>

            {resumedFrom !== null && (
              /*
               * Just the fact, no button. There used to be a "Continue" button
               * next to the title, which duplicated the play button two
               * centimetres away and read as a second player.
               */
              <div className="pb-resume">
                <span className="pb-resume-label">Resume at <strong>{fmtClock(resumedFrom)}</strong></span>
                <button className="pb-resume-x" onClick={dismissResume} aria-label="Start from the beginning instead">
                  ✕
                </button>
              </div>
            )}
            {status === 'error' && errorMessage && <div className="pb-error" role="alert">{errorMessage}</div>}
          </div>
        </div>

        {/* ---- right side ---- */}
        <div className="pb-right">
          {/*
            Like sits first: on a phone `.pb-right` becomes `display: contents`,
            so this one control joins the grid beside the title while the rest
            of the group (queue, playlist, menu, speed, volume) is hidden and
            lives in the ··· sheet instead.
          */}
<span className="pb-like-slot">
        <button
          className={`pb-icon${isLiked ? ' is-on' : ''}`}
          onClick={() => toggleLike(current)}
          aria-label={isLiked ? 'Unlike' : 'Like'}
          aria-pressed={isLiked}
          title={isLiked ? 'Unlike' : 'Like'}
        >
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
            <path
              d="M8 14.2s-5.9-3.8-7.6-8.9C-.5 2.3 1.8.7 3.9.7c1.5 0 3 .9 4.1 2.4C9.1 1.6 10.6.7 12.1.7c2.1 0 4.4 1.6 3.5 4.6-1.7 5.1-7.6 8.9-7.6 8.9Z"
              fill={isLiked ? 'var(--orange)' : 'none'}
              stroke="currentColor"
              strokeWidth="1.3"
              strokeLinejoin="round"
            />
          </svg>
        </button>
        </span>

          <Visualizer audio={audio} playing={playing} />
          <button
            className={`pb-icon pb-queue${upNext.length > 0 ? ' is-on' : ''}`}
            onClick={() => setQueueOpen(true)}
            aria-label={`Up next (${upNext.length} queued)`}
            title={`Up next${upNext.length ? ` — ${upNext.length} queued` : ''}`}
          >
            <svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
              <path d="M3 5h9M3 10h9M3 15h5" />
              <path d="M15.5 9.5v5.2a1.6 1.6 0 1 1-1.1-1.5" />
            </svg>
            {upNext.length > 0 && <span className="pb-badge" aria-hidden="true">{upNext.length > 9 ? '9+' : upNext.length}</span>}
          </button>
          <span className="pb-tools"><AddToPlaylistButton track={current} size="bar" /></span>
          <span className="pb-tools"><TrackMenu track={current} size="bar" align="right" /></span>
          <SpeedControl
            speed={speed}
            setSpeed={setSpeed}
            presets={SPEED_PRESETS}
            pitchFollowsSpeed={pitchFollowsSpeed}
            setPitchFollowsSpeed={setPitchFollowsSpeed}
          />
          <div className="pb-volume">
            <button className="pb-icon" onClick={toggleMute} aria-label={muted || volume === 0 ? 'Unmute' : 'Mute'} title={muted || volume === 0 ? 'Unmute' : 'Mute'}>
              {muted || volume === 0 ? (
                <svg viewBox="0 0 20 20" width="17" height="17" fill="currentColor" aria-hidden="true"><path d="M3 7.5v5h3.5L11 16V4L6.5 7.5H3z" opacity=".9" /><path d="M14 8l4 4M18 8l-4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
              ) : (
                <svg viewBox="0 0 20 20" width="17" height="17" fill="currentColor" aria-hidden="true"><path d="M3 7.5v5h3.5L11 16V4L6.5 7.5H3z" opacity=".9" /><path d="M14.2 7.4a3.8 3.8 0 0 1 0 5.2M16.6 5a7 7 0 0 1 0 10" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" /></svg>
              )}
            </button>
            <input
              className="volume-slider"
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={muted ? 0 : volume}
              onChange={(e) => setVolume(Number(e.target.value))}
              aria-label="Volume"
            />
          </div>

          {/* phones only: the controls that do not fit in 124px, one tap away */}
      <button
        className="pb-icon pb-more"
        onClick={() => setMoreOpen(true)}
        aria-label="More player options"
        title="More"
      >
        <svg viewBox="0 0 20 20" width="18" height="18" fill="currentColor" aria-hidden="true">
          <circle cx="4" cy="10" r="1.7" /><circle cx="10" cy="10" r="1.7" /><circle cx="16" cy="10" r="1.7" />
        </svg>
      </button>
        </div>
      </div>
      {moreOpen && (
        <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && setMoreOpen(false)}>
          <div className="modal modal-sm player-sheet" role="dialog" aria-modal="true" aria-label="Player options">
            <div className="modal-head">
              <h2 className="modal-title">Player</h2>
              <button className="icon-btn" onClick={() => setMoreOpen(false)} aria-label="Close">
                <svg width="16" height="16" viewBox="0 0 18 18" fill="none"><path d="M4 4l10 10M14 4L4 14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
              </button>
            </div>
            <div className="modal-body player-sheet-body">
              <div className="sheet-row">
                <span className="sheet-label">Volume</span>
                <button className="icon-btn" onClick={toggleMute} aria-label={muted || volume === 0 ? 'Unmute' : 'Mute'}>
                  <svg viewBox="0 0 20 20" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M3 7.5v5h3.5L11 16V4L6.5 7.5H3z" /></svg>
                </button>
                <input
                  className="volume-slider sheet-volume"
                  type="range" min={0} max={1} step={0.01}
                  value={muted ? 0 : volume}
                  onChange={(e) => setVolume(Number(e.target.value))}
                  aria-label="Volume"
                />
              </div>
              <div className="sheet-row">
                <span className="sheet-label">Speed</span>
                <SpeedControl
                  speed={speed}
                  setSpeed={setSpeed}
                  presets={SPEED_PRESETS}
                  pitchFollowsSpeed={pitchFollowsSpeed}
                  setPitchFollowsSpeed={setPitchFollowsSpeed}
                />
              </div>
              <div className="sheet-row">
                <span className="sheet-label">Queue</span>
                <button className="btn btn-outline btn-sm" onClick={() => { setMoreOpen(false); setQueueOpen(true); }}>
                  Up next{upNext.length ? ` (${upNext.length})` : ''}
                </button>
              </div>
              <div className="sheet-row">
                <span className="sheet-label">Shuffle</span>
                <button className={`btn btn-sm ${shuffle ? 'btn-orange-solid' : 'btn-outline'}`} onClick={toggleShuffle} aria-pressed={shuffle}>
                  {shuffle ? 'On' : 'Off'}
                </button>
              </div>
              <div className="sheet-row">
                <span className="sheet-label">Repeat</span>
                <button className="btn btn-outline btn-sm" onClick={cycleRepeat} aria-label={`Repeat: ${repeat}`}>
                  {repeat === 'one' ? 'One song' : repeat === 'all' ? 'Everything' : 'Off'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      <QueuePanel open={queueOpen} onClose={() => setQueueOpen(false)} />
    </div>
  );
}
