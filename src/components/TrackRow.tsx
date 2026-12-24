import { useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { usePlayer, type PlaySource } from '../state/PlayerContext';
import Waveform from './Waveform';
import AddToPlaylistButton from './AddToPlaylistButton';
import TrackMenu from './TrackMenu';
import { artwork, type SCTrack } from '../lib/soundcloud';
import { fmtCount, fmtDuration } from '../lib/format';
import { useUnblockCount } from '../hooks/useUnblockCount';
import UnblockedSheet from './UnblockedSheet';
import Artwork from './Artwork';
import { jacosProfilePath, soundcloudArtistPath, soundcloudTrackPath } from '../lib/router';
import TrackPageLink from './TrackPageLink';

/**
 * A track row in SoundCloud's exact shape:
 *
 *   ┌──────────┐  ▶  artist                    1 year ago   #Genre
 *   │ artwork  │     title
 *   │          │     ▁▂▃▅▇▅▃▂▁▃▅▇ (waveform)                 2:32
 *   └──────────┘     ♥ 10.6K   ↻ 301   ⤓   ⧉   ⋯        ▶ 588K   💬 795
 *
 * The whole row is the play surface (like SoundCloud); the title opens the
 * track page, the artist opens theirs, and every control keeps its own click.
 */
/** Drag-to-reorder wiring, supplied only on pages that allow reordering. */
export interface RowReorderProps {
  dragging: boolean;
  dropTarget: boolean;
  onPointerDown: (e: ReactPointerEvent<HTMLButtonElement>) => void;
  onKeyDown: (e: ReactKeyboardEvent<HTMLButtonElement>) => void;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
}

export default function TrackRow({
  track,
  index,
  queueTracks,
  source,
  onRemove,
  reorder,
  /** "1 year ago" style date; falls back to created_at */
  showDate = true,
}: {
  track: SCTrack;
  index: number;
  queueTracks: SCTrack[];
  source: PlaySource;
  onRemove?: () => void;
  reorder?: RowReorderProps;
  showDate?: boolean;
}) {
  const { current, status, toggle, playQueue, liked, toggleLike, source: playSource, trackSpeeds } = usePlayer();
  // A song that was changed once says so, even when it is not the one playing.
  const ownSpeed = trackSpeeds[String(track.id)] ?? 1;
  const rawUnblockCount = useUnblockCount(track);
  const unblockCount = Number.isFinite(rawUnblockCount) ? rawUnblockCount : 0;
  const [unblocksOpen, setUnblocksOpen] = useState(false);

  const active = current?.id === track.id && playSource?.type === source.type && (source.id === undefined || playSource.id === source.id);
  const playing = active && status === 'playing';
  const loading = active && status === 'loading';

  const isLiked = liked.has(track.id);
  const baseLikes = track.likes_count ?? track.favoritings_count ?? 0;
  const likeCount = baseLikes + (isLiked ? 1 : 0);
  const repostCount = (track as { reposts_count?: number }).reposts_count ?? 0;
  const commentCount = (track as { comment_count?: number }).comment_count ?? 0;

  const uploader = track.user?.username;
  // A JACo's upload belongs to a JACo's account (`/u/<name>`); everything else is a
  // SoundCloud artist (`/soundcloud/<name>`). They are different sites.
  const uploaderHref = track.user
    ? track.jacos
      ? jacosProfilePath(track.user.permalink)
      : soundcloudArtistPath(track.user.permalink)
    : undefined;
  /*
   * A JACo's upload's own page is /<username>/<slug>. Its `permalink` field holds
   * the *title* for local uploads (the slug lives on `jacos_slug`), so the old
   * guess built /<username>/<the whole title> — a 404 on a page that exists.
   */
  const jacosSlug = (track as SCTrack & { jacos_slug?: string }).jacos_slug;
  /** an already-resolved address (a stored play card knows its own page) wins */
  const givenHref = (track as SCTrack & { href?: string }).href;
  const trackHref = givenHref
    ? givenHref
    : track.jacos && track.user
      ? `/${encodeURIComponent(track.user.permalink)}/${encodeURIComponent(jacosSlug ?? track.permalink ?? '')}`
      : track.permalink
        ? soundcloudTrackPath(track.user?.permalink, track.permalink)
        : undefined;
  const art = artwork(track.artwork_url, 't200x200');

  const onPlay = () => {
    if (active) {
      toggle();
      return;
    }
    playQueue(queueTracks, index, source);
  };

  return (
    <div
      className={`track-row${active ? ' is-active' : ''}${reorder ? ' is-reorderable' : ''}${reorder?.dragging ? ' is-dragging' : ''}${reorder?.dropTarget ? ' is-drop-target' : ''}`}
      data-track-id={track.id}
      data-reorder-index={reorder ? index : undefined}
      onClick={(e) => {
        const target = e.target as HTMLElement;
        if (target.closest('a, button, select, input, textarea, [data-no-play]')) return;
        onPlay();
      }}
    >
      {/* artwork */}
      <span className="track-art">
        {/*
         * Reordering used to replace the cover with the handle, so every row on
         * the page became a name and nothing else — no way to see which song you
         * were actually moving. The cover stays; the handle sits beside it.
         */}
        {reorder && (
          <button
            type="button"
            className="drag-handle"
            aria-label={`Reorder ${track.title} — press the up or down arrow to move it`}
            title="Drag to reorder — or press ↑ / ↓"
            onPointerDown={reorder.onPointerDown}
            onKeyDown={reorder.onKeyDown}
          >
            <svg viewBox="0 0 10 16" width="10" height="16" fill="currentColor" aria-hidden="true">
              <circle cx="3" cy="3.4" r="1.25" /><circle cx="7" cy="3.4" r="1.25" />
              <circle cx="3" cy="8" r="1.25" /><circle cx="7" cy="8" r="1.25" />
              <circle cx="3" cy="12.6" r="1.25" /><circle cx="7" cy="12.6" r="1.25" />
            </svg>
          </button>
        )}
        <Artwork src={art} title={track.title} size={112} className="track-art-img" />
      </span>

      {/* play button */}
      <button className={`track-play${playing ? ' is-playing' : ''}`} onClick={onPlay} aria-label={playing ? 'Pause' : `Play ${track.title}`}>
        {loading ? (
          <span className="track-play-spinner" aria-hidden="true" />
        ) : playing ? (
          <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><rect x="7" y="6" width="3.6" height="12" rx="0.8" /><rect x="13.4" y="6" width="3.6" height="12" rx="0.8" /></svg>
        ) : (
          <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="M9.2 7.2v9.6a.8.8 0 0 0 1.22.68l7.6-4.8a.8.8 0 0 0 0-1.36l-7.6-4.8a.8.8 0 0 0-1.22.68Z" /></svg>
        )}
      </button>

      {/* main column */}
      <div className="track-main">
        <div className="track-top">
          <div className="track-who">
            {uploaderHref ? (
              <a href={uploaderHref} className="track-artist">{uploader}</a>
            ) : (
              <span className="track-artist">{uploader ?? 'Unknown artist'}</span>
            )}
            {showDate && track.created_at && (
              <span className="track-date">{relativeDate(track.created_at)}</span>
            )}
          </div>
          {track.genre && <span className="track-genre">{track.genre}</span>}
        </div>

        {trackHref ? (
          <TrackPageLink href={trackHref} title={track.title} className="track-title" />
        ) : (
          <button className="track-title" onClick={onPlay} title={track.title}>{track.title}</button>
        )}

        {ownSpeed !== 1 && (
          <span className="track-marks" aria-hidden="true">
            <span className="track-speed-pill">{ownSpeed}×</span>
          </span>
        )}

        <div className="track-wave" data-no-play>
          <Waveform trackId={track.id} barCount={110} height={44} live={active} />
          {/* the run time lives beside the wave, not on top of it: overlapping
              meant it was unreadable whenever the bars were tall */}
          <span className="track-wave-time">{fmtDuration(track.duration)}</span>
        </div>

        {/* SoundCloud's action badges */}
        <div className="track-actions">
          <button
            className={`badge-btn${isLiked ? ' is-liked' : ''}`}
            onClick={() => toggleLike(track)}
            aria-pressed={isLiked}
            aria-label={isLiked ? 'Unlike' : 'Like'}
            title={isLiked ? 'Unlike' : 'Like'}
          >
            <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
              <path
                d="M8 14.2s-5.9-3.8-7.6-8.9C-.5 2.3 1.8.7 3.9.7c1.5 0 3 .9 4.1 2.4C9.1 1.6 10.6.7 12.1.7c2.1 0 4.4 1.6 3.5 4.6-1.7 5.1-7.6 8.9-7.6 8.9Z"
                fill={isLiked ? 'currentColor' : 'none'}
                stroke="currentColor"
                strokeWidth="1.3"
                strokeLinejoin="round"
              />
            </svg>
            {likeCount > 0 ? fmtCount(likeCount) : 'Like'}
          </button>

          {repostCount > 0 && (
            <span className="badge-btn is-static" title="Reposts">
              <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
                <path d="M2.5 6.2A2.2 2.2 0 0 1 4.7 4h6.6M11.3 12h-6.6A2.2 2.2 0 0 1 2.5 9.8V7" />
                <path d="M9.4 2.4 11.6 4 9.4 5.6M6.6 10.4 4.4 12l2.2 1.6" />
              </svg>
              {fmtCount(repostCount)}
            </span>
          )}

          <AddToPlaylistButton track={track} />
          {/* only SoundCloud songs can have unblocked copies */}
          {!track.jacos && unblockCount > 0 && (
            <button
              className="badge-btn unblocks-badge"
              onClick={() => setUnblocksOpen(true)}
              title={`${unblockCount} unblocked version${unblockCount === 1 ? '' : 's'} of this song`}
            >
              <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                <rect x="3.2" y="7" width="9.6" height="6.6" rx="1.6" />
                <path d="M5.6 7V5.2a2.4 2.4 0 0 1 4.8 0" strokeLinecap="round" />
              </svg>
              unblocks{unblockCount > 1 ? ` ${unblockCount}` : ''}
            </button>
          )}
          <TrackMenu track={track} />
          {onRemove && (
            <button className="badge-btn" onClick={onRemove} aria-label="Remove from this playlist" title="Remove from this playlist">
              <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
            </button>
          )}

          <span className="track-actions-spacer" />

          {typeof track.playback_count === 'number' && track.playback_count > 0 && (
            <span className="badge-btn is-static" title="Plays">
              <svg viewBox="0 0 16 16" width="11" height="11" fill="currentColor" aria-hidden="true"><path d="M4 3.2v9.6a.6.6 0 0 0 .92.5l7.4-4.8a.6.6 0 0 0 0-1L4.92 2.7A.6.6 0 0 0 4 3.2Z" /></svg>
              {fmtCount(track.playback_count)}
            </span>
          )}
          {commentCount > 0 && (
            <span className="badge-btn is-static" title="Comments">
              <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
                <path d="M2.5 3.6h11v7.2h-6L4 13.2V10.8H2.5z" strokeLinejoin="round" />
              </svg>
              {fmtCount(commentCount)}
            </span>
          )}
        </div>
      </div>

      {reorder && (
        <div className="reorder-mobile-controls" role="group" aria-label={`Reorder controls for ${track.title}`}>
          <button
            type="button"
            className="reorder-mobile-move"
            onClick={reorder.onMoveUp}
            disabled={index === 0}
            aria-label={`Move ${track.title} up`}
            title="Move up"
          >
            <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m5 12 5-5 5 5" />
            </svg>
          </button>
          <button
            type="button"
            className="reorder-mobile-move"
            onClick={reorder.onMoveDown}
            disabled={index === queueTracks.length - 1}
            aria-label={`Move ${track.title} down`}
            title="Move down"
          >
            <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m5 8 5 5 5-5" />
            </svg>
          </button>
        </div>
      )}

      {unblocksOpen && (
        <UnblockedSheet track={track} count={unblockCount} onClose={() => setUnblocksOpen(false)} />
      )}
    </div>
  );
}

/** "1 year ago" / "3 months ago" — SoundCloud's own wording. */
export function relativeDate(iso: string): string {
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return '';
  const secs = Math.max(1, Math.round((Date.now() - then) / 1000));
  const units: [number, string][] = [
    [60, 'second'],
    [3600, 'minute'],
    [86400, 'hour'],
    [86400 * 30, 'day'],
    [86400 * 365, 'month'],
    [Infinity, 'year'],
  ];
  const divisors = [1, 60, 3600, 86400, 86400 * 30, 86400 * 365];
  for (let i = 0; i < units.length; i += 1) {
    if (secs < units[i][0]) {
      const value = Math.max(1, Math.round(secs / divisors[i]));
      return `${value} ${units[i][1]}${value === 1 ? '' : 's'} ago`;
    }
  }
  return '';
}

/** Compact artwork+title pair used in the player bar. */
export function TrackArtwork({ track, size }: { track: SCTrack; size: number }) {
  return (
    <Artwork
      src={artwork(track.artwork_url, 't200x200')}
      title={track.title}
      size={size}
      className="player-art"
    />
  );
}
