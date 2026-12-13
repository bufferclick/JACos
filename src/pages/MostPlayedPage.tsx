import { useEffect, useMemo, useState } from 'react';
import { getMostPlayed, onLocalLibraryChange, totalQualifiedPlays } from '../lib/localLibrary';
import { usePlayer } from '../state/PlayerContext';
import { navigate, useDocumentTitle } from '../lib/router';
import { currentUsername } from '../lib/account';
import { fmtFullCount } from '../lib/format';
import { getMostPlayedOf, type PublicMostPlayed } from '../lib/jacosSongs';
import TrackRow from '../components/TrackRow';
import type { SCTrack } from '../lib/soundcloud';

/**
 * `/most-played` and `/<username>/most-played` — every track a person listens
 * to, ordered by how many times they played it.
 *
 * Your own list is read from this device: it is the real listening, counted
 * only once half a track has been heard (dragging the timeline does not count).
 * Someone else's list comes from the account's server-play record, which is what
 * their profile's "Most played" grid is built from — so the page and the grid
 * always agree.
 *
 * A private profile keeps its listening to itself. Asking for one says so
 * plainly, and offers your own list instead of an empty page.
 */
export default function MostPlayedPage({ username }: { username?: string }) {
  const [tick, setTick] = useState(0);
  const { playQueue } = usePlayer();
  const me = currentUsername();
  useDocumentTitle(username ? `${username} — most played` : 'Most played');

  const isMe = !username || (!!me && username.toLowerCase() === me.toLowerCase());
  const isSomeoneElse = !!username && !isMe;

  /** someone else's list, once it arrives */
  const [theirs, setTheirs] = useState<PublicMostPlayed | null>(null);
  const [loading, setLoading] = useState(isSomeoneElse);

  // `/most-played` is shorthand; the address should read `/<you>/most-played`
  useEffect(() => {
    if (username || !me) return;
    window.history.replaceState(null, '', `/${encodeURIComponent(me)}/most-played`);
  }, [username, me]);

  useEffect(() => onLocalLibraryChange(() => setTick((t) => t + 1)), []);

  useEffect(() => {
    if (!isSomeoneElse || !username) return;
    let alive = true;
    setLoading(true);
    void getMostPlayedOf(username).then((res) => {
      if (!alive) return;
      setTheirs(res);
      setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [isSomeoneElse, username]);

  const mine = useMemo(() => (isSomeoneElse ? [] : getMostPlayed()), [tick, isSomeoneElse]);
  const mineTracks = useMemo(() => mine.map((r) => r.track), [mine]);
  const total = useMemo(() => totalQualifiedPlays(), [tick]);

  /* the server's list, in the same shape the local one uses */
  const theirRows = useMemo(() => {
    const list = theirs?.tracks ?? [];
    const tracks: SCTrack[] = list.map((t) => {
      const isJacos = typeof t.jacos_slug === 'string' && !!t.username;
      return {
        id: typeof t.id === 'number' ? t.id : Number(t.id) || 0,
        title: t.title,
        artwork_url: t.artwork_url ?? null,
        duration: 0,
        permalink: isJacos ? t.jacos_slug ?? '' : (t.permalink_url ?? ''),
        permalink_url: t.permalink_url,
        description: null,
        user: {
          id: 0,
          username: t.username ?? username ?? '',
          permalink: t.username ?? username ?? '',
          permalink_url: `/${t.username ?? username}`,
          avatar_url: null,
        },
        jacos: isJacos,
        jacos_slug: t.jacos_slug ?? undefined,
        jacos_username: t.username ?? undefined,
      } as SCTrack;
    });
    return tracks.map((track, i) => ({ track, count: list[i]?.plays ?? 0 }));
  }, [theirs]);

  const rows = isSomeoneElse ? theirRows : mine;
  const tracks = isSomeoneElse ? theirRows.map((r) => r.track) : mineTracks;
  const shownTotal = isSomeoneElse ? theirs?.plays ?? 0 : total;
  const name = isSomeoneElse ? `@${username}` : 'you';

  return (
    <div className="page container">
      <header className="page-head">
        <div>
          <p className="page-eyebrow">{isSomeoneElse ? `/${username}` : 'Your listening'}</p>
          <h1 className="page-title">{isSomeoneElse ? `${username}'s most played` : 'Most played'}</h1>
          <p className="page-sub">
            {loading
              ? 'Looking…'
              : theirs?.private
                ? `${name} keeps their profile private, so their listening stays private.`
                : rows.length === 0
                  ? isSomeoneElse
                    ? `Nothing played yet.`
                    : 'Nothing counted yet — a play only counts once you have heard half of a track.'
                  : `${fmtFullCount(rows.length)} track${rows.length === 1 ? '' : 's'} · ${fmtFullCount(shownTotal)} play${shownTotal === 1 ? '' : 's'} counted`}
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

      {isSomeoneElse && loading ? (
        <div className="track-list">
          {[0, 1, 2].map((i) => (
            <div key={i} className="skeleton-row" aria-hidden="true" />
          ))}
        </div>
      ) : isSomeoneElse && (!theirs || theirs.private) ? (
        <div className="empty-panel">
          <h2>{theirs?.private ? `${username} is private` : `No JACo’s profile called “${username}”`}</h2>
          <p>
            {theirs?.private
              ? 'Their profile is set to private, so what they listen to stays theirs. You can still see their songs — everything they uploaded is public.'
              : 'That account does not exist, or has never played anything.'}
          </p>
          <div className="empty-actions">
            {theirs?.private && <a className="btn btn-outline btn-sm" href={`/${encodeURIComponent(username ?? '')}`}>Open their profile</a>}
            <button className="btn btn-orange-solid btn-sm" onClick={() => navigate('/most-played')}>
              My most played
            </button>
          </div>
        </div>
      ) : rows.length === 0 ? (
        <div className="empty-panel">
          <h2>No plays counted yet</h2>
          <p>
            Listen to at least half of a track and it appears here. Skipping around with the timeline doesn’t
            count — this list is meant to be real listening.
          </p>
        </div>
      ) : (
        <div className="track-list">
          {rows.map((row, i) => (
            <div key={`${row.track.id}-${i}`} className="most-played-row">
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
