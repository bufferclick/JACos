import { useState } from 'react';
import { navigate } from '../../lib/router';
import { playlistSlug } from '../../lib/localLibrary';
import PlaylistDialogCreate from './PlaylistDialogCreate';

/**
 * The single "New playlist" entry point. Every surface that can create a
 * playlist renders this button, so the dialog is always the same dialog.
 */
export default function CreatePlaylistButton({
  className = 'pl-btn pl-btn-primary',
  label = 'New playlist',
  onCreated,
}: {
  className?: string;
  label?: string;
  /** when given, called instead of navigating to the new playlist */
  onCreated?: (playlistId: string) => void;
}) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button type="button" className={className} onClick={() => setOpen(true)}>
        <svg viewBox="0 0 18 18" width="15" height="15" fill="none" aria-hidden="true">
          <path d="M9 3.5v11M3.5 9h11" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
        </svg>
        {label}
      </button>
      <PlaylistDialogCreate
        open={open}
        onClose={() => setOpen(false)}
        onCreated={(pl) => {
          if (onCreated) onCreated(pl.id);
          else navigate(`/playlist/${encodeURIComponent(playlistSlug(pl))}`);
        }}
      />
    </>
  );
}
