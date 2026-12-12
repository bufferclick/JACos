import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  addTrackToLocalPlaylist,
  deleteLocalPlaylist,
  getLocalPlaylist,
  hashPlaylistId,
  localPlaylistDuration,
  markPlaylistPrivate,
  moveTrackInLocalPlaylist,
  onLocalLibraryChange,
  removeTrackFromLocalPlaylist,
  renameLocalPlaylist,
  type LocalPlaylist,
} from '../lib/localLibrary';
import { artwork, type SCTrack } from '../lib/soundcloud';
import { usePlayer } from '../state/PlayerContext';
import { navigate } from '../lib/router';
import { toast } from '../lib/toast';
import PlaylistHeader from '../components/playlists/PlaylistHeader';
import PlaylistTrackList from '../components/playlists/PlaylistTrackList';
import PlaylistDialogCreate from '../components/playlists/PlaylistDialogCreate';
import AddSongsDialog from '../components/playlists/AddSongsDialog';
import ForkButton from '../components/ForkButton';

/**
 * One playlist you own.
 *
 * Editing is always one tap away and never a mode you cannot leave: rename in
 * place, remove a row, or switch the order with up/down arrows. Publishing is a
 * property of the list, so it lives in the same header as everything else.
 */
export default function LocalPlaylistPage({ id }: { id: string }) {
  const { playQueue, toggle, status, source, current, shuffle, toggleShuffle } = usePlayer();
  const [tick, setTick] = useState(0);
  const [mode, setMode] = useState<'view' | 'order'>('view');
  const [publishOpen, setPublishOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [working, setWorking] = useState(false);

  useEffect(() => onLocalLibraryChange(() => setTick((t) => t + 1)), []);
  useEffect(() => {
    if (!confirmDelete) return;
    const t = window.setTimeout(() => setConfirmDelete(false), 4500);
    return () => window.clearTimeout(t);
  }, [confirmDelete]);

  const playlist = useMemo(() => getLocalPlaylist(id), [id, tick]);
  const sourceId = playlist ? hashPlaylistId(playlist.id) : null;
  const isThisList = !!playlist && source?.type === 'local' && source.id === sourceId;
  const isPlaying = isThisList && status === 'playing';
  const isLoading = isThisList && status === 'loading';

  const sourceInfo = useMemo(
    () =>
      playlist
        ? ({ type: 'local' as const, id: hashPlaylistId(playlist.id), title: playlist.name })
        : ({ type: 'local' as const }),
    [playlist],
  );

  const playAll = useCallback(() => {
    if (!playlist || playlist.tracks.length === 0) return;
    if (isThisList) {
      toggle();
      return;
    }
    playQueue(playlist.tracks, 0, sourceInfo as { type: 'local'; id: number; title: string });
  }, [playlist, isThisList, toggle, playQueue, sourceInfo]);

  const shuffleAll = useCallback(() => {
    if (!playlist || playlist.tracks.length === 0) return;
    if (!shuffle) toggleShuffle();
    const start = Math.floor(Math.random() * playlist.tracks.length);
    playQueue(playlist.tracks, start, sourceInfo as { type: 'local'; id: number; title: string });
  }, [playlist, shuffle, toggleShuffle, playQueue, sourceInfo]);

  const playOne = (track: SCTrack, index: number) => {
    if (!playlist) return;
    if (current?.id === track.id) {
      toggle();
      return;
    }
    playQueue(playlist.tracks, index, sourceInfo as { type: 'local'; id: number; title: string });
  };

  const move = (from: number, to: number) => {
    if (!playlist) return;
    if (to < 0 || to >= playlist.tracks.length) return;
    if (moveTrackInLocalPlaylist(playlist.id, from, to)) setTick((t) => t + 1);
  };

  if (!playlist) {
    return (
      <div className="page container">
        <div className="pl-empty-panel">
          <h2>This playlist isn’t on this device</h2>
          <p>
            Playlists live in the browser they were made in (and in your account once you sign in). Nothing here matches{' '}
            <code>{id}</code>.
          </p>
          <div className="pl-empty-actions">
            <a className="pl-btn pl-btn-primary" href="/playlists">
              Your playlists
            </a>
            <a className="pl-btn pl-btn-ghost" href="/">
              Home
            </a>
          </div>
        </div>
      </div>
    );
  }

  const isPublic = playlist.visibility === 'public' && !!playlist.slug;
  const shareUrl = isPublic ? `https://jac-os.pages.dev/playlist/${playlist.slug}` : null;

  const copyLink = async () => {
    if (!shareUrl) return;
    try {
      await navigator.clipboard.writeText(shareUrl);
      toast('Link copied.');
    } catch {
      toast('Could not copy — long-press the address bar instead.');
    }
  };

  const makePrivate = async () => {
    setWorking(true);
    const ok = await markPlaylistPrivate(playlist.id);
    setWorking(false);
    if (ok) {
      setTick((t) => t + 1);
      toast('Private again — the link no longer works.');
    } else {
      toast('Could not change that — try again.');
    }
  };

  const removePlaylist = () => {
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    deleteLocalPlaylist(playlist.id);
    toast(`Deleted “${playlist.name}”.`);
    navigate('/playlists');
  };

  return (
    <div className="page container pl-one">
      <nav className="pl-crumbs" aria-label="Breadcrumb">
        <a href="/playlists">Playlists</a>
        <span aria-hidden="true">/</span>
        <span>{playlist.name}</span>
      </nav>

      <PlaylistHeader
        name={playlist.name}
        tracks={playlist.tracks}
        cover={artwork(playlist.tracks[0]?.artwork_url, 't500x500')}
        isPlaying={isPlaying}
        isLoading={isLoading}
        publicSlug={isPublic ? playlist.slug : undefined}
        onRename={(next) => {
          renameLocalPlaylist(playlist.id, next);
          toast('Renamed.');
        }}
        onPlay={playAll}
        onShuffle={shuffleAll}
      >
        <button type="button" className="pl-btn pl-btn-ghost" onClick={() => setAddOpen(true)}>
          Add songs
        </button>
        {playlist.tracks.length > 1 && (
          <button
            type="button"
            className={`pl-btn pl-btn-ghost${mode === 'order' ? ' is-on' : ''}`}
            onClick={() => setMode((m) => (m === 'order' ? 'view' : 'order'))}
          >
            {mode === 'order' ? 'Done' : 'Reorder'}
          </button>
        )}
      </PlaylistHeader>

      <section className="pl-body" aria-label="Songs">
        <PlaylistTrackList
          tracks={playlist.tracks}
          currentId={current?.id}
          playing={isPlaying}
          onPlay={playOne}
          reorder={mode === 'order'}
          onMove={move}
          onRemove={
            mode === 'order'
              ? undefined
              : (track) => {
                  removeTrackFromLocalPlaylist(playlist.id, track.id);
                  toast('Removed from this playlist.');
                }
          }
        />

        {playlist.tracks.length > 0 && (
          <p className="pl-total">
            {playlist.tracks.length} track{playlist.tracks.length === 1 ? '' : 's'} ·{' '}
            {Math.round(localPlaylistDuration(playlist) / 1000 / 60)} min
          </p>
        )}
      </section>

      <section className="pl-side" aria-label="Playlist settings">
        <h2 className="pl-side-title">Sharing</h2>
        {isPublic ? (
          <>
            <p className="pl-side-note">
              Live at <strong>/playlist/{playlist.slug}</strong> — anyone with the link can listen, no account needed. It
              follows your edits.
            </p>
            <div className="pl-side-actions">
              <button type="button" className="pl-btn pl-btn-ghost" onClick={() => void copyLink()}>
                Copy link
              </button>
              <button type="button" className="pl-btn pl-btn-ghost" onClick={() => void makePrivate()} disabled={working}>
                {working ? 'Working…' : 'Make private'}
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="pl-side-note">Only on this device. Publish it to send a link to someone.</p>
            <div className="pl-side-actions">
              <button type="button" className="pl-btn pl-btn-primary" onClick={() => setPublishOpen(true)}>
                Publish
              </button>
            </div>
          </>
        )}

        <h2 className="pl-side-title">Other</h2>
        <div className="pl-side-actions is-column">
          <ForkButton name={playlist.name} tracks={playlist.tracks} className="pl-btn pl-btn-ghost" />
          <button
            type="button"
            className={`pl-btn pl-btn-ghost pl-danger${confirmDelete ? ' is-confirming' : ''}`}
            onClick={removePlaylist}
          >
            {confirmDelete ? 'Tap again to delete' : 'Delete playlist'}
          </button>
        </div>
        <p className="pl-side-note is-faint">Songs stream from SoundCloud’s CDN. Nothing here is uploaded.</p>
      </section>

      <PlaylistDialogCreate
        open={publishOpen}
        onClose={() => setPublishOpen(false)}
        publishOf={playlist as LocalPlaylist}
        onCreated={() => setTick((t) => t + 1)}
      />

      <AddSongsDialog
        playlistId={playlist.id}
        existingIds={playlist.tracks.map((t) => t.id)}
        open={addOpen}
        onClose={() => {
          setAddOpen(false);
          setTick((t) => t + 1);
        }}
      />
    </div>
  );
}
