import { useEffect, useMemo, useState } from 'react';
import { forgetPlayCount, getMostPlayed, onLocalLibraryChange, totalQualifiedPlays } from '../lib/localLibrary';
import { toast } from '../lib/toast';
import { forgetRemotePlay } from '../lib/supabase';
import { usePlayer } from '../state/PlayerContext';
import { navigate, useDocumentTitle } from '../lib/router';
import { currentUsername } from '../lib/account';
import { fmtFullCount } from '../lib/format';
import TrackRow from '../components/TrackRow';
import { getMyTrackPlayCards, trackCardHref, type TrackPlayCard } from '../lib/jacosSongs';

/**
 * `/most-played` — every track you have played, ordered by how many times.
 *
 * This is **your own** list. It used to answer `/<someone>/most-played` too,
 * which turned a profile into a page for browsing another person's listening
 * history; that is gone. A profile shows the four tracks it plays most and
 * nothing deeper.
 *
 * Why the play counts live in this browser: a play is real listening (three
 * quarters of the track, not a drag of the timeline), and counting it here means it counts
 * without a network round trip. Signed-in accounts mirror their counts to the
 * server, and a private profile keeps them out of everyone else's reach.
 */
export default function MostPlayedPage({ username }: { username?: string }) {
  const [tick, setTick] = useState(0);
  const { playQueue } = usePlayer();
  const me = currentUsername();
  useDocumentTitle('Most played');

  const isMine = !username || (!!me && username.toLowerCase() === me.toLowerCase());

  // `/most-played` is shorthand; the address should read `/<you>/most-played`
  useEffect(() => {
    if (username || !me) return;
    window.history.replaceState(null, '', `/${encodeURIComponent(me)}/most-played`);
  }, [username, me]);

  useEffect(() => onLocalLibraryChange(() => setTick((t) => t + 1)), []);

  const rows = useMemo(() => getMostPlayed(), [tick]);

  /*
   * The page each row opens.
   *
   * The play counts are stored locally; the *cards* (artist permalink, JACo's
   * slug) are on the account. Rows used to guess a link from the thumbnail, which
   * is why a JACo's upload opened `/soundcloud/<a number>` — a page that cannot
   * exist — instead of the upload's real address. The account's own stored cards
   * are the answer, so they are fetched once and merged in by id.
   */
  const [cards, setCards] = useState<Record<string, TrackPlayCard>>({});
  useEffect(() => {
    if (!isMine || !me) return;
    let alive = true;
    void getMyTrackPlayCards().then((rows) => {
      if (!alive) return;
      const map: Record<string, TrackPlayCard> = {};
      for (const row of rows) map[String(row.id)] = row;
      setCards(map);
    });
    return () => {
      alive = false;
    };
  }, [isMine, me, tick]);

  const withLinks = useMemo(
    () =>
      rows.map((row) => {
        const card = cards[String(row.track.id)];
        const href = trackCardHref(card);
        return href ? { ...row, track: { ...row.track, href } } : row;
      }),
    [rows, cards],
  );

  const tracks = useMemo(() => withLinks.map((r) => r.track), [withLinks]);
  const total = useMemo(() => totalQualifiedPlays(), [tick]);

  if (!isMine) {
    return (
      <div className="page container narrow">
        <div className="empty-panel">
          <h2>Most played is personal</h2>
          <p>
            @{username}&rsquo;s listening is theirs. Their profile shows the four tracks they play most —
            past that, nobody browses it.
          </p>
          <div className="empty-actions">
            <a className="btn btn-outline btn-sm" href={`/${encodeURIComponent(username ?? '')}`}>
              Open their profile
            </a>
            <button className="btn btn-orange-solid btn-sm" onClick={() => navigate('/most-played')}>
              My most played
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="page container">
      <header className="page-head">
        <div>
          <p className="page-eyebrow">Your listening</p>
          <h1 className="page-title">Most played</h1>
          <p className="page-sub">
            {rows.length === 0
              ? 'Nothing counted yet — a play only counts once you have heard three quarters of a track.'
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

      {rows.length === 0 ? (
        <div className="empty-panel">
          <h2>No plays counted yet</h2>
          <p>
            Listen to at least three quarters of a track and it appears here. Skipping around with the timeline does
            not count — this list is meant to be real listening.
          </p>
        </div>
      ) : (
        <div className="track-list">
          {withLinks.map((row, i) => (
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
              <button
                className="recent-row-remove"
                aria-label={`Remove ${row.track.title} from most played`}
                title="Forget these plays"
                onClick={() => {
                  // ask first: this also drops the count on the public profile
                  if (
                    !window.confirm(
                      `Remove “${row.track.title}” from Most played?\n\nIts ${row.count} play${row.count === 1 ? '' : 's'} come off your profile too. It comes back if you listen to it again.`,
                    )
                  )
                    return;
                  forgetPlayCount(row.track.id);
                  // the profile reads the server's counter, so remove it there
                  // as well — otherwise the song stays on the page you were
                  // just looking at, which is what "it was not removed" was
                  void forgetRemotePlay(row.track.id);
                  toast('Removed — it comes back if you listen to it again.');
                }}
              >
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
                  <path d="M4 4l8 8M12 4l-8 8" />
                </svg>
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
