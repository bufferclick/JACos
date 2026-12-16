import { useEffect, useMemo, useState } from 'react';
import { useDocumentTitle } from '../lib/router';
import { onLiveChange } from '../lib/live';
import { getAllSongs, songToTrack, type JacosCatalogSong } from '../lib/jacosSongs';
import type { PlaySource } from '../state/PlayerContext';
import TrackRow from '../components/TrackRow';
import ErrorPanel from '../components/ErrorPanel';

type Filter = 'all' | 'unblocks';

/**
 * `/songs` — everything people have uploaded to JACo's.
 *
 * One song per row, in the exact shape a search result uses: artwork, play
 * button, artist and title, waveform, likes, duration. A JACo's song is not a
 * different kind of thing from a SoundCloud one, so it must not be shown as
 * one — the card grid this page started with made our own songs look like a
 * separate product.
 */
export default function SongsPage() {
  useDocumentTitle("JACo's songs");
  const [songs, setSongs] = useState<JacosCatalogSong[] | null>(null);
  const [showUnblocksOnly, setShowUnblocksOnly] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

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

  // Only rows we can actually draw are used — a thin row is not a crash.
  const all = useMemo(
    () =>
      (songs ?? []).filter(
        (s) => !!s && typeof s.title === 'string' && typeof s.username === 'string' && typeof s.slug === 'string',
      ),
    [songs],
  );
  const shown = useMemo(() => (showUnblocksOnly ? all.filter((s) => s.is_unblock) : all), [all, showUnblocksOnly]);
  const unblockCount = useMemo(() => all.filter((s) => s.is_unblock).length, [all]);

  const source: PlaySource = useMemo(
    () => ({ type: 'tracks', id: 1_700_000_100, title: "JACo's songs" }),
    [],
  );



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
          <div className="track-list">
            {shown.map((song, index) => (
              <TrackRow
                key={song.id}
                track={songToTrack(song)}
                index={index}
                queueTracks={shown.map(songToTrack)}
                source={source}
              />
            ))}
          </div>
          <p className="search-note">
            {shown.length} song{shown.length === 1 ? '' : 's'} · an <strong>unblock</strong> is a file that stands in
            for a song SoundCloud will not play.
          </p>
        </>
      )}
    </div>
  );
}
