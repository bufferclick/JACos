import { useCallback, useEffect, useMemo, useState } from 'react';
import { getProfilePlaylist, type ProfilePlaylist, type ProfilePlaylistTrack } from '../lib/supabase';
import { getTracksByIds, artwork, type SCTrack } from '../lib/soundcloud';
import { currentUsername } from '../lib/account';
import { getLocalPlaylist, hashPlaylistId, onLocalLibraryChange } from '../lib/localLibrary';
import { fmtTotalDuration } from '../lib/format';
import { usePlayer } from '../state/PlayerContext';
import TrackRow from '../components/TrackRow';
import SavePlaylistOfflineButton from '../components/SavePlaylistOfflineButton';
import Artwork from '../components/Artwork';
import ForkButton from '../components/ForkButton';
import LocalPlaylistPage from './LocalPlaylistPage';
import { toast } from '../lib/toast';
import { publicUrl } from '../lib/urls';
import { jacosProfilePath } from '../lib/router';

type LoadState =
  | { status: 'loading' }
  | { status: 'missing' }
  | { status: 'ready'; playlist: ProfilePlaylist; tracks: SCTrack[] };

function snapshotTrack(track: ProfilePlaylistTrack): SCTrack {
  const user = track.username
    ? {
        id: 0,
        permalink: track.user_permalink ?? '',
        permalink_url: track.user_permalink ? `https://soundcloud.com/${track.user_permalink}` : '',
        username: track.username,
        avatar_url: null,
      }
    : undefined;
  return {
    id: track.id,
    title: track.title,
    duration: track.duration,
    artwork_url: track.artwork_url,
    permalink_url: track.permalink_url ?? undefined,
    permalink: track.permalink ?? undefined,
    ...(user ? { user } : {}),
  };
}

