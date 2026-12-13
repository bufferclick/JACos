import { useEffect, useMemo, useState } from 'react';
import { getLeaderboard, type LeaderRow } from '../lib/jacosSongs';
import { onSocialChange } from '../lib/jacosSongs';

type Board = 'plays' | 'fame' | 'hypes';

const BOARDS: { id: Board; label: string; unit: string }[] = [
  { id: 'plays', label: 'Plays', unit: 'plays' },
  { id: 'fame', label: 'Fame', unit: 'fame' },
  { id: 'hypes', label: 'Hypes', unit: 'hypes' },
];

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
  const [board, setBoard] = useState<Board>('plays');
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
              <a className="leaderboard-person" href={`/${encodeURIComponent(row.username)}`}>
                {row.avatar_url ? (
                  <img src={row.avatar_url} alt="" width={compact ? 28 : 34} height={compact ? 28 : 34} loading="lazy" />
                ) : (
                  <span className="leaderboard-mark" aria-hidden="true">{row.username.slice(0, 1).toUpperCase()}</span>
                )}
                <span className="leaderboard-name">
                  <strong>{row.display_name?.trim() || row.username}</strong>
                  <small>@{row.username}</small>
                </span>
              </a>
              <span className="leaderboard-value" title={`${row.value} ${unit}`}>
                {row.value.toLocaleString()}
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
