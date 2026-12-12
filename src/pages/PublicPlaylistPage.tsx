import { useCallback, useEffect, useMemo, useState } from 'react';
import { getPublicPlaylist, type PublicPlaylist } from '../lib/publicPlaylists';
import { getTracksByIds, type SCTrack } from '../lib/soundcloud';
import { usePlayer } from '../state/PlayerContext';
import { navigate } from '../lib/router';
import ForkButton from '../components/ForkButton';
import PlaylistHeader from '../components/playlists/PlaylistHeader';
import PlaylistTrackList from '../components/playlists/PlaylistTrackList';
import { toast } from '../lib/toast';
import { hashPlaylistId } from '../lib/localLibrary';

/**
 * A public JACo's playlist — jac-os.pages.dev/<slug>. Anyone with the link
 * can listen. Snapshot hosted in JACo's Supabase project; no account needed.
 * If the slug doesn't exist, we bounce to the SoundCloud resolver so bare
 * URLs like /bfrend keep working.
 */
export default function PublicPlaylistPage({ slug, initial }: { slug: string; initial?: PublicPlaylist }) {
  const [state, setState] = useState<
    | { status: 'loading' }
    | { status: 'missing' }
    | { status: 'upstream-error'; playlist: PublicPlaylist; snapshotCount: number }
    | { status: 'ready'; playlist: PublicPlaylist; tracks: SCTrack[] }
  >({ status: 'loading' });
  const { playQueue, toggle, status, source, current, shuffle, toggleShuffle } = usePlayer();

  useEffect(() => {
    let alive = true;
    (async () => {
      setState({ status: 'loading' });
      const playlist = initial ?? (await getPublicPlaylist(slug));
      if (!alive) return;
      if (!playlist) {
        setState({ status: 'missing' });
        return;
      }
      const ids = playlist.tracks.map((t) => t.id);
      const hydrated = await getTracksByIds(ids);
      if (!alive) return;
      const byId = new Map(hydrated.map((t) => [t.id, t]));
      // keep snapshot order; drop anything SoundCloud no longer serves
      const tracks = ids.map((id) => byId.get(id)).filter((t): t is SCTrack => !!t);
      if (ids.length > 0 && tracks.length === 0) {
        setState({ status: 'upstream-error', playlist, snapshotCount: ids.length });
        return;
      }
      setState({ status: 'ready', playlist, tracks });
    })();
    return () => {
      alive = false;
    };
    // `initial` only ever arrives with the same slug; it is not a dependency
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug]);

  const sourceId = hashPlaylistId(`public:${slug}`);
  const isThisList = source?.type === 'local' && source.id === sourceId;
  const isPlaying = isThisList && status === 'playing';
  const isLoading = isThisList && status === 'loading';
  const sourceInfo = useMemo(() => ({ type: 'local' as const, id: sourceId, title: state.status === 'ready' ? state.playlist.name : 'Public playlist' }), [sourceId, state]);

  const playAll = useCallback(() => {
    if (state.status !== 'ready' || state.tracks.length === 0) return;
    if (isThisList) return toggle();
    playQueue(state.tracks, 0, sourceInfo);
  }, [state, isThisList, toggle, playQueue, sourceInfo]);

  const shuffleAll = useCallback(() => {
    if (state.status !== 'ready' || state.tracks.length === 0) return;
    if (!shuffle) toggleShuffle();
    const start = Math.floor(Math.random() * state.tracks.length);
    playQueue(state.tracks, start, sourceInfo);
  }, [state, shuffle, toggleShuffle, playQueue, sourceInfo]);

  if (state.status === 'loading') {
    return (
      <div className="page container pl-one" aria-busy="true">
        <div className="pl-head">
          <div className="pl-head-art">
            <div className="skel" style={{ width: '100%', aspectRatio: '1' }} />
          </div>
          <div className="pl-head-body">
            <div className="skel" style={{ width: 120, height: 12 }} />
            <div className="skel" style={{ width: '60%', height: 30, marginTop: 12 }} />
            <div className="skel" style={{ width: 200, height: 12, marginTop: 12 }} />
          </div>
        </div>
        <div className="pl-body">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="skel" style={{ width: '100%', height: 52, marginBottom: 6 }} />
          ))}
        </div>
      </div>
    );
  }

  if (state.status === 'upstream-error') {
    return (
      <div className="page container">
        <div className="empty-panel" style={{ marginTop: 48 }}>
          <h2>SoundCloud isn&rsquo;t answering</h2>
          <p>This playlist has {state.snapshotCount} tracks on the public link, but SoundCloud couldn&rsquo;t serve them right now. Try again in a moment.</p>
          <button className="btn btn-orange-solid btn-sm" onClick={() => window.location.reload()}>Retry</button>
        </div>
      </div>
    );
  }

  if (state.status === 'missing') {
    return (
      <div className="page container">
        <div className="empty-panel" style={{ marginTop: 48 }}>
          <h2>No playlist at “{slug}”</h2>
          <p>
            It may have been made private, or it belongs to someone else’s account. Nothing is broken — there is
            simply no playlist here.
          </p>
          <div className="empty-actions">
            <a className="btn btn-orange-solid btn-sm" href="/playlists">Your playlists</a>
            <a className="btn btn-outline btn-sm" href={`/soundcloud/${encodeURIComponent(slug)}`}>
              Look for “{slug}” on SoundCloud
            </a>
          </div>
        </div>
      </div>
    );
  }

  const { playlist, tracks } = state;
  const shareUrl = `https://jac-os.pages.dev/playlist/${playlist.slug}`;

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      toast('Link copied.');
    } catch {
      toast('Could not copy to clipboard.');
    }
  };

  const playOne = (track: SCTrack, index: number) => {
    if (current?.id === track.id) {
      toggle();
      return;
    }
    playQueue(tracks, index, sourceInfo);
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
        tracks={tracks}
        isPlaying={isPlaying}
        isLoading={isLoading}
        publicSlug={playlist.slug}
        onPlay={playAll}
        onShuffle={shuffleAll}
      >
        <button type="button" className="pl-btn pl-btn-ghost" onClick={() => void copyLink()}>
          Copy link
        </button>
      </PlaylistHeader>

      <section className="pl-body" aria-label="Songs">
        <PlaylistTrackList tracks={tracks} currentId={current?.id} playing={isPlaying} onPlay={playOne} />
        <p className="pl-total">
          Anyone with the link can listen. Songs stream from SoundCloud’s CDN. “Fork” makes your own private copy.
        </p>
      </section>

      <section className="pl-side" aria-label="Playlist actions">
        <h2 className="pl-side-title">This list</h2>
        <p className="pl-side-note">
          Published at <strong>/playlist/{playlist.slug}</strong>. It updates when the owner edits it.
        </p>
        <div className="pl-side-actions is-column">
          <button type="button" className="pl-btn pl-btn-ghost" onClick={() => void copyLink()}>
            Copy link
          </button>
          <ForkButton name={playlist.name} tracks={tracks} className="pl-btn pl-btn-ghost" />
        </div>
      </section>
    </div>
  );
}
