import { useEffect, useMemo, useState } from 'react';
import {
  deleteLocalPlaylist,
  getLocalPlaylists,
  onLocalLibraryChange,
  playlistSlug,
  type LocalPlaylist,
} from '../lib/localLibrary';
import { usePlayer } from '../state/PlayerContext';
import { hashPlaylistId } from '../lib/localLibrary';
import { toast } from '../lib/toast';
import CreatePlaylistButton from '../components/playlists/CreatePlaylistButton';
import PlaylistTile from '../components/playlists/PlaylistTile';

type Filter = 'all' | 'public' | 'private';

/**
 * The playlists screen: every playlist you have, as cards, with the few actions
 * that apply to a *set* of them — search, filter, bulk delete — and one button
 * to make a new one.
 *
 * Cards rather than a list because a playlist is a picture (its first cover) as
 * much as a name, and because this is the same shape the app uses elsewhere.
 */
export default function PlaylistsPage() {
  const { playQueue, toggle, current, source, status } = usePlayer();
  const [tick, setTick] = useState(0);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [selecting, setSelecting] = useState(false);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [confirmBulk, setConfirmBulk] = useState(false);

  useEffect(() => onLocalLibraryChange(() => setTick((t) => t + 1)), []);
  // a delete confirmation lapses on its own, so a stray tap cannot delete later
  useEffect(() => {
    if (!confirmId) return;
    const t = window.setTimeout(() => setConfirmId((c) => (c === confirmId ? null : c)), 4000);
    return () => window.clearTimeout(t);
  }, [confirmId]);
  useEffect(() => {
    if (!confirmBulk) return;
    const t = window.setTimeout(() => setConfirmBulk(false), 4000);
    return () => window.clearTimeout(t);
  }, [confirmBulk]);

  const all = useMemo(() => getLocalPlaylists(), [tick]);
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return all.filter((p) => {
      if (filter === 'public' && p.visibility !== 'public') return false;
      if (filter === 'private' && p.visibility === 'public') return false;
      return q ? p.name.toLowerCase().includes(q) : true;
    });
  }, [all, filter, query]);

  const counts = useMemo(
    () => ({
      all: all.length,
      public: all.filter((p) => p.visibility === 'public').length,
      private: all.filter((p) => p.visibility !== 'public').length,
    }),
    [all],
  );

  /** the playlist currently feeding the player, if any */
  const playingId = source?.type === 'local' ? source.id : null;
  const isPlaying = (p: LocalPlaylist) => playingId === hashPlaylistId(p.id) && status === 'playing';
  const isCurrent = (p: LocalPlaylist) => playingId === hashPlaylistId(p.id) && !!current;

  const play = (p: LocalPlaylist, list = p.tracks) => {
    if (list.length === 0) {
      toast('That playlist is empty — add a song first.');
      return;
    }
    if (playingId === hashPlaylistId(p.id)) {
      toggle();
      return;
    }
    playQueue(list, 0, { type: 'local', id: hashPlaylistId(p.id), title: p.name });
  };

  const toggleChosen = (id: string) => {
    setChosen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const deleteOne = (p: LocalPlaylist) => {
    if (confirmId !== p.id) {
      setConfirmId(p.id);
      return;
    }
    setConfirmId(null);
    deleteLocalPlaylist(p.id);
    toast(`Deleted “${p.name}”.`);
  };

  const deleteChosen = () => {
    if (chosen.size === 0) return;
    if (!confirmBulk) {
      setConfirmBulk(true);
      return;
    }
    const count = chosen.size;
    for (const id of chosen) deleteLocalPlaylist(id);
    setChosen(new Set());
    setSelecting(false);
    setConfirmBulk(false);
    toast(`Deleted ${count} playlist${count === 1 ? '' : 's'}.`);
  };

  return (
    <div className="page container pl-page">
      <header className="pl-hero">
        <div>
          <h1>Playlists</h1>
          <p className="pl-hero-sub">
            {counts.all === 0
              ? 'None yet — your first one takes a few seconds.'
              : `${counts.all} playlist${counts.all === 1 ? '' : 's'} · ${counts.public} public · ${counts.private} on this device`}
          </p>
        </div>
        <div className="pl-hero-actions">
          {all.length > 0 && (
            <button
              type="button"
              className={`pl-btn pl-btn-ghost${selecting ? ' is-on' : ''}`}
              onClick={() => {
                setSelecting((on) => !on);
                setChosen(new Set());
                setConfirmBulk(false);
              }}
            >
              {selecting ? 'Cancel' : 'Select'}
            </button>
          )}
          <CreatePlaylistButton />
        </div>
      </header>

      {all.length > 0 && (
        <div className="pl-toolbar">
          <label className="pl-search">
            <svg viewBox="0 0 16 16" width="15" height="15" fill="none" aria-hidden="true">
              <circle cx="7" cy="7" r="5" stroke="currentColor" strokeWidth="1.6" />
              <path d="m10.8 10.8 3 3" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search playlists"
              aria-label="Search playlists"
              spellCheck={false}
            />
          </label>
          <div className="pl-seg" role="tablist" aria-label="Filter playlists">
            {(['all', 'public', 'private'] as const).map((key) => (
              <button
                key={key}
                role="tab"
                aria-selected={filter === key}
                className={`pl-seg-btn${filter === key ? ' is-on' : ''}`}
                onClick={() => setFilter(key)}
              >
                {key === 'all' ? 'All' : key === 'public' ? 'Public' : 'On device'}
                <span className="pl-seg-count">{counts[key]}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {selecting && (
        <div className="pl-bulk">
          <span>
            {chosen.size} selected
          </span>
          <button
            type="button"
            className="pl-btn pl-btn-ghost"
            onClick={() => setChosen(new Set(visible.map((p) => p.id)))}
          >
            All
          </button>
          <button
            type="button"
            className={`pl-btn pl-btn-danger${confirmBulk ? ' is-confirming' : ''}`}
            onClick={deleteChosen}
            disabled={chosen.size === 0}
          >
            {confirmBulk ? `Really delete ${chosen.size}?` : 'Delete'}
          </button>
        </div>
      )}

      {all.length === 0 ? (
        <div className="pl-empty-panel">
          <h2>No playlists yet</h2>
          <p>Start one here, or press the playlist button on any song anywhere in JACo’s and it lands in a new list.</p>
        </div>
      ) : visible.length === 0 ? (
        <div className="pl-empty-panel">
          <h2>Nothing here</h2>
          <p>{query.trim() ? `No playlist matches “${query.trim()}”.` : 'No playlists under this filter.'}</p>
        </div>
      ) : (
        <div className="pl-grid">
          {visible.map((p) => (
            <div key={p.id} className="pl-cell">
              <PlaylistTile
                playlist={p}
                playing={isPlaying(p)}
                onPlay={() => play(p)}
                selected={chosen.has(p.id)}
                onSelect={selecting ? () => toggleChosen(p.id) : undefined}
              />
              <div className="pl-cell-actions">
                {isCurrent(p) && <span className="pl-now">Playing</span>}
                <a className="pl-mini" href={`/playlist/${encodeURIComponent(playlistSlug(p))}`}>
                  Open
                </a>
                <button
                  type="button"
                  className={`pl-mini${confirmId === p.id ? ' is-danger' : ''}`}
                  onClick={() => deleteOne(p)}
                >
                  {confirmId === p.id ? 'Sure?' : 'Delete'}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
