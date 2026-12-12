import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { PLAYLIST_ICONS, PLAYLIST_ICON_IDS, type PlaylistIconId } from '../lib/playlistIcons';
import { setLocalPlaylistIcon } from '../lib/localLibrary';
import { toast } from '../lib/toast';

/**
 * Playlist icon chooser. The icon shows wherever the playlist has no artwork
 * yet (fresh playlists, text-only lists) so a row of playlists is readable at
 * a glance. Clearing it brings back the artwork.
 */
export default function PlaylistIconPicker({
  playlistId,
  current,
  onPicked,
  buttonLabel = 'Change icon',
}: {
  playlistId: string;
  current?: string | null;
  onPicked?: (icon: string | null) => void;
  buttonLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string | null>(current ?? null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const choose = (icon: PlaylistIconId | null) => {
    if (setLocalPlaylistIcon(playlistId, icon)) {
      setSelected(icon);
      onPicked?.(icon);
      toast(icon ? `Icon set to ${PLAYLIST_ICONS[icon].label}.` : 'Icon cleared — artwork is back.');
      setOpen(false);
    } else {
      toast('Could not save that icon.');
    }
  };

  return (
    <>
      <button className="linkish playlist-icon-btn" onClick={() => setOpen(true)}>
        {selected ? `Icon: ${PLAYLIST_ICONS[selected as PlaylistIconId]?.glyph ?? '♪'}` : buttonLabel}
      </button>

      {open &&
        createPortal(
          <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
            <div className="modal icon-modal" role="dialog" aria-modal="true" aria-label="Playlist icon">
              <div className="modal-head">
                <h2>Playlist icon</h2>
                <button className="icon-btn" onClick={() => setOpen(false)} aria-label="Close">
                  <svg width="18" height="18" viewBox="0 0 18 18" fill="none"><path d="M4 4l10 10M14 4L4 14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
                </button>
              </div>
              <div className="modal-body">
                <p className="modal-help">Shown when the playlist has no artwork. Tap one to use it.</p>
                <div className="icon-grid" role="group" aria-label="Choose an icon">
                  {PLAYLIST_ICON_IDS.map((id) => (
                    <button
                      key={id}
                      className={`icon-choice${selected === id ? ' is-active' : ''}`}
                      onClick={() => choose(id)}
                      aria-pressed={selected === id}
                      title={PLAYLIST_ICONS[id].label}
                    >
                      <span className="icon-glyph" aria-hidden="true">{PLAYLIST_ICONS[id].glyph}</span>
                      <span className="icon-label">{PLAYLIST_ICONS[id].label}</span>
                    </button>
                  ))}
                </div>
                <button className="btn btn-ghost btn-sm" onClick={() => choose(null)}>Use artwork instead</button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
