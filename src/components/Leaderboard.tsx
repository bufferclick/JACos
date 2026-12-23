import { useEffect, useMemo, useState } from 'react';
import AvatarMosaic from './AvatarMosaic';
import { getLeaderboard, type LeaderRow } from '../lib/jacosSongs';
import { onSocialChange } from '../lib/jacosSongs';
import { jacosProfilePath } from '../lib/router';

type Board = 'listening' | 'plays' | 'fame' | 'hypes';

/**
 * The boards, best first.
 *
 * "Plays" counts songs started; listening time is how long the site has actually
 * had your ears, and it is the one worth ranking. Plays stays, as a second
 * opinion, because a two-minute song and a nine-minute one should not be
 * compared only by the clock.
 */
const BOARDS: { id: Board; label: string; unit: string }[] = [
  { id: 'listening', label: 'Listening', unit: 'listened' },
  { id: 'plays', label: 'Plays', unit: 'plays' },
  { id: 'fame', label: 'Fame', unit: 'fame' },
  { id: 'hypes', label: 'Hypes', unit: 'hypes' },
];

/**
 * Seconds into something a person would say out loud: "3h 12m", "4d 6h", "12s".
 * The leaderboard ranks time, so it has to *read* as time.
 */
export function fmtListening(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const mm = m % 60;
  if (h < 24) return mm ? `${h}h ${mm}m` : `${h}h`;
  const d = Math.floor(h / 24);
  const hh = h % 24;
  return hh ? `${d}d ${hh}h` : `${d}d`;
}

/**
 * The three boards, in one component.
 *
 * `compact` is the home page's right-hand column — it used to be empty. `full`
 * is `/leaderboard`, where every place is listed and the tabs are bigger.
 */
export default function Leaderboard({
  compact = false,
  limit = 20,
}: {
  compact?: boolean;
  limit?: number;
}) {
  const [board, setBoard] = useState<Board>('listening');
  const [data, setData] = useState<Record<Board, LeaderRow[]> | null>(null);

  useEffect(() => {
    let alive = true;
    const load = () => {
      void getLeaderboard(limit).then((res) => {
        if (alive && res) setData(res);
      });
    };
    load();
    // a play, an accepted upload or a hype changes the order: follow it
    return onSocialChange(load);
  }, [limit]);

  const rows = useMemo(() => data?.[board] ?? [], [data, board]);
  const unit = BOARDS.find((b) => b.id === board)?.unit ?? '';

  return (
    <section className={`leaderboard${compact ? ' is-compact' : ''}`} aria-label="Leaderboard">
      <div className="leaderboard-head">
        <h2>Leaderboard</h2>
        {compact && <a className="section-link" href="/leaderboard">See all</a>}
      </div>
      <div className="leaderboard-tabs" role="tablist" aria-label="What to rank by">
        {BOARDS.map((b) => (
          <button
            key={b.id}
            role="tab"
            aria-selected={board === b.id}
            className={`leaderboard-tab${board === b.id ? ' is-active' : ''}`}
            onClick={() => setBoard(b.id)}
          >
            {b.label}
          </button>
        ))}
      </div>

      {rows.length === 0 ? (
        <p className="list-note">
          {data ? 'Nobody has any yet. Play a song, upload one, or hype someone.' : 'Counting…'}
        </p>
      ) : (
        <ol className="leaderboard-list">
          {rows.map((row, i) => (
            <li key={row.username} className="leaderboard-row">
              <span className={`leaderboard-rank${i < 3 ? ` is-top is-${i + 1}` : ''}`} aria-hidden="true">
                {i + 1}
              </span>
              <a className="leaderboard-person" href={jacosProfilePath(row.username)}>
                {/* a picture if there is one; otherwise the same four-cover
                    mosaic a profile uses, not a single letter */}
                <AvatarMosaic
                  src={row.avatar_url}
                  art={row.art}
                  name={row.display_name?.trim() || row.username}
                  size={compact ? 28 : 34}
                />
                <span className="leaderboard-name">
                  <strong>{row.display_name?.trim() || row.username}</strong>
                  <small>@{row.username}</small>
                </span>
              </a>
              <span
                className="leaderboard-value"
                title={
                  board === 'listening'
                    ? `${row.value.toLocaleString()} seconds spent listening`
                    : `${row.value.toLocaleString()} ${unit}`
                }
              >
                {board === 'listening' ? fmtListening(row.value) : row.value.toLocaleString()}
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
