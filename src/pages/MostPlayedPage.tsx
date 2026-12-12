import { useEffect, useMemo, useState } from 'react';
import { getMostPlayed, onLocalLibraryChange, totalQualifiedPlays } from '../lib/localLibrary';
import { usePlayer } from '../state/PlayerContext';
import { navigate, useDocumentTitle } from '../lib/router';
import { currentUsername } from '../lib/account';
import { fmtFullCount } from '../lib/format';
import TrackRow from '../components/TrackRow';

/**
 * `/most-played` — every track you have ever played, ordered by how many times
 * you have played it.
 *
 * Only *qualified* plays count: at least half the track had to actually be
 * heard. Dragging the timeline to the end does not count, by design.
 *
 * The canonical URL is `/<username>/most-played`; `/most-played` is shorthand
 * that reads this device's counts. Asking for someone else's list says so
 * plainly instead of silently showing yours.
 */
export default function MostPlayedPage({ username }: { username?: string }) {
  const [tick, setTick] = useState(0);
  const { playQueue } = usePlayer();
  const me = currentUsername();
  useDocumentTitle(username ? `${username} — most played` : 'Most played');
  const isSomeoneElse = !!username && !!me && username.toLowerCase() !== me.toLowerCase();

  // `/most-played` is shorthand; the address should read `/<you>/most-played`
  useEffect(() => {
    if (username || !me) return;
    window.history.replaceState(null, '', `/${encodeURIComponent(me)}/most-played`);
  }, [username, me]);

  useEffect(() => onLocalLibraryChange(() => setTick((t) => t + 1)), []);

  const rows = useMemo(() => (isSomeoneElse ? [] : getMostPlayed()), [tick, isSomeoneElse]);
  const tracks = useMemo(() => rows.map((r) => r.track), [rows]);
  const total = useMemo(() => totalQualifiedPlays(), [tick]);

  return (
    <div className="page container">
      <header className="page-head">
        <div>
          <p className="page-eyebrow">{isSomeoneElse || (username && me) ? `/${username}` : 'Your listening'}</p>
          <h1 className="page-title">Most played</h1>
          <p className="page-sub">
            {rows.length === 0
              ? 'Nothing counted yet — a play only counts once you have heard half of a track.'
              : `${fmtFullCount(rows.length)} track${rows.length === 1 ? '' : 's'} · ${fmtFullCount(total)} play${total === 1 ? '' : 's'} counted`}
          </p>
        </div>
        {rows.length > 0 && (
          <div className="likes-actions">
            <button
              className="btn btn-orange-solid"
              onClick={() => playQueue(tracks, 0, { type: 'tracks', id: 2_000_000_005, title: 'Most played' })}
            >
              Play all
            </button>
          </div>
        )}
      </header>

      {isSomeoneElse ? (
        <div className="empty-panel">
          <h2>@{username}&rsquo;s most played is theirs to see</h2>
          <p>Play counts live in your own library. Here is yours instead.</p>
          <button className="btn btn-orange-solid btn-sm" onClick={() => navigate('/most-played')}>
            My most played
          </button>
        </div>
      ) : rows.length === 0 ? (
        <div className="empty-panel">
          <h2>No plays counted yet</h2>
          <p>
            Listen to at least half of a track and it appears here. Skipping around with the timeline doesn’t
            count — this list is meant to be your real listening.
          </p>
        </div>
      ) : (
        <div className="track-list">
          {rows.map((row, i) => (
            <div key={row.track.id} className="most-played-row">
              <span className="most-played-rank" aria-hidden="true">{i + 1}</span>
              <div className="most-played-track">
                <TrackRow
                  track={row.track}
                  index={i}
                  queueTracks={tracks}
                  source={{ type: 'tracks', id: 2_000_000_005, title: 'Most played' }}
                />
              </div>
              <span className="most-played-count" title={`${row.count} play${row.count === 1 ? '' : 's'}`}>
                {fmtFullCount(row.count)}×
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
