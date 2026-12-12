import type { SCTrack } from '../../lib/soundcloud';
import { artwork } from '../../lib/soundcloud';
import { fmtDuration } from '../../lib/format';
import Artwork from '../Artwork';

/**
 * The track list of a playlist.
 *
 * Rows are the app's own shape: cover, number, title, artist, duration. Tapping
 * the row plays it; the row's own controls are the ones a playlist needs —
 * remove, and (in reorder mode) up/down. Up/down buttons rather than drag: they
 * work with a thumb, a trackpad and a keyboard at the same time, which the old
 * pointer-drag never did.
 */
export default function PlaylistTrackList({
  tracks,
  currentId,
  playing,
  onPlay,
  onRemove,
  reorder,
  onMove,
}: {
  tracks: SCTrack[];
  currentId?: number | null;
  playing?: boolean;
  onPlay: (track: SCTrack, index: number) => void;
  onRemove?: (track: SCTrack, index: number) => void;
  reorder?: boolean;
  onMove?: (from: number, to: number) => void;
}) {
  if (tracks.length === 0) {
    return (
      <div className="pl-empty-panel is-inline">
        <h2>No songs yet</h2>
        <p>Press the playlist button on any song to put it here.</p>
      </div>
    );
  }

  return (
    <ol className="pl-tracks">
      {tracks.map((track, i) => {
        const active = currentId === track.id;
        return (
          <li key={`${track.id}-${i}`} className={`pl-track${active ? ' is-active' : ''}`}>
            <button
              type="button"
              className="pl-track-hit"
              onClick={() => onPlay(track, i)}
              aria-label={`${active && playing ? 'Pause' : 'Play'} ${track.title}`}
            >
              <span className="pl-track-index" aria-hidden="true">
                {active ? (
                  <span className={`pl-eq${playing ? ' is-on' : ''}`}>
                    <i />
                    <i />
                    <i />
                  </span>
                ) : (
                  i + 1
                )}
              </span>
              <span className="pl-track-art">
                <Artwork src={artwork(track.artwork_url, 't120x120')} title={track.title} size={40} />
              </span>
              <span className="pl-track-text">
                <span className="pl-track-title">{track.title}</span>
                <span className="pl-track-artist">{track.user?.username ?? 'Unknown artist'}</span>
              </span>
              <span className="pl-track-time">{fmtDuration(track.duration)}</span>
            </button>

            {reorder && onMove && (
              <span className="pl-track-move">
                <button
                  type="button"
                  className="pl-icon-btn"
                  onClick={() => onMove(i, i - 1)}
                  disabled={i === 0}
                  aria-label={`Move ${track.title} up`}
                >
                  <svg viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true">
                    <path d="M8 12.5v-9M4 7.5 8 3.5l4 4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
                <button
                  type="button"
                  className="pl-icon-btn"
                  onClick={() => onMove(i, i + 1)}
                  disabled={i === tracks.length - 1}
                  aria-label={`Move ${track.title} down`}
                >
                  <svg viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true">
                    <path d="M8 3.5v9M4 8.5 8 12.5l4-4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
              </span>
            )}

            {onRemove && !reorder && (
              <button
                type="button"
                className="pl-icon-btn pl-track-remove"
                onClick={() => onRemove(track, i)}
                aria-label={`Remove ${track.title} from this playlist`}
                title="Remove from this playlist"
              >
                <svg viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true">
                  <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
                </svg>
              </button>
            )}
          </li>
        );
      })}
    </ol>
  );
}
