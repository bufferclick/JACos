import { useEffect, useMemo, useState } from 'react';
import { navigate, useDocumentTitle } from '../lib/router';
import { onLiveChange } from '../lib/live';
import { getAllSongs, songToTrack, toggleSongLike, type JacosCatalogSong } from '../lib/jacosSongs';
import { fmtFullCount, fmtDuration } from '../lib/format';
import { currentUsername } from '../lib/account';
import { artwork } from '../lib/soundcloud';
import { toast } from '../lib/toast';
import { usePlayer, type PlaySource } from '../state/PlayerContext';
import Artwork from '../components/Artwork';
import ErrorPanel from '../components/ErrorPanel';

type Filter = 'all' | 'unblocks';

/**
 * `/songs` — everything people have uploaded to JACo's, drawn exactly like
 * search results.
 *
 * Same page container, same tabs, same `card-grid` and `Artwork` component as
 * the Playlists tab of a search: artwork with the play button in the corner, the
 * title underneath, a meta line, and a badge where it earns one. A JACo's song
 * is not a different kind of thing from a search hit, and it should not look
 * like one.
 */
export default function SongsPage() {
  useDocumentTitle("JACo's songs");
  const [songs, setSongs] = useState<JacosCatalogSong[] | null>(null);
  const [showUnblocksOnly, setShowUnblocksOnly] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const { playQueue, current, status, toggle } = usePlayer();
  const me = currentUsername();
  /** the public like tally per song, kept in step with every press */
  const [likes, setLikes] = useState<Record<string, number>>({});
  const [likedHere, setLikedHere] = useState<Record<string, boolean>>({});

  useEffect(() => {
    let alive = true;
    const load = () =>
      void getAllSongs()
        .then((rows) => {
          if (!alive) return;
          setSongs(rows);
          setError(null);
        })
        .catch((err: unknown) => {
          if (alive) setError(err instanceof Error ? err.message : 'Could not load the songs.');
        })
        .finally(() => {
          if (alive) setLoading(false);
        });
    load();
    const off = onLiveChange(load);
    return () => {
      alive = false;
      off();
    };
  }, []);

  // The grid only keeps rows it can actually draw — a thin row is not a crash.
  const all = useMemo(
    () =>
      (songs ?? []).filter(
        (s) => !!s && typeof s.title === 'string' && typeof s.username === 'string' && typeof s.slug === 'string',
      ),
    [songs],
  );
  const shown = useMemo(() => (showUnblocksOnly ? all.filter((s) => s.is_unblock) : all), [all, showUnblocksOnly]);
  const unblockCount = useMemo(() => all.filter((s) => s.is_unblock).length, [all]);

  useEffect(() => {
    setLikes(Object.fromEntries(all.map((s) => [s.id, typeof s.likes === 'number' ? s.likes : 0])));
  }, [all]);

  const source: PlaySource = useMemo(
    () => ({ type: 'tracks', id: 1_700_000_100, title: "JACo's songs" }),
    [],
  );

  const playFrom = (index: number) => {
    const queue = shown.map(songToTrack);
    if (queue.length === 0) return;
    playQueue(queue, index, source);
  };

  const like = async (song: JacosCatalogSong) => {
    if (!me) {
      toast('Sign in to like a song.');
      return;
    }
    const res = await toggleSongLike(song.username, song.slug);
    if (!res) {
      toast('Could not save that like.');
      return;
    }
    setLikedHere((prev) => ({ ...prev, [song.id]: res.liked }));
    setLikes((prev) => ({ ...prev, [song.id]: res.likes }));
  };

  return (
    <div className="page container search-page">
      <div className="search-head">
        <h1>JACo&rsquo;s songs</h1>
        <p className="search-sub">
          {songs !== null
            ? `${all.length} song${all.length === 1 ? '' : 's'} uploaded here — including the copies that stand in for blocked ones.`
            : 'Every file uploaded here — including the copies that stand in for blocked ones.'}
        </p>
      </div>

      <div className="search-tabs" role="tablist" aria-label="Song filter">
        <button
          role="tab"
          aria-selected={!showUnblocksOnly}
          className={`search-tab${!showUnblocksOnly ? ' is-active' : ''}`}
          onClick={() => setShowUnblocksOnly(false)}
        >
          All songs
          {all.length > 0 && <span className="search-tab-count">{all.length}</span>}
        </button>
        <button
          role="tab"
          aria-selected={showUnblocksOnly}
          className={`search-tab${showUnblocksOnly ? ' is-active' : ''}`}
          onClick={() => setShowUnblocksOnly(true)}
        >
          Unblocks
          {unblockCount > 0 && <span className="search-tab-count">{unblockCount}</span>}
        </button>
      </div>

      {error && <ErrorPanel title="Couldn't load the songs" message={error} onRetry={() => window.location.reload()} />}

      {!error && loading && songs === null && (
        <div className="search-loading" aria-busy="true">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="skel" style={{ height: 44, marginBottom: 10 }} />
          ))}
        </div>
      )}

      {!error && songs !== null && shown.length === 0 && (
        <div className="empty-panel">
          <h2>{showUnblocksOnly ? 'No unblocks yet' : 'Nothing here yet'}</h2>
          <p>
            {showUnblocksOnly
              ? 'Nobody has uploaded a copy of a blocked song yet. When someone does, it appears here.'
              : 'The first song people upload will show up here.'}
          </p>
          {!showUnblocksOnly && <a className="btn btn-orange-solid btn-sm" href="/upload">+ Upload a song</a>}
        </div>
      )}

      {!error && shown.length > 0 && (
        <>
        <div className="card-grid">
          {shown.map((song, index) => {
            const track = songToTrack(song);
            const isCurrent = current?.id === track.id;
            const playing = isCurrent && status === 'playing';
            const isPlayingThis = isCurrent && (status === 'playing' || status === 'loading');
            const href = `/${encodeURIComponent(song.username)}/${encodeURIComponent(song.slug)}`;
            const likeCount = likes[song.id] ?? (typeof song.likes === 'number' ? song.likes : 0);
            return (
              <article key={song.id} className="card">
                <div
                  className="card-art"
                  role="link"
                  tabIndex={0}
                  aria-label={`Open ${song.title}`}
                  onClick={() => navigate(href)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') navigate(href);
                  }}
                >
                  <Artwork src={artwork(song.artwork_url, 't500x500')} title={song.title} fluid />
                  <button
                    className={`card-play${isPlayingThis ? ' is-playing' : ''}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (isCurrent) toggle();
                      else playFrom(index);
                    }}
                    aria-label={playing ? `Pause ${song.title}` : `Play ${song.title}`}
                    title={playing ? 'Pause' : 'Play'}
                  >
                    {isCurrent && status === 'loading' ? (
                      <span className="card-play-spinner" aria-hidden="true" />
                    ) : playing ? (
                      <svg viewBox="0 0 24 24" width="22" height="22" fill="#fff" aria-hidden="true">
                        <rect x="6" y="5" width="4.4" height="14" rx="1" />
                        <rect x="13.6" y="5" width="4.4" height="14" rx="1" />
                      </svg>
                    ) : (
                      <svg viewBox="0 0 24 24" width="22" height="22" fill="#fff" aria-hidden="true">
                        <path d="M8.5 5.5v13a1 1 0 0 0 1.53.85l10.2-6.5a1 1 0 0 0 0-1.7L10 4.65a1 1 0 0 0-1.5.85Z" />
                      </svg>
                    )}
                  </button>
                  {song.is_unblock && (
                    <span className="card-unblock-pill" title="This file stands in for a blocked SoundCloud song">
                      unblock
                    </span>
                  )}
                  {song.duration_ms > 0 && <span className="card-tracks-pill">{fmtDuration(song.duration_ms)}</span>}
                </div>

                <a className="card-title" href={href} title={song.title}>
                  {song.title}
                </a>
                <div className="card-meta">
                  <a className="card-by" href={`/${encodeURIComponent(song.username)}`} title={`@${song.username}`}>
                    {song.avatar_url ? (
                      <img src={song.avatar_url} alt="" width={16} height={16} loading="lazy" />
                    ) : (
                      <span className="card-by-mark" aria-hidden="true" />
                    )}
                    {song.username}
                  </a>
                  <button
                    className={`card-likes is-action${likedHere[song.id] ? ' is-liked' : ''}`}
                    onClick={() => void like(song)}
                    title={me ? 'Like this song' : 'Sign in to like it'}
                    aria-pressed={!!likedHere[song.id]}
                    aria-label={`${likedHere[song.id] ? 'Unlike' : 'Like'} ${song.title} — ${likeCount} likes`}
                  >
                    <svg viewBox="0 0 16 16" width="11" height="11" fill="currentColor" aria-hidden="true">
                      <path d="M8 14s-5.6-3.6-7.2-8.4C-.1 2.6 2 1 4 1c1.5 0 3 .9 4 2.3C9 1.9 10.5 1 12 1c2 0 4.1 1.6 3.2 4.6C13.6 10.4 8 14 8 14Z" transform="scale(0.9) translate(0.9 0.6)" />
                    </svg>
                    {likeCount > 0 ? fmtFullCount(likeCount) : 'like'}
                  </button>
                </div>
              </article>
            );
          })}
        </div>
        <p className="search-note">
          {shown.length} song{shown.length === 1 ? '' : 's'} · press the button on the artwork to play, or open a card
          for the song&rsquo;s own page. An <strong>unblock</strong> is a file that stands in for a song SoundCloud
          will not play.
        </p>
        </>
      )}
    </div>
  );
}
