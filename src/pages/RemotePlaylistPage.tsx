import { useEffect, useState } from 'react';
import { getPublicPlaylist, type PublicPlaylist } from '../lib/publicPlaylists';
import { getTracksByIds, artwork, type SCTrack } from '../lib/soundcloud';
import { fmtTotalDuration } from '../lib/format';
import { usePlayer } from '../state/PlayerContext';
import { jacosProfilePath, useDocumentTitle } from '../lib/router';
import TrackRow from '../components/TrackRow';
import Artwork from '../components/Artwork';
import SavePlaylistOfflineButton from '../components/SavePlaylistOfflineButton';
import { toast } from '../lib/toast';
import { hashPlaylistId } from '../lib/localLibrary';
import { publicUrl } from '../lib/urls';

/**
 * `/playlist/<slug>` where the playlist is **not on this device**: a link
 * someone sent you.
 *
 * It loads the published snapshot, hydrates it, and plays or forks it — no
 * account needed, and no address rewriting, so the link in the bar is the link
 * that was shared. If the snapshot is gone (made private again), this says so
 * plainly and offers the useful next step instead of a crash or a redirect.
 */
export default function RemotePlaylistPage({ slug }: { slug: string }) {
  const [state, setState] = useState<
    | { kind: 'loading' }
    | { kind: 'missing' }
    | { kind: 'ready'; playlist: PublicPlaylist; tracks: SCTrack[] }
  >({ kind: 'loading' });
  const { playQueue, toggle, status, source } = usePlayer();
  const title = state.kind === 'ready' ? state.playlist.name : slug;
  useDocumentTitle(title);

  useEffect(() => {
    let alive = true;
    setState({ kind: 'loading' });
    (async () => {
      const playlist = await getPublicPlaylist(slug).catch(() => null);
      if (!alive) return;
      if (!playlist) {
        setState({ kind: 'missing' });
        return;
      }
      const ids = playlist.tracks.map((t) => t.id).filter((id) => id > 0);
      const hydrated = ids.length ? await getTracksByIds(ids).catch(() => []) : [];
      if (!alive) return;
      const byId = new Map(hydrated.map((t) => [t.id, t]));
      // keep the snapshot order; fall back to the snapshot's own metadata for
      // tracks SoundCloud did not answer for, so the page is never empty
      const tracks: SCTrack[] = playlist.tracks.map(
        (t) =>
          byId.get(t.id) ?? {
            id: t.id,
            title: t.title,
            duration: t.duration,
            artwork_url: t.artwork_url,
            permalink_url: t.permalink_url ?? undefined,
            user: { id: 0, username: t.username, permalink: t.user_permalink ?? '', avatar_url: null } as SCTrack['user'],
          },
      );
      setState({ kind: 'ready', playlist, tracks });
    })();
    return () => {
      alive = false;
    };
  }, [slug]);

  if (state.kind === 'loading') {
    return (
      <div className="page container playlist-layout" aria-busy="true">
        <div className="playlist-side">
          <div className="skel" style={{ width: '100%', aspectRatio: '1', borderRadius: 4 }} />
          <div className="skel" style={{ width: '70%', height: 22, marginTop: 16 }} />
        </div>
        <div className="playlist-main">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="track-row">
              <div className="skel" style={{ width: '90%', height: 40 }} />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (state.kind === 'missing') {
    return (
      <div className="page container">
        <div className="empty-panel" style={{ marginTop: 40 }}>
          <p className="page-eyebrow">/playlist/{slug}</p>
          <h2>There’s no playlist at “{slug}”</h2>
          <p>
            This link doesn’t point at a playlist on this device, and no published playlist has that name. It may have
            been made private again — but the URL itself is fine, so refreshing will keep showing this same page.
          </p>
          <div className="empty-actions">
            <a className="btn btn-orange-solid btn-sm" href="/playlists">Your playlists</a>
            <a className="btn btn-outline btn-sm" href={jacosProfilePath(slug)}>
              Is there a profile called “{slug}”?
            </a>
          </div>
          <p className="list-note">
            Have the raw text for it? <a href="/playlists">New playlist → Dev mode</a> rebuilds it exactly, on any device.
          </p>
        </div>
      </div>
    );
  }

  const { playlist, tracks } = state;
  const total = tracks.reduce((sum, t) => sum + (t.duration || 0), 0);
  const sourceId = hashPlaylistId(`public:${slug}`);
  const isThisList = source?.type === 'local' && source.id === sourceId;
  const isPlaying = isThisList && status === 'playing';
  const sourceInfo = { type: 'local' as const, id: sourceId, title: playlist.name };

  const playAll = () => {
    if (tracks.length === 0) return;
    if (isThisList) {
      toggle();
      return;
    }
    playQueue(tracks, 0, sourceInfo);
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(publicUrl(`/playlist/${encodeURIComponent(slug)}`));
      toast('Link copied.');
    } catch {
      toast('Could not copy to clipboard.');
    }
  };

  return (
    <div className="page container playlist-layout">
      <aside className="playlist-side">
        <div className="playlist-art">
          <Artwork src={artwork(tracks[0]?.artwork_url, 't500x500')} title={playlist.name} fluid />
          <button className="playlist-art-play" onClick={playAll} aria-label={isPlaying ? 'Pause' : 'Play playlist'} disabled={tracks.length === 0}>
            {isPlaying ? (
              <svg viewBox="0 0 24 24" width="34" height="34" fill="#fff" aria-hidden="true"><rect x="7" y="5.5" width="3.8" height="13" rx="1" /><rect x="13.2" y="5.5" width="3.8" height="13" rx="1" /></svg>
            ) : (
              <svg viewBox="0 0 24 24" width="34" height="34" fill="#fff" aria-hidden="true"><path d="M9 6.4v11.2a.85.85 0 0 0 1.3.72l8.9-5.6a.85.85 0 0 0 0-1.44l-8.9-5.6A.85.85 0 0 0 9 6.4Z" /></svg>
            )}
          </button>
        </div>

        <h1 className="playlist-title">{playlist.name}</h1>
        <div className="playlist-stats">
          <span className="public-chip">Shared playlist</span>
          <span className="dot-sep" aria-hidden="true" />
          <span>{tracks.length} track{tracks.length === 1 ? '' : 's'}</span>
          <span className="dot-sep" aria-hidden="true" />
          <span>{fmtTotalDuration(total)}</span>
        </div>

        <div className="playlist-cta">
          <button className="btn btn-orange-solid btn-block" onClick={playAll} disabled={tracks.length === 0}>
            {isPlaying ? 'Pause' : 'Play playlist'}
          </button>
          <SavePlaylistOfflineButton tracks={tracks} />
        </div>
        <div className="playlist-links">
          <button className="linkish" onClick={() => void copy()}>Copy link</button>
          <a className="linkish" href={`/playlist/${encodeURIComponent(slug)}/raw`}>Raw text</a>
          <a className="linkish" href="/playlists">Make your own</a>
        </div>
      </aside>

      <section className="playlist-main" aria-label="Tracklist">
        {tracks.map((track, i) => (
          <TrackRow key={`${track.id}-${i}`} track={track} index={i} queueTracks={tracks} source={sourceInfo} />
        ))}
        {tracks.length === 0 && (
          <div className="empty-panel">
            <h2>This playlist is empty</h2>
            <p>Nothing has been added to it yet.</p>
          </div>
        )}
        <p className="list-note">
          Shared playlist — anyone with the link can listen. Tracks stream from SoundCloud’s CDN; this page keeps the
          link as it was shared, so a refresh always lands here.
        </p>
      </section>
    </div>
  );
}