/** A read-only profile playlist. The owner still gets the editable local page. */
export default function ProfilePlaylistPage({ username, id }: { username: string; id: string }) {
  const [libraryTick, setLibraryTick] = useState(0);
  const [retryTick, setRetryTick] = useState(0);
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const { playQueue, toggle, status: playerStatus, source } = usePlayer();
  const owner = currentUsername() === username.toLowerCase();
  const local = useMemo(() => getLocalPlaylist(id), [id, libraryTick]);

  useEffect(() => onLocalLibraryChange(() => setLibraryTick((tick) => tick + 1)), []);

  useEffect(() => {
    if (owner && local) return;
    let alive = true;
    setState({ status: 'loading' });
    void (async () => {
      const playlist = await getProfilePlaylist(username, id);
      if (!alive) return;
      if (!playlist) {
        setState({ status: 'missing' });
        return;
      }
      const ids = playlist.tracks.map((track) => track.id).filter((trackId) => Number.isFinite(trackId));
      const hydrated = await getTracksByIds(ids).catch(() => [] as SCTrack[]);
      if (!alive) return;
      const byId = new Map(hydrated.map((track) => [track.id, track]));
      const tracks = playlist.tracks.map((snapshot) => {
        const full = byId.get(snapshot.id);
        if (!full) return snapshotTrack(snapshot);
        return {
          ...full,
          title: full.title || snapshot.title,
          duration: full.duration || snapshot.duration,
          artwork_url: full.artwork_url ?? snapshot.artwork_url,
          permalink_url: full.permalink_url ?? snapshot.permalink_url ?? undefined,
          permalink: full.permalink ?? snapshot.permalink ?? undefined,
        };
      });
      setState({ status: 'ready', playlist, tracks });
    })();
    return () => {
      alive = false;
    };
  }, [username, id, owner, local, retryTick]);

  const playlist = state.status === 'ready' ? state.playlist : null;
  const tracks = state.status === 'ready' ? state.tracks : [];
  const sourceId = hashPlaylistId(`profile:${username.toLowerCase()}:${id}`);
  const isThisList = source?.type === 'local' && source.id === sourceId;
  const isPlaying = isThisList && playerStatus === 'playing';
  const isLoading = isThisList && playerStatus === 'loading';
  const sourceInfo = useMemo(
    () => ({ type: 'local' as const, id: sourceId, title: playlist?.name ?? 'Profile playlist' }),
    [sourceId, playlist?.name],
  );

  const playAll = useCallback(() => {
    if (!playlist || tracks.length === 0) return;
    if (isThisList) {
      toggle();
      return;
    }
    playQueue(tracks, 0, sourceInfo);
  }, [playlist, tracks, isThisList, toggle, playQueue, sourceInfo]);

  const shuffleAll = useCallback(() => {
    if (!playlist || tracks.length === 0) return;
    playQueue(tracks, Math.floor(Math.random() * tracks.length), sourceInfo, { shuffle: true });
  }, [playlist, tracks, playQueue, sourceInfo]);

  if (owner && local) return <LocalPlaylistPage key={local.id} id={local.id} />;

  if (state.status === 'loading') {
    return (
      <div className="page container playlist-layout" aria-busy="true">
        <div className="playlist-side">
          <div className="skel" style={{ width: '100%', aspectRatio: '1', borderRadius: 8 }} />
          <div className="skel" style={{ width: '72%', height: 24, marginTop: 16 }} />
        </div>
        <div className="playlist-main">
          {Array.from({ length: 7 }).map((_, i) => (
            <div key={i} className="track-row"><div className="skel" style={{ width: '90%', height: 40 }} /></div>
          ))}
        </div>
      </div>
    );
  }

  if (state.status === 'missing' || !playlist) {
    return (
      <div className="page container">
        <div className="empty-panel" style={{ marginTop: 48 }}>
          <h2>This playlist isn’t available</h2>
          <p>The owner may have hidden their playlists, the playlist may have been removed, or the connection may have failed.</p>
          <div className="playlist-cta">
            <button className="btn btn-outline btn-sm" onClick={() => setRetryTick((tick) => tick + 1)}>Try again</button>
            <a className="btn btn-ghost btn-sm" href={jacosProfilePath(username)}>Back to @{username}’s profile</a>
          </div>
        </div>
      </div>
    );
  }

  const total = tracks.reduce((sum, track) => sum + (track.duration || 0), 0);
  const cover = artwork(playlist.artwork_url, 't500x500');
  const playlistUrl = publicUrl(`/playlist/@${encodeURIComponent(username)}/${encodeURIComponent(id)}`);
  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(playlistUrl);
      toast('Playlist link copied.');
    } catch {
      toast(playlistUrl);
    }
  };

  return (
    <div className="page container playlist-page">
      <div className="playlist-front">
        <aside className="playlist-side">
          <div className="playlist-art">
            <Artwork src={cover} title={playlist.name} fluid />
            <button className="playlist-art-play" onClick={playAll} aria-label={isPlaying ? 'Pause' : 'Play playlist'} disabled={tracks.length === 0}>
              {isLoading ? (
                <span className="card-play-spinner" aria-hidden="true" />
              ) : isPlaying ? (
                <svg viewBox="0 0 24 24" width="34" height="34" fill="#fff" aria-hidden="true"><rect x="7" y="5.5" width="3.8" height="13" rx="1"/><rect x="13.2" y="5.5" width="3.8" height="13" rx="1"/></svg>
              ) : (
                <svg viewBox="0 0 24 24" width="34" height="34" fill="#fff" aria-hidden="true"><path d="M9 6.4v11.2a.85.85 0 0 0 1.3.72l8.9-5.6a.85.85 0 0 0 0-1.44l-8.9-5.6A.85.85 0 0 0 9 6.4Z"/></svg>
              )}
            </button>
          </div>
          <h1 className="playlist-title">{playlist.name}</h1>
          <div className="playlist-stats">
            <span>From <a href={jacosProfilePath(username)}>@{username}</a></span>
            <span className="dot-sep" aria-hidden="true" />
            <span>{tracks.length} track{tracks.length === 1 ? '' : 's'}</span>
            <span className="dot-sep" aria-hidden="true" />
            <span>{fmtTotalDuration(total)}</span>
          </div>
          <div className="playlist-cta">
            <button className="btn btn-orange-solid btn-block" onClick={playAll} disabled={tracks.length === 0}>
              {isLoading ? 'Loading…' : isPlaying ? 'Pause' : 'Play playlist'}
            </button>
            <button className="btn btn-outline btn-block" onClick={shuffleAll} disabled={tracks.length === 0}>
              Shuffle play
            </button>
            <SavePlaylistOfflineButton tracks={tracks} />
            <ForkButton name={playlist.name} tracks={tracks} />
          </div>
          <div className="playlist-links">
            <button className="linkish" onClick={() => void copyLink()}>Copy link</button>
          </div>
        </aside>
      </div>
      <section className="playlist-main" aria-label="Tracklist">
        {tracks.map((track, index) => (
          <TrackRow key={`${track.id}-${index}`} track={track} index={index} queueTracks={tracks} source={sourceInfo} />
        ))}
        {tracks.length === 0 && (
          <div className="empty-panel">
            <h2>This playlist is empty</h2>
            <p>Nothing has been added to it yet.</p>
          </div>
        )}
        <p className="list-note">Shown because @{username} has left Playlists visible on their profile. Audio still streams from SoundCloud.</p>
      </section>
    </div>
  );
}
