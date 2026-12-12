import { useEffect, useState } from 'react';
import { artwork, avatar, type SCTrack } from '../lib/soundcloud';
import { fmtFullCount, fmtDuration } from '../lib/format';
import { usePlayer } from '../state/PlayerContext';
import { useDocumentTitle } from '../lib/router';
import { toast } from '../lib/toast';
import { isTrackLiked, toggleLikedTrack } from '../lib/localLibrary';
import TrackMenu from '../components/TrackMenu';
import AddToPlaylistButton from '../components/AddToPlaylistButton';
import UnblockedVersions from '../components/UnblockedVersions';
import { getSong, songToTrack, type JacosSong } from '../lib/jacosSongs';
import TrackPage from './TrackPage';

/**
 * One JACo's song: `/<username>/<song>`.
 *
 * Deliberately the same page as a SoundCloud track (`/soundcloud/<artist>/<track>`)
 * — same layout, same buttons, same player — because to the listener there is no
 * difference: it plays, it can be liked, queued and put in a playlist.
 */
export default function JacosSongPage({ username, slug }: { username: string; slug: string }) {
  const [song, setSong] = useState<JacosSong | null>(null);
  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState(false);
  const [liked, setLiked] = useState(false);
  const { playQueue, toggle, current, status } = usePlayer();

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setMissing(false);
    void getSong(username, slug).then((found) => {
      if (cancelled) return;
      setSong(found);
      setMissing(!found);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [username, slug]);

  const track: SCTrack | null = song ? songToTrack(song) : null;

  useEffect(() => {
    if (track) setLiked(isTrackLiked(track.id));
  }, [track?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useDocumentTitle(song ? song.title : null);

  const isCurrent = !!track && current?.id === track.id;
  const playing = isCurrent && status === 'playing';
  const loadingThis = isCurrent && status === 'loading';

  const onPlay = () => {
    if (!track) return;
    if (isCurrent) {
      toggle();
      return;
    }
    playQueue([track], 0, { type: 'single', id: track.id, title: track.title });
  };

  const onLike = () => {
    if (!track) return;
    const now = toggleLikedTrack(track);
    setLiked(isTrackLiked(track.id));
    toast(now ? 'Added to your likes.' : 'Removed from your likes.');
  };

  if (loading) {
    return (
      <div className="page container track-page" aria-busy="true">
        <div className="track-page-art skel" />
        <div className="track-page-info">
          <div className="skel skel-line" style={{ width: '60%', height: 26 }} />
          <div className="skel skel-line" style={{ width: '30%' }} />
        </div>
      </div>
    );
  }

  if (missing || !song || !track) {
    // Not one of ours. Old SoundCloud track links look exactly like this, so try
    // the SoundCloud page before saying there is nothing here.
    return <div className="page container"><SoundcloudFallback username={username} slug={slug} /></div>;
  }

  const art = artwork(song.artwork_url, 't500x500');

  return (
    <div className="page container track-page">
      <div className="track-page-art">
        {art ? <img src={art} alt="" /> : <span className="track-page-art-fallback" aria-hidden="true">♪</span>}
        <button className="track-page-play" onClick={onPlay} aria-label={playing ? 'Pause' : `Play ${song.title}`}>
          {loadingThis ? (
            <span className="card-play-spinner" aria-hidden="true" />
          ) : playing ? (
            <svg viewBox="0 0 24 24" width="38" height="38" fill="#fff" aria-hidden="true"><rect x="7" y="5.5" width="3.8" height="13" rx="1" /><rect x="13.2" y="5.5" width="3.8" height="13" rx="1" /></svg>
          ) : (
            <svg viewBox="0 0 24 24" width="38" height="38" fill="#fff" aria-hidden="true"><path d="M9 6.4v11.2a.85.85 0 0 0 1.3.72l8.9-5.6a.85.85 0 0 0 0-1.44l-8.9-5.6A.85.85 0 0 0 9 6.4Z" /></svg>
          )}
        </button>
      </div>

      <div className="track-page-info">
        <p className="track-page-artist">
          <a href={`/${encodeURIComponent(song.username)}`}>
            <span className="artist-badge artist-badge-jacos" aria-hidden="true">[\]</span>
            {song.username}
          </a>
        </p>
        <h1 className="track-page-title">{song.title}</h1>
        <p className="track-page-meta">
          {fmtDuration(song.duration_ms)}
          {typeof song.plays === 'number' && <> · {fmtFullCount(song.plays)} plays</>}
          {' · '}
          <span className="jacos-tag">JACo’s song</span>
        </p>
        {song.description && <p className="track-page-desc">{song.description}</p>}

        <div className="track-page-actions">
          <button className={`btn btn-orange-solid btn-sm${liked ? ' is-liked' : ''}`} onClick={onLike}>
            {liked ? '♥ Liked' : '♡ Like'}
          </button>
          <AddToPlaylistButton track={track} />
          <a className="btn btn-outline btn-sm" href={`/${encodeURIComponent(song.username)}`}>
            Uploader profile
          </a>
          <TrackMenu track={track} size="bar" />
        </div>

        <p className="track-page-url">
          <code>/{song.username}/{song.slug}</code>
        </p>

        {/* a JACo's song can itself stand in for a blocked SoundCloud song */}
        <UnblockedVersions title={song.title} artist={song.username} trackId={null} />
      </div>
    </div>
  );
}


/**
 * The bridge for `/artist/track` links that were always SoundCloud tracks.
 * If SoundCloud knows it, show its page; otherwise say so plainly.
 */
function SoundcloudFallback({ username, slug }: { username: string; slug: string }) {
  const [state, setState] = useState<'loading' | 'found' | 'missing'>('loading');
  useEffect(() => {
    let alive = true;
    void import('../lib/soundcloud')
      .then((sc) => sc.resolveUrl(`https://soundcloud.com/${username}/${slug}`))
      .then((target) => {
        if (alive) setState(target.kind === 'track' ? 'found' : 'missing');
      })
      .catch(() => {
        if (alive) setState('missing');
      });
    return () => {
      alive = false;
    };
  }, [username, slug]);

  if (state === 'loading') {
    return (
      <div className="track-page" aria-busy="true">
        <div className="track-page-art skel" />
        <div className="track-page-info">
          <div className="skel skel-line" style={{ width: '50%', height: 24 }} />
        </div>
      </div>
    );
  }
  if (state === 'found') {
    return <TrackPage permalink={username} trackSlug={slug} />;
  }
  return (
    <div className="empty-state">
      <h2>No song here</h2>
      <p>
        <code>/{username}/{slug}</code> is not one of JACo’s songs, and SoundCloud does not know it either. It may still
        be waiting for review.
      </p>
      <a className="btn btn-outline" href={`/${encodeURIComponent(username)}`}>See {username}’s profile</a>
    </div>
  );
}
