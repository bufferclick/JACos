import { useEffect, useMemo, useState } from 'react';
import {
  clearRecentlyPlayed,
  clearPlayCounts,
  getRecentlyPlayed,
  onLocalLibraryChange,
  removeRecentlyPlayed,
} from '../lib/localLibrary';
import { fmtTotalDuration } from '../lib/format';
import { usePlayer } from '../state/PlayerContext';
import { useDocumentTitle } from '../lib/router';
import TrackRow from '../components/TrackRow';
import { toast } from '../lib/toast';
import { clearRemotePlays } from '../lib/supabase';
import { currentUsername } from '../lib/account';

/**
 * Tracks played in this session/account, newest first. Search narrows the
 * in-memory view; signed-in history is saved to Supabase, while guest history
 * disappears when the page is reloaded.
 */
export default function RecentPage() {
  const { playQueue, source, status, toggle, shuffle, toggleShuffle } = usePlayer();
  const [tick, setTick] = useState(0);
  useDocumentTitle('Recently played');

  useEffect(() => onLocalLibraryChange(() => setTick((t) => t + 1)), []);

  const [query, setQuery] = useState('');
  const all = useMemo(() => getRecentlyPlayed(), [tick]);
  const recent = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return all;
    return all.filter((t) => {
      const hay = `${t.title} ${t.user?.username ?? ''} ${t.genre ?? ''}`.toLowerCase();
      return q.split(/\s+/).every((word) => hay.includes(word));
    });
  }, [all, query]);
  const totalDuration = all.reduce((sum, t) => sum + (typeof t.duration === 'number' ? t.duration : 0), 0);
  const isThisList = source?.type === 'tracks' && source.title === 'Recently played';
  const isPlaying = isThisList && status === 'playing';

  const playAll = () => {
    if (recent.length === 0) return;
    if (isThisList) {
      toggle();
      return;
    }
    playQueue(recent, 0, { type: 'tracks', id: 2_000_000_003, title: 'Recently played' });
  };

  const shuffleAll = () => {
    if (recent.length === 0) return;
    if (!shuffle) toggleShuffle();
    playQueue(recent, Math.floor(Math.random() * recent.length), { type: 'tracks', id: 2_000_000_003, title: 'Recently played' });
  };

  return (
    <div className="page container likes-page">
      <header className="likes-head">
        <h1>Recently played</h1>
        <p className="likes-sub">
          {query ? `${recent.length} of ${all.length}` : all.length} track{all.length === 1 ? '' : 's'}
          {all.length > 0 && <> · {fmtTotalDuration(totalDuration)}</>}
        </p>
        <div className="likes-actions">
          <button className="likes-play" onClick={playAll} disabled={recent.length === 0} aria-label={isPlaying ? 'Pause' : 'Play'}>
            {isPlaying ? (
              <svg viewBox="0 0 24 24" width="24" height="24" fill="#fff" aria-hidden="true"><rect x="7" y="5.5" width="3.8" height="13" rx="1" /><rect x="13.2" y="5.5" width="3.8" height="13" rx="1" /></svg>
            ) : (
              <svg viewBox="0 0 24 24" width="24" height="24" fill="#fff" aria-hidden="true"><path d="M9 6.4v11.2a.85.85 0 0 0 1.3.72l8.9-5.6a.85.85 0 0 0 0-1.44l-8.9-5.6A.85.85 0 0 0 9 6.4Z" /></svg>
            )}
          </button>
          <button className="btn btn-outline btn-sm" onClick={shuffleAll} disabled={recent.length === 0}>Shuffle</button>
          {all.length > 0 && (
            /*
             * History is yours to prune. A row you remove comes back if you play
             * it again; clearing empties the list without touching likes or
             * playlists.
             */
            <button
              className="btn btn-ghost btn-sm"
              onClick={async () => {
                if (!window.confirm('Clear recently played and most-played history? Likes and playlists are not touched.')) return;
                if (currentUsername()) {
                  const savedToAccount = await clearRemotePlays();
                  if (!savedToAccount) {
                    toast('Could not clear your account history. Nothing was saved locally.');
                    return;
                  }
                  clearRecentlyPlayed();
                  clearPlayCounts();
                  toast('Recently played and most-played history cleared from your account.');
                  return;
                }
                clearRecentlyPlayed();
                clearPlayCounts();
                toast('History cleared for this session. It will not be saved locally.');
              }}
            >
              Clear history
            </button>
          )}
        </div>
      </header>

      {all.length > 0 && (
        <label className="recent-search">
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <circle cx="7" cy="7" r="5.2" stroke="currentColor" strokeWidth="1.6" />
            <path d="m11.2 11.2 3.4 3.4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search what you've played…"
            aria-label="Search recently played"
            spellCheck={false}
          />
          {query && (
            <button className="linkish" onClick={() => setQuery('')}>Clear</button>
          )}
        </label>
      )}

      {all.length === 0 ? (
        <div className="empty-panel">
          <h2>Nothing played yet</h2>
          <p>Play a track and it shows up here — newest first, ready to replay.</p>
          <a className="btn btn-orange-solid btn-sm" href="/search">Find something to play</a>
        </div>
      ) : recent.length === 0 ? (
        <div className="empty-panel">
          <h2>Nothing matches “{query}”</h2>
          <p>Try a shorter word — this searches titles, artists and genres.</p>
        </div>
      ) : (
        <div className="track-list">
          {recent.map((track, i) => (
            <div key={track.id} className="recent-row">
              <TrackRow
                track={track}
                index={i}
                queueTracks={recent}
                source={{ type: 'tracks', id: 2_000_000_003, title: 'Recently played' }}
              />
              <button
                className="recent-row-remove"
                aria-label={`Remove ${track.title} from the history`}
                title="Remove from the history"
                onClick={() => {
                  // a × is one tap away from the thumb; ask before it acts
                  if (!window.confirm(`Remove “${track.title}” from Recently played?`)) return;
                  removeRecentlyPlayed(track.id);
                  toast(currentUsername()
                    ? 'Removed from your account history.'
                    : 'Removed from this session only.');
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
      <p className="list-note">
        {currentUsername()
          ? 'Signed-in history is saved to your account; this page keeps only a temporary in-memory view.'
          : 'Guest history is temporary and disappears on reload.'}{' '}
        <button className="linkish" onClick={() => toast('Signed-in history is stored in your account. Guest history stays in memory only; clearing it does not affect likes or playlists.')}>
          About history
        </button>
      </p>
    </div>
  );
}
