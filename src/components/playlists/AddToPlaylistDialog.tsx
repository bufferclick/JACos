import { useEffect, useMemo, useState } from 'react';
import {
  addTrackToLocalPlaylist,
  getLocalPlaylists,
  onLocalLibraryChange,
  type LocalPlaylist,
} from '../../lib/localLibrary';
import { artwork, type SCTrack } from '../../lib/soundcloud';
import { toast } from '../../lib/toast';
import PlaylistArt from './PlaylistArt';
import PlaylistDialog from './PlaylistDialog';
import PlaylistDialogCreate from './PlaylistDialogCreate';

/**
 * "Add to playlist" for one track. A filter box, your playlists as rows, and a
 * single way to make a new one — which also drops the track in on creation, so
 * the job is done in one step instead of two.
 */
export default function AddToPlaylistDialog({
  track,
  open,
  onClose,
}: {
  track: SCTrack;
  open: boolean;
  onClose: () => void;
}) {
  const [playlists, setPlaylists] = useState<LocalPlaylist[]>([]);
  const [filter, setFilter] = useState('');
  const [createOpen, setCreateOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    setFilter('');
    setPlaylists(getLocalPlaylists());
    return onLocalLibraryChange(() => setPlaylists(getLocalPlaylists()));
  }, [open]);

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q ? playlists.filter((p) => p.name.toLowerCase().includes(q)) : playlists;
  }, [playlists, filter]);

  const add = (playlist: LocalPlaylist) => {
    const result = addTrackToLocalPlaylist(playlist.id, track);
    if (result === 'added') toast(`Added to “${playlist.name}”.`);
    else if (result === 'duplicate') toast(`“${playlist.name}” already has this song.`);
    else if (result === 'full') toast(`“${playlist.name}” is full (500 songs).`);
    else toast('That playlist is gone — try another.');
    if (result !== 'missing') onClose();
  };

  /** a playlist created from inside this dialog also receives the track */
  const created = (playlistId: string) => {
    const result = addTrackToLocalPlaylist(playlistId, track);
    if (result === 'added') setPlaylists(getLocalPlaylists());
    setCreateOpen(false);
    if (result === 'added') onClose();
  };

  return (
    <>
      <PlaylistDialog
        open={open && !createOpen}
        onClose={onClose}
        title="Add to playlist"
        subtitle={track.title}
        footer={
          <>
            <button type="button" className="pl-btn pl-btn-ghost" onClick={onClose}>
              Done
            </button>
            <button type="button" className="pl-btn pl-btn-primary" onClick={() => setCreateOpen(true)}>
              New playlist
            </button>
          </>
        }
      >
        {playlists.length > 3 && (
          <label className="pl-field">
            <span className="pl-field-label">Find</span>
            <input
              className="pl-input"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Search your playlists"
              aria-label="Search your playlists"
              spellCheck={false}
            />
          </label>
        )}

        {playlists.length === 0 ? (
          <p className="pl-empty">
            You have no playlists yet. <strong>New playlist</strong> below creates one and adds this song.
          </p>
        ) : shown.length === 0 ? (
          <p className="pl-empty">Nothing matches “{filter.trim()}”.</p>
        ) : (
          <ul className="pl-pick">
            {shown.map((p) => (
              <li key={p.id}>
                <button type="button" className="pl-pick-row" onClick={() => add(p)}>
                  <PlaylistArt cover={artwork(p.tracks[0]?.artwork_url, 't120x120')} name={p.name} className="is-small" />
                  <span className="pl-pick-text">
                    <span className="pl-pick-name">{p.name}</span>
                    <span className="pl-pick-note">
                      {p.tracks.length} track{p.tracks.length === 1 ? '' : 's'}
                      {p.visibility === 'public' ? ' · public' : ''}
                    </span>
                  </span>
                  <span className="pl-pick-add" aria-hidden="true">
                    <svg viewBox="0 0 16 16" width="14" height="14" fill="none">
                      <path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
                    </svg>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </PlaylistDialog>

      <PlaylistDialogCreate
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={(pl) => created(pl.id)}
      />
    </>
  );
}
