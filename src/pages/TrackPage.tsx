import { useEffect, useState } from 'react';
import { resolveUrl, artwork, avatar, getTrackById, type SCTrack } from '../lib/soundcloud';
import { fmtFullCount, fmtCount, fmtDuration } from '../lib/format';
import { usePlayer } from '../state/PlayerContext';
import { useDocumentTitle, soundcloudArtistPath, soundcloudTrackPath } from '../lib/router';
import { describeFailure } from '../lib/failures';
import ErrorPanel from '../components/ErrorPanel';
import TrackMenu from '../components/TrackMenu';
import AddToPlaylistButton from '../components/AddToPlaylistButton';
import { toast } from '../lib/toast';
import { isTrackLiked, toggleLikedTrack } from '../lib/localLibrary';
import { getUnblockedVersions, getUnblockState, songToTrack, soundcloudPageFor, type UnblockState } from '../lib/jacosSongs';
import BlockedPrompt from '../components/BlockedPrompt';

/**
 * One track at its own URL — `/soundcloud/<artist>/<track>`, like SoundCloud.
 * Artwork, waveform-free play button, counts, artist link and the same actions
 * as the row menu, so a shared link lands somewhere real and playable.
 */
export default function TrackPage({ permalink, trackSlug }: { permalink: string; trackSlug: string }) {
  const [track, setTrack] = useState<SCTrack | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [liked, setLiked] = useState(false);
  /**
   * The uploaded copy standing in for a song SoundCloud will not serve.
   *
   * `/soundcloud/buffer/in-the-pool` is not a dead end when somebody has
   * unblocked it: the page finds the copy, states it, and offers a play button
   * that plays exactly that — the same behaviour as pressing play anywhere else.
   */
  const [copy, setCopy] = useState<ReturnType<typeof songToTrack> | null>(null);
  const { playQueue, toggle, current, status } = usePlayer();

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      // /resolve is the only route that turns a permalink into a track.
      const found = await resolveUrl(`https://soundcloud.com/${permalink}/${trackSlug}`);
      if (found.kind !== 'track') {
        // Some artists rename slugs; try a numeric id (old links) and give up cleanly.
        const asId = Number(trackSlug);
        if (Number.isFinite(asId) && asId > 0) {
          setTrack(await getTrackById(asId));
          return;
        }
        throw new Error('That URL is not a track.');
      }
      setTrack(found.track);
    } catch (err) {
      const failure = describeFailure(err, { what: 'track', permalink: `${permalink}/${trackSlug}` });
      setError(failure.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [permalink, trackSlug]);

  useEffect(() => {
    if (track) setLiked(isTrackLiked(track.id));
  }, [track]);

  useEffect(() => {
    let alive = true;
    setCopy(null);
    if (!track) return;
    void getUnblockedVersions(track.id, track.title, track.user?.username ?? '').then((rows) => {
      if (alive && rows[0]) setCopy(songToTrack(rows[0]));
    });
    return () => {
      alive = false;
    };
  }, [track]);

  // a blocked song is not a dead end: it is either being hunted or can be asked for
  useEffect(() => {
    let alive = true;
    setState(null);
    if (!track) return;
    void getUnblockState({
      id: track.id,
      title: track.title,
      artist: track.user?.username ?? null,
      link: soundcloudPageFor(track),
    }).then((s) => {
      if (alive) setState(s);
    });
    return () => {
      alive = false;
    };
  }, [track?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useDocumentTitle(track ? track.title : null);

  /**
   * Should this page offer to ask for an unblock?
   *
   * Only when the song genuinely cannot play: SoundCloud says it has no stream
   * (or refuses it) *and* the player failed on it *and* nobody uploaded a copy.
   * A copy would have been played automatically, so reaching here means asking
   * is the only thing left.
   */
  const { failedTrack } = usePlayer();
  /** is somebody (maybe you) already on this one? */
  const [state, setState] = useState<UnblockState | null>(null);
  const [askOpen, setAskOpen] = useState(false);
  const blockedHard =
    !!track && !copy && failedTrack?.id === track.id && (track.streamable === false || track.policy === 'BLOCK');
  const offerRequest = blockedHard || (!!track && !copy && failedTrack?.id === track.id && status === 'error');

  const isCurrent = !!track && current?.id === track.id;
  const playing = isCurrent && status === 'playing';
  const loadingThis = isCurrent && status === 'loading';
  const art = artwork(track?.artwork_url ?? null, 't500x500');
  const artist = track?.user;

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

  if (error || !track) {
    return (
      <div className="page container">
        <ErrorPanel
          title="Couldn't load this track"
          message={error ?? 'That track could not be found.'}
          onRetry={() => void load()}
          externalHref={`https://soundcloud.com/${permalink}/${trackSlug}`}
          externalLabel="Open on soundcloud.com"
        />
        {copy && (
          <div className="unblock-offer">
            <p>
              Someone uploaded this song to JACo&rsquo;s — <strong>{copy.title}</strong> by {copy.user?.username}.
            </p>
            <button
              className="btn btn-orange-solid btn-sm"
              onClick={() => playQueue([copy], 0, { type: 'single', id: copy.id, title: copy.title })}
            >
              Play that version
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="page container track-page">
      <div className="track-page-art">
        {art ? <img src={art} alt="" /> : <span className="track-page-art-fallback" aria-hidden="true">♪</span>}
        <button className="track-page-play" onClick={onPlay} aria-label={playing ? 'Pause' : `Play ${track.title}`}>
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
          {artist ? (
            <a href={soundcloudArtistPath(artist.permalink)}>
              {avatar(artist.avatar_url, 't120x120') && (
                <img className="track-page-artist-avatar" src={avatar(artist.avatar_url, 't120x120')!} alt="" />
              )}
              {artist.username}
            </a>
          ) : (
            <a href={soundcloudArtistPath(permalink)}>{permalink}</a>
          )}
        </p>
        <h1 className="track-page-title">{track.title}</h1>
        <p className="track-page-meta">
          {fmtDuration(track.duration)}
          {typeof track.playback_count === 'number' && <> · {fmtFullCount(track.playback_count)} plays</>}
          {typeof track.likes_count === 'number' && <> · {fmtCount(track.likes_count)} likes</>}
          {track.genre && <> · {track.genre}</>}
        </p>
        {track.description && <p className="track-page-desc">{track.description}</p>}

        <div className="track-page-actions">
          <button className={`btn btn-orange-solid btn-sm${liked ? ' is-liked' : ''}`} onClick={onLike}>
            {liked ? '♥ Liked' : '♡ Like'}
          </button>
          <AddToPlaylistButton track={track} />
          {artist && (
            <a className="btn btn-outline btn-sm" href={soundcloudArtistPath(artist.permalink)}>
              Artist profile
            </a>
          )}
          <TrackMenu track={track} size="bar" />
        </div>

        <p className="track-page-url">
          <code>{soundcloudTrackPath(artist?.permalink ?? permalink, track.permalink ?? trackSlug)}</code>
        </p>

        {(offerRequest || state?.status === 'open' || state?.status === 'claimed') && !copy && (
          <div className="unblock-offer">
            {state?.status === 'open' || state?.status === 'claimed' ? (
              <>
                <p>
                  {state.you_requested
                    ? 'Your unblock is pending — you’ll be told here in JACo’s the moment it is accepted.'
                    : 'We are working on unblocking this song. Want to be told when it lands?'}
                </p>
                <button className="btn btn-outline btn-sm" onClick={() => setAskOpen(true)}>
                  {state.you_requested ? 'See the request' : 'Notify me'}
                </button>
              </>
            ) : (
              <>
                <p>
                  This song is blocked, and can&rsquo;t be played. Please request an unblock — anyone who has the file
                  can stand in for it, and the first accepted copy earns +10 fame.
                </p>
                <button className="btn btn-orange-solid btn-sm" onClick={() => setAskOpen(true)}>
                  Request unblock
                </button>
              </>
            )}
          </div>
        )}

        {askOpen && <BlockedPrompt track={track} onClose={() => setAskOpen(false)} />}
      </div>
    </div>
  );
}
