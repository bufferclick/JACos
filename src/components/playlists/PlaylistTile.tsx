import { useMemo, useState } from 'react';
import { artwork, type SCTrack } from '../../lib/soundcloud';
import { fmtTotalDuration } from '../../lib/format';
import { playlistSlug, type LocalPlaylist } from '../../lib/localLibrary';
import PlaylistArt from './PlaylistArt';

/**
 * A playlist as a card: artwork, name, "N tracks · duration", and the two
 * badges that actually matter (public link, or this device only). Hover/focus
 * reveals play — the same gesture as a SoundCloud playlist tile.
 */
export default function PlaylistTile({
  playlist,
  onPlay,
  playing = false,
  selected = false,
  onSelect,
  tracks,
}: {
  playlist: LocalPlaylist;
  onPlay?: () => void;
  playing?: boolean;
  /** used inside a multi-select row (bulk actions) */
  selected?: boolean;
  onSelect?: () => void;
  tracks?: SCTrack[];
}) {
  const [hover, setHover] = useState(false);
  const list = tracks ?? playlist.tracks;
  const total = useMemo(
    () => list.reduce((sum, t) => sum + (typeof t.duration === 'number' ? t.duration : 0), 0),
    [list],
  );
  const cover = artwork(list[0]?.artwork_url, 't500x500');

  return (
    <div
      className={`plt${playing ? ' is-playing' : ''}${selected ? ' is-selected' : ''}`}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      <div className="plt-art">
        <a href={`/playlist/${encodeURIComponent(playlistSlug(playlist))}`} aria-label={playlist.name}>
          <PlaylistArt cover={cover} name={playlist.name} />
        </a>
        {onPlay && list.length > 0 && (
          <button
            type="button"
            className={`plt-play${hover || playing ? ' is-visible' : ''}`}
            onClick={onPlay}
            aria-label={playing ? `Pause ${playlist.name}` : `Play ${playlist.name}`}
          >
            {playing ? (
              <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
                <rect x="7" y="5.5" width="3.6" height="13" rx="1" />
                <rect x="13.4" y="5.5" width="3.6" height="13" rx="1" />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
                <path d="M9 6.4v11.2a.85.85 0 0 0 1.3.72l8.9-5.6a.85.85 0 0 0 0-1.44l-8.9-5.6A.85.85 0 0 0 9 6.4Z" />
              </svg>
            )}
          </button>
        )}
        {onSelect && (
          <label className="plt-select" title="Select">
            <input type="checkbox" checked={selected} onChange={onSelect} aria-label={`Select ${playlist.name}`} />
          </label>
        )}
      </div>

      <a className="plt-name" href={`/playlist/${encodeURIComponent(playlistSlug(playlist))}`}>
        {playlist.name}
      </a>
      <p className="plt-meta">
        {list.length} track{list.length === 1 ? '' : 's'}
        {total > 0 && <> · {fmtTotalDuration(total)}</>}
      </p>
      <span className={`plt-badge ${playlist.visibility === 'public' ? 'is-public' : ''}`}>
        {playlist.visibility === 'public' ? 'Public' : 'This device'}
      </span>
    </div>
  );
}
