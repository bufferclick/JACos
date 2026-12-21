import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import {
  getLocalPlaylist,
  renameLocalPlaylist,
  deleteLocalPlaylist,
  removeTrackFromLocalPlaylist,
  setLocalPlaylistOrder,
  localPlaylistDuration,
  onLocalLibraryChange,
  hashPlaylistId,
  markPlaylistPrivate,
  playlistSlug,
  syncPublicPlaylistNow,
} from '../lib/localLibrary';
import { artwork, type SCTrack } from '../lib/soundcloud';
import { fmtCount, fmtTotalDuration } from '../lib/format';
import { usePlayer } from '../state/PlayerContext';
import { navigate } from '../lib/router';
import TrackRow from '../components/TrackRow';
import SavePlaylistOfflineButton from '../components/SavePlaylistOfflineButton';
import Artwork from '../components/Artwork';
import ForkButton from '../components/ForkButton';
import CreatePlaylistModal from '../components/CreatePlaylistModal';
import { toast } from '../lib/toast';
import { currentUsername } from '../lib/account';

export default function LocalPlaylistPage({ id }: { id: string }) {
  const { playQueue, toggle, status, source } = usePlayer();
  const [tick, setTick] = useState(0);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [makingPrivate, setMakingPrivate] = useState(false);
  const [reordering, setReordering] = useState(false);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState<number | null>(null);
  const [publicOrderState, setPublicOrderState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  /**
   * The order being dragged, before it is saved.
   *
   * Reordering used to write to storage on every move and then re-read, so the
   * list re-rendered from the library mid-drag and the row slid out from under
   * the pointer. This is the list the DOM shows while a drag is in flight; it is
   * committed once, on release. `null` means "use the saved playlist".
   */
  const [draft, setDraft] = useState<SCTrack[] | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const dragRef = useRef<{ id: number; from: number; to: number } | null>(null);
  const draftRef = useRef<SCTrack[] | null>(null);
  const publicSyncRequest = useRef(0);
  const publicSyncTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** the scrolling page, so a drag near an edge can pull it along */
  const autoScroll = useRef<{ raf: number; dy: number } | null>(null);

  useEffect(() => onLocalLibraryChange(() => setTick((t) => t + 1)), []);

  useEffect(() => {
    if (!confirmingDelete) return;
    const t = window.setTimeout(() => setConfirmingDelete(false), 4000);
    return () => window.clearTimeout(t);
  }, [confirmingDelete]);

  const playlist = useMemo(() => getLocalPlaylist(id), [id, tick]);

  const total = playlist ? localPlaylistDuration(playlist) : 0;
  const isThisList = !!playlist && source?.type === 'local' && source.id === hashPlaylistId(playlist.id);
  const isPlaying = isThisList && status === 'playing';
  const isLoading = isThisList && status === 'loading';

  const sourceInfo = useMemo(
    () => (playlist ? { type: 'local' as const, id: hashPlaylistId(playlist.id), title: playlist.name } : { type: 'local' as const }),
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
    const start = Math.floor(Math.random() * playlist.tracks.length);
    playQueue(playlist.tracks, start, sourceInfo as { type: 'local'; id: number; title: string }, { shuffle: true });
  }, [playlist, playQueue, sourceInfo]);

  /** Debounce quick mobile taps, then confirm the shared snapshot was updated. */
  const queuePublicOrderSync = useCallback((playlistId: string) => {
    if (publicSyncTimer.current) window.clearTimeout(publicSyncTimer.current);
    const request = ++publicSyncRequest.current;
    setPublicOrderState('saving');
    publicSyncTimer.current = window.setTimeout(() => {
      publicSyncTimer.current = null;
      void syncPublicPlaylistNow(playlistId).then((saved) => {
        if (publicSyncRequest.current !== request) return;
        setPublicOrderState(saved ? 'saved' : 'error');
        if (!saved) toast('The order is in your current library view, but the public link could not be updated. Retry the shared save.');
      }).catch(() => {
        if (publicSyncRequest.current !== request) return;
        setPublicOrderState('error');
        toast('The order is in your current library view, but the public link could not be updated. Retry the shared save.');
      });
    }, 300);
  }, []);

  useEffect(() => {
    setPublicOrderState('idle');
    publicSyncRequest.current += 1;
    if (publicSyncTimer.current) {
      window.clearTimeout(publicSyncTimer.current);
      publicSyncTimer.current = null;
    }
    return () => {
      publicSyncRequest.current += 1;
      if (publicSyncTimer.current) window.clearTimeout(publicSyncTimer.current);
      publicSyncTimer.current = null;
    };
  }, [id]);

  /** A tap, keypress or drag release writes one complete explicit order. */
  const move = useCallback(
    (from: number, to: number) => {
      if (!playlist) return;
      const length = playlist.tracks.length;
      if (to < 0 || to >= length || from === to) return;
      const next = [...playlist.tracks];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      if (!setLocalPlaylistOrder(playlist.id, next.map((t) => t.id))) {
        toast('Could not save the playlist order. Try again.');
        return;
      }
      setAnnouncement(`Moved ${moved?.title ?? 'the track'} to position ${to + 1} of ${length}.`);
      if (playlist.visibility === 'public') queuePublicOrderSync(playlist.id);
    },
    [playlist, queuePublicOrderSync],
  );

  const toggleReorder = useCallback(() => setReordering((on) => !on), []);

  // leaving reorder mode drops any in-flight drag state and the global cursor
  useEffect(() => {
    if (reordering) return;
    dragRef.current = null;
    draftRef.current = null;
    setDragFrom(null);
    setDragOver(null);
    setDraft(null);
    document.body.classList.remove('is-reordering');
  }, [reordering]);

  // Escape leaves reorder mode (and aborts a drag in progress)
  useEffect(() => {
    if (!reordering) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      dragRef.current = null;
      draftRef.current = null;
      setDraft(null);
      setDragFrom(null);
      setDragOver(null);
      document.body.classList.remove('is-reordering');
      setReordering(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [reordering]);

  /** Stop an auto-scroll started by a drag. */
  const stopAutoScroll = useCallback(() => {
    if (autoScroll.current) {
      cancelAnimationFrame(autoScroll.current.raf);
      autoScroll.current = null;
    }
  }, []);

  /**
   * Dragging: the order under the pointer is the order on screen.
   *
   * Three things make this feel like dragging rather than "pressing a handle":
   *
   *  - the list re-orders live as the pointer passes each row, so the song you
   *    picked is under your finger the whole way down (it used to stay put and
   *    only move when you let go, which is why it read as broken);
   *  - the page follows the drag when you reach the top or bottom edge, so a
   *    long playlist can be reordered in one gesture;
   *  - nothing is written to storage until you let go — one save, and the list
   *    cannot re-render underneath you from its own update.
   *
   * Arrow keys still move a row, and Escape still aborts.
   */
  useEffect(() => {
    if (dragFrom === null) return;
    const EDGE = 90; // px from the edge where scrolling starts
    const SPEED = 14; // px per frame at the very edge

    const onMove = (e: PointerEvent) => {
      // 1. follow the page: a drag that reaches an edge pulls it along
      const y = e.clientY;
      const fromTop = y;
      const fromBottom = window.innerHeight - y;
      const dy = fromTop < EDGE ? -SPEED * (1 - fromTop / EDGE) : fromBottom < EDGE ? SPEED * (1 - fromBottom / EDGE) : 0;
      if (dy !== 0 && !autoScroll.current) {
        const step = () => {
          window.scrollBy(0, autoScroll.current?.dy ?? 0);
          autoScroll.current!.raf = requestAnimationFrame(step);
        };
        autoScroll.current = { raf: requestAnimationFrame(step), dy };
      } else if (autoScroll.current) {
        autoScroll.current.dy = dy;
        if (dy === 0) stopAutoScroll();
      }

      // 2. follow the rows: put the dragged track where the pointer is now
      const el = typeof document.elementFromPoint === 'function' ? document.elementFromPoint(e.clientX, y) : null;
      const row = el instanceof Element ? (el.closest('[data-reorder-index]') as HTMLElement | null) : null;
      const parsed = row?.dataset.reorderIndex !== undefined ? Number(row.dataset.reorderIndex) : NaN;
      if (!Number.isInteger(parsed)) return;
      const to = parsed;
      const state = dragRef.current;
      if (!state || to === state.to) return;
      const base = draftRef.current ?? (playlist ? playlist.tracks : null);
      if (!base) return;
      // the dragged track is identified by id, not by index: after the first
      // swap its index is the row it just landed on
      const at = base.findIndex((t) => t.id === state.id);
      if (at < 0 || at === to) return;
      const next = [...base];
      const [moved] = next.splice(at, 1);
      next.splice(to, 0, moved);
      draftRef.current = next;
      setDraft(next);
      state.from = to;
      state.to = to;
      setDragOver((prev) => (prev === to ? prev : to));
      setDragFrom(to);
    };

    const finish = () => {
      const state = dragRef.current;
      const finalDraft = draftRef.current;
      dragRef.current = null;
      draftRef.current = null;
      setDragFrom(null);
      setDragOver(null);
      stopAutoScroll();
      document.body.classList.remove('is-reordering');
      setDraft(null);
      if (!finalDraft || !playlist || !state) return;
      const changed = finalDraft.some((t, i) => t.id !== playlist.tracks[i]?.id);
      if (!changed) return;
      if (!setLocalPlaylistOrder(playlist.id, finalDraft.map((t) => t.id))) {
        toast('Could not save the playlist order. Try again.');
        return;
      }
      const at = finalDraft.findIndex((t) => t.id === state.id);
      const moved = finalDraft[at];
      setAnnouncement(`Moved ${moved?.title ?? 'the track'} to position ${at + 1} of ${finalDraft.length}.`);
      if (playlist.visibility === 'public') queuePublicOrderSync(playlist.id);
    };

    const cancel = () => {
      dragRef.current = null;
      draftRef.current = null;
      setDragFrom(null);
      setDragOver(null);
      stopAutoScroll();
      document.body.classList.remove('is-reordering');
      setDraft(null);
    };

    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', cancel);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', cancel);
      stopAutoScroll();
      document.body.classList.remove('is-reordering');
    };
  }, [dragFrom, playlist, queuePublicOrderSync, stopAutoScroll]);

  const startDrag = (index: number) => (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (!reordering) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    // preventDefault would otherwise swallow focus, and the handle is the
    // keyboard route for moving a track
    try {
      e.currentTarget.focus({ preventScroll: true });
    } catch {
      /* older browsers */
    }
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* capture is best-effort */
    }
    const dragged = playlist?.tracks[index];
    if (!dragged) return;
    dragRef.current = { id: dragged.id, from: index, to: index };
    const initial = playlist ? [...playlist.tracks] : null;
    draftRef.current = initial;
    setDraft(initial);
    setDragFrom(index);
    setDragOver(null);
    document.body.classList.add('is-reordering');
  };

  const onHandleKeyDown = (index: number) => (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (!playlist) return;
    const last = playlist.tracks.length - 1;
    const target =
      e.key === 'ArrowUp' ? index - 1 :
      e.key === 'ArrowDown' ? index + 1 :
      e.key === 'Home' ? 0 :
      e.key === 'End' ? last :
      null;
    if (target === null) return;
    e.preventDefault();
    move(index, target);
  };

  /**
   * A playlist can be genuinely missing (deleted, or a slug from another
   * device). It must never crash the page while the library is still warming
   * up — that produced the grey screen on `/playlist/<slug>` refreshes. Show a
   * real message with a way back instead.
   */
  if (!playlist) {
    return (
      <div className="page container empty-panel">
        <h2>This playlist isn’t in the current library</h2>
        <p>
          {currentUsername()
            ? 'Private playlists are loaded from your Supabase account.'
            : 'Guest playlists exist only in memory and disappear when you reload.'}{' '}
          Nothing here matches <code>{id}</code>.
        </p>
        <div className="crash-actions">
          <a className="btn btn-orange-solid" href="/playlists">Your playlists</a>
          <a className="btn btn-outline" href="/">Home</a>
        </div>
      </div>
    );
  }

  const first = playlist.tracks[0];
  const art = first ? artwork(first.artwork_url, 't500x500') : null;
  // a JACo's upload carries its own artwork; without one, show the playlist
  // name's initials instead of a bare orange square
  /** initials for the artwork fallback: the playlist's own name */
  const artTitle = playlist.name;

  const commitRename = () => {
    const trimmed = name.trim();
    if (trimmed && trimmed !== playlist.name) {
      renameLocalPlaylist(playlist.id, trimmed);
      toast('Playlist renamed.');
    }
    setEditing(false);
  };

  const remove = () => {
    if (!confirmingDelete) {
      setConfirmingDelete(true);
      return;
    }
    deleteLocalPlaylist(playlist.id);
    toast(`Deleted “${playlist.name}”.`);
    navigate('/playlists');
  };

  return (
    <div className="page container playlist-page">
      <div className="playlist-front">
      <aside className="playlist-side">
        <div className="playlist-art">
          <Artwork src={art} title={artTitle} fluid />
          <button className="playlist-art-play" onClick={playAll} aria-label={isPlaying ? 'Pause' : 'Play playlist'} disabled={playlist.tracks.length === 0}>
            {isLoading ? (
              <span className="card-play-spinner" aria-hidden="true" />
            ) : isPlaying ? (
              <svg viewBox="0 0 24 24" width="34" height="34" fill="#fff" aria-hidden="true"><rect x="7" y="5.5" width="3.8" height="13" rx="1"/><rect x="13.2" y="5.5" width="3.8" height="13" rx="1"/></svg>
            ) : (
              <svg viewBox="0 0 24 24" width="34" height="34" fill="#fff" aria-hidden="true"><path d="M9 6.4v11.2a.85.85 0 0 0 1.3.72l8.9-5.6a.85.85 0 0 0 0-1.44l-8.9-5.6A.85.85 0 0 0 9 6.4Z"/></svg>
            )}
          </button>
        </div>

        {editing ? (
          <div className="rename-row">
            <input
              className="text-input"
              value={name}
              autoFocus
              maxLength={80}
              spellCheck={false}
              onChange={(e) => setName(e.target.value)}
              onBlur={commitRename}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitRename();
                if (e.key === 'Escape') setEditing(false);
              }}
              aria-label="Playlist name"
            />
          </div>
        ) : (
          <h1 className="playlist-title local-title">
            {playlist.name}
            <button className="icon-btn rename-btn" onClick={() => { setName(playlist.name); setEditing(true); }} aria-label="Rename playlist" title="Rename playlist">
              <svg viewBox="0 0 18 18" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12.6 2.6a1.8 1.8 0 0 1 2.5 2.5L7 13.2 3.5 14.2 4.5 10.7l8.1-8.1Z"/></svg>
            </button>
          </h1>
        )}

        <div className="playlist-stats">
          {playlist.visibility === 'public' && playlist.slug ? (
            <span className="public-chip" title={`https://jac-os.pages.dev/playlist/${playlist.slug}`}>Public</span>
          ) : (
            <span className="local-chip">Local playlist · private</span>
          )}
          <span className="dot-sep" aria-hidden="true" />
          <span>{playlist.tracks.length} track{playlist.tracks.length === 1 ? '' : 's'}</span>
          <span className="dot-sep" aria-hidden="true" />
          <span>{fmtTotalDuration(total)}</span>
        </div>


        <div className="playlist-cta">
          <button className="btn btn-orange-solid btn-block" onClick={playAll} disabled={playlist.tracks.length === 0}>
            {isLoading ? 'Loading…' : isPlaying ? 'Pause' : 'Play playlist'}
          </button>
          <button className="btn btn-outline btn-block" onClick={shuffleAll} disabled={playlist.tracks.length === 0}>
            Shuffle play
          </button>
          <button className="btn btn-outline btn-block" onClick={toggleReorder} disabled={playlist.tracks.length < 2} aria-pressed={reordering}>
            {reordering ? 'Done reordering' : 'Reorder tracks'}
          </button>
          <SavePlaylistOfflineButton tracks={playlist.tracks} />
          <ForkButton name={playlist.name} tracks={playlist.tracks} />
        </div>
        <div className="playlist-links">
          {playlist.visibility === 'public' && playlist.slug ? (
            <>
              <button className="linkish" onClick={() => { void navigator.clipboard?.writeText(`https://jac-os.pages.dev/playlist/${playlist.slug}`); toast('Public link copied.'); }}>
                Copy public link
              </button>
              <a className="linkish" href={`/playlist/${encodeURIComponent(playlistSlug(playlist))}/raw`}>Raw text</a>
              <button className="linkish" onClick={() => {
                setMakingPrivate(true);
                void markPlaylistPrivate(playlist.id).then(() => {
                  setMakingPrivate(false);
                  toast('Playlist is private again — the link no longer works.');
                });
              }} disabled={makingPrivate}>
                {makingPrivate ? 'Making private…' : 'Make private'}
              </button>
            </>
          ) : (
            <button className="linkish" onClick={() => setPublishOpen(true)}>Make public…</button>
          )}
          <button className={`linkish${confirmingDelete ? ' danger-linkish' : ''}`} onClick={remove}>
            {confirmingDelete ? 'Really delete this playlist?' : 'Delete playlist'}
          </button>
        </div>
      </aside>

      </div>

      {/* tracklist */}
      <section className="playlist-main" aria-label="Tracklist">
        {reordering && (
          <>
            <p className="reorder-hint" role="note">
              <span className="reorder-hint-desktop">
                Drag a track by its handle, or focus the handle and press <kbd>↑</kbd> / <kbd>↓</kbd> (<kbd>Home</kbd> /{' '}
                <kbd>End</kbd> jump to the ends).
              </span>
              <span className="reorder-hint-mobile">Tap the up or down arrow beside a track to move it one place.</span>
              {playlist.visibility === 'public' ? ' The public link updates when the save finishes.' : ''}
            </p>
            <div className="reorder-mobile-bar">
              <span>{playlist.visibility === 'public' ? 'Changes save to the shared playlist.' : 'Changes save as you move tracks.'}</span>
              <button type="button" className="btn btn-outline" onClick={() => setReordering(false)}>Done</button>
            </div>
            {playlist.visibility === 'public' && (
              <div className={`reorder-public-status is-${publicOrderState}`} role="status" aria-live="polite">
                <span>
                  {publicOrderState === 'saving' ? 'Updating the shared playlist…' :
                    publicOrderState === 'saved' ? 'The shared playlist order is up to date.' :
                      publicOrderState === 'error' ? 'Saved here, but the public link did not update.' :
                        'The public playlist is updated after each move.'}
                </span>
                {publicOrderState === 'error' && (
                  <button type="button" className="linkish reorder-sync-retry" onClick={() => queuePublicOrderSync(playlist.id)}>
                    Retry
                  </button>
                )}
              </div>
            )}
          </>
        )}
        {!reordering && playlist.visibility === 'public' && publicOrderState !== 'idle' && (
          <div className={`reorder-public-status is-${publicOrderState}`} role="status" aria-live="polite">
            <span>
              {publicOrderState === 'saving' ? 'Updating the shared playlist…' :
                publicOrderState === 'saved' ? 'The shared playlist order is up to date.' :
                  'Saved here, but the public link did not update.'}
            </span>
            {publicOrderState === 'error' && (
              <button type="button" className="linkish reorder-sync-retry" onClick={() => queuePublicOrderSync(playlist.id)}>
                Retry
              </button>
            )}
          </div>
        )}
        {(draft ?? playlist.tracks).map((track, i) => (
          <TrackRow
            key={track.id}
            track={track}
            index={i}
            queueTracks={draft ?? playlist.tracks}
            source={sourceInfo as { type: 'local'; id: number; title: string }}
            onRemove={() => {
              removeTrackFromLocalPlaylist(playlist.id, track.id);
              toast('Removed from the playlist.');
            }}
            reorder={
              reordering
                ? {
                    dragging: dragFrom === i,
                    dropTarget: dragFrom !== null && dragOver === i && dragOver !== dragFrom,
                    onPointerDown: startDrag(i),
                    onKeyDown: onHandleKeyDown(i),
                    onMoveUp: () => move(i, i - 1),
                    onMoveDown: () => move(i, i + 1),
                  }
                : undefined
            }
          />
        ))}
        <p className="sr-only" aria-live="polite">{announcement}</p>
        {playlist.tracks.length === 0 && (
          <div className="empty-panel">
            <h2>Empty playlist</h2>
            <p>Press the add button (＋) on any track anywhere in JACos to put it here.</p>
          </div>
        )}
        {playlist.visibility === 'public' && playlist.slug ? (
          <p className="list-note">Public at <strong>/playlist/{playlist.slug}</strong> — anyone with the link can listen. Tracks stream from SoundCloud&rsquo;s CDN.</p>
        ) : (
          <p className="list-note">
            {currentUsername()
              ? `Private playlist — saved to @${currentUsername()}'s account.`
              : 'Private playlist — temporary session data; it disappears when you reload.'}{' '}
            Make it public to share the playlist and its order with everyone. Tracks stream from SoundCloud&rsquo;s CDN.
          </p>
        )}
      </section>
      <CreatePlaylistModal open={publishOpen} onClose={() => setPublishOpen(false)} publishOf={playlist} onCreated={() => setTick((t) => t + 1)} />
    </div>
  );
}


