import { useEffect, useMemo, useState } from 'react';
import { useDocumentTitle } from '../lib/router';
import { onLiveChange } from '../lib/live';
import { getAllSongs, songToTrack, toggleSongLike, isJacosTrack, type JacosCatalogSong } from '../lib/jacosSongs';
import { fmtFullCount } from '../lib/format';
import { currentUsername } from '../lib/account';
import { artwork } from '../lib/soundcloud';
import { toast } from '../lib/toast';
import { usePlayer, type PlaySource } from '../state/PlayerContext';

type Filter = 'all' | 'unblocks';

/**
 * `/songs` — everything people have uploaded to JACo's.
 *
 * SoundCloud's library only knows what SoundCloud will serve; this is the shelf
 * of files the community put here, including the ones that stand in for songs
 * SoundCloud blocks. Each card says which it is, how many likes it has, and
 * plays in one press.
 */
export default function SongsPage() {
  useDocumentTitle("JACo's songs");
  const [songs, setSongs] = useState<JacosCatalogSong[] | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [liked, setLiked] = useState<Record<string, boolean>>({});
  const { playQueue, current, status, toggle } = usePlayer();
  const me = currentUsername();

  useEffect(() => {
    let alive = true;
    const load = () =>
      void getAllSongs().then((rows) => {
        if (alive) setSongs(rows);
      });
    load();
    return onLiveChange(load);
  }, []);

  const shown = useMemo(
    () =>
      (songs ?? []).filter(
        (s) => !!s && typeof s.title === 'string' && typeof s.username === 'string' && typeof s.slug === 'string'
          && (filter === 'unblocks' ? s.is_unblock : true),
      ),
    [songs, filter],
  );

  const source: PlaySource = useMemo(() => ({ type: 'tracks', id: 1_700_000_100, title: "JACo's songs" }), []);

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
    const res = await toggleSongLike(me, song.slug);
    if (!res) {
      toast('Could not save that like.');
      return;
    }
    setLiked((prev) => ({ ...prev, [song.id]: res.liked }));
    setSongs((prev) => (prev ? prev.map((s) => (s.id === song.id ? { ...s, likes: res.likes } : s)) : prev));
  };

  return (
    <div className="page container songs-page">
      <header className="songs-head">
        <div>
          <h1>JACo&rsquo;s songs</h1>
          <p className="songs-sub">
            Every file uploaded here — including the copies that stand in for songs SoundCloud blocks.
          </p>
        </div>
        <div className="songs-filters" role="tablist" aria-label="Filter songs">
          {(['all', 'unblocks'] as const).map((id) => (
            <button
              key={id}
              role="tab"
              aria-selected={filter === id}
              className={`songs-filter${filter === id ? ' is-active' : ''}`}
              onClick={() => setFilter(id)}
            >
              {id === 'all' ? 'All songs' : 'Unblocks'}
            </button>
          ))}
        </div>
      </header>

      {songs === null ? (
        <div className="songs-grid">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="song-card is-skeleton" aria-hidden="true">
              <div className="song-card-art skel" />
              <div className="skel skel-line" style={{ width: '70%' }} />
              <div className="skel skel-line" style={{ width: '40%' }} />
            </div>
          ))}
        </div>
      ) : shown.length === 0 ? (
        <div className="empty-state">
          <h2>Nothing here yet</h2>
          <p>
            {filter === 'unblocks'
              ? 'No one has uploaded a copy of a blocked song yet.'
              : 'The first upload will show up here.'}
          </p>
        </div>
      ) : (
        <div className="songs-grid">
          {shown.map((song, index) => {
            const track = songToTrack(song);
            const isCurrent = current?.id === track.id && isJacosTrack(track);
            const playing = isCurrent && status === 'playing';
            const art = artwork(song.artwork_url, 't300x300');
            const likes = typeof song.likes === 'number' ? song.likes : 0;
            return (
              <article key={song.id} className={`song-card${isCurrent ? ' is-current' : ''}`}>
                <div className="song-card-art">
                  {art ? (
                    <img src={art} alt="" loading="lazy" />
                  ) : (
                    <span className="song-card-fallback" aria-hidden="true">
                      <PlayGlyph />
                    </span>
                  )}
                  <button
                    className="song-card-play"
                    aria-label={playing ? `Pause ${song.title}` : `Play ${song.title}`}
                    onClick={() => (isCurrent ? toggle() : playFrom(index))}
                  >
                    {playing ? <PauseGlyph /> : <PlayGlyph />}
                  </button>
                  {song.is_unblock && <span className="song-card-badge">Unblock</span>}
                </div>
                <a className="song-card-title" href={`/${encodeURIComponent(song.username)}/${encodeURIComponent(song.slug)}`}>
                  {song.title}
                </a>
                <a className="song-card-by" href={`/${encodeURIComponent(song.username)}`}>
                  {song.avatar_url ? (
                    <img className="song-card-avatar" src={song.avatar_url} alt="" loading="lazy" />
                  ) : (
                    <span className="song-card-avatar is-empty" aria-hidden="true" />
                  )}
                  {song.username}
                </a>
                <div className="song-card-foot">
                  <button
                    className={`song-like${liked[song.id] ? ' is-liked' : ''}`}
                    onClick={() => void like(song)}
                    aria-pressed={!!liked[song.id]}
                    aria-label={liked[song.id] ? 'Unlike' : 'Like'}
                  >
                    {liked[song.id] ? '♥' : '♡'} {likes}
                  </button>
                  {typeof song.plays === 'number' && <span className="song-plays">{fmtFullCount(song.plays)} plays</span>}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}

function PlayGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
      <path d="M9 6.4v11.2a.85.85 0 0 0 1.3.72l8.9-5.6a.85.85 0 0 0 0-1.44l-8.9-5.6A.85.85 0 0 0 9 6.4Z" />
    </svg>
  );
}

function PauseGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
      <rect x="7" y="5.5" width="3.8" height="13" rx="1" />
      <rect x="13.2" y="5.5" width="3.8" height="13" rx="1" />
    </svg>
  );
}
