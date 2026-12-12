import { useEffect, useRef, useState } from 'react';
import type { SCTrack } from '../../lib/soundcloud';
import { artwork } from '../../lib/soundcloud';
import { fmtTotalDuration } from '../../lib/format';
import PlaylistArt from './PlaylistArt';

/**
 * The top of a playlist page: cover, name, the numbers, and the actions that
 * belong to the list as a whole. Shared by your own playlists and published
 * ones so they are unmistakably the same screen.
 */
export default function PlaylistHeader({
  name,
  tracks,
  cover,
  isPlaying,
  isLoading,
  publicSlug,
  onRename,
  children,
  onPlay,
  onShuffle,
}: {
  name: string;
  tracks: SCTrack[];
  /** explicit cover; otherwise the first track's artwork */
  cover?: string | null;
  isPlaying?: boolean;
  isLoading?: boolean;
  publicSlug?: string;
  onRename?: (next: string) => void;
  children?: React.ReactNode;
  onPlay: () => void;
  onShuffle?: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(name);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editing) inputRef.current?.select();
  }, [editing]);

  const total = tracks.reduce((sum, t) => sum + (typeof t.duration === 'number' ? t.duration : 0), 0);
  const art = cover ?? artwork(tracks[0]?.artwork_url, 't500x500');
  const empty = tracks.length === 0;

  const commit = () => {
    const next = draft.trim();
    if (next && next !== name) onRename?.(next);
    setEditing(false);
  };

  return (
    <header className="pl-head">
      <div className="pl-head-art">
        <PlaylistArt cover={art} name={name} />
        <button
          type="button"
          className="pl-head-play"
          onClick={onPlay}
          disabled={empty}
          aria-label={isPlaying ? 'Pause playlist' : 'Play playlist'}
        >
          {isLoading ? (
            <span className="pl-spinner is-light" aria-hidden="true" />
          ) : isPlaying ? (
            <svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor" aria-hidden="true">
              <rect x="7" y="5.5" width="3.6" height="13" rx="1" />
              <rect x="13.4" y="5.5" width="3.6" height="13" rx="1" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor" aria-hidden="true">
              <path d="M9 6.4v11.2a.85.85 0 0 0 1.3.72l8.9-5.6a.85.85 0 0 0 0-1.44l-8.9-5.6A.85.85 0 0 0 9 6.4Z" />
            </svg>
          )}
        </button>
      </div>

      <div className="pl-head-body">
        <p className="pl-eyebrow">{publicSlug ? 'Public playlist' : 'Playlist'}</p>

        {editing && onRename ? (
          <input
            ref={inputRef}
            className="pl-title-input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commit();
              if (e.key === 'Escape') setEditing(false);
            }}
            maxLength={80}
            spellCheck={false}
            aria-label="Playlist name"
          />
        ) : (
          <h1 className="pl-title">
            {name}
            {onRename && (
              <button
                type="button"
                className="pl-icon-btn pl-rename"
                onClick={() => {
                  setDraft(name);
                  setEditing(true);
                }}
                aria-label="Rename playlist"
                title="Rename playlist"
              >
                <svg viewBox="0 0 18 18" width="15" height="15" fill="none" aria-hidden="true">
                  <path
                    d="M12.6 2.6a1.8 1.8 0 0 1 2.5 2.5L7 13.2 3.5 14.2 4.5 10.7l8.1-8.1Z"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
            )}
          </h1>
        )}

        <p className="pl-facts">
          <span>
            {tracks.length} track{tracks.length === 1 ? '' : 's'}
          </span>
          {total > 0 && (
            <>
              <span className="pl-dot" aria-hidden="true" />
              <span>{fmtTotalDuration(total)}</span>
            </>
          )}
          {publicSlug && (
            <>
              <span className="pl-dot" aria-hidden="true" />
              <a className="pl-facts-link" href={`/playlist/${encodeURIComponent(publicSlug)}/raw`}>
                Raw text
              </a>
            </>
          )}
        </p>

        <div className="pl-head-actions">
          <button type="button" className="pl-btn pl-btn-primary" onClick={onPlay} disabled={empty}>
            {isLoading ? 'Loading…' : isPlaying ? 'Pause' : 'Play'}
          </button>
          {onShuffle && (
            <button type="button" className="pl-btn pl-btn-ghost" onClick={onShuffle} disabled={empty}>
              Shuffle
            </button>
          )}
          {children}
        </div>
      </div>
    </header>
  );
}
