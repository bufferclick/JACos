import { useState } from 'react';
import type { SCTrack } from '../lib/soundcloud';
import AddToPlaylistDialog from './playlists/AddToPlaylistDialog';

/**
 * "Add to playlist" — the trigger on every track row, track page and in the
 * player bar. The chooser itself is `AddToPlaylistDialog`.
 */
export default function AddToPlaylistButton({
  track,
  size = 'row',
}: {
  track: SCTrack;
  /** 'row' renders a compact icon button; 'bar' a slightly larger one */
  size?: 'row' | 'bar';
}) {
  const [open, setOpen] = useState(false);
  const iconSize = size === 'bar' ? 18 : 15;

  return (
    <>
      <button
        className={`track-action${size === 'bar' ? ' track-action-bar' : ''}`}
        onClick={() => setOpen(true)}
        aria-label="Add to playlist"
        title="Add to playlist"
      >
        <svg viewBox="0 0 18 18" width={iconSize} height={iconSize} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
          <path d="M8 4.5H4a1.5 1.5 0 0 0-1.5 1.5v9A1.5 1.5 0 0 0 4 16.5h9a1.5 1.5 0 0 0 1.5-1.5v-4M12.5 1.5v6M9.5 4.5h6" />
        </svg>
      </button>
      <AddToPlaylistDialog track={track} open={open} onClose={() => setOpen(false)} />
    </>
  );
}
