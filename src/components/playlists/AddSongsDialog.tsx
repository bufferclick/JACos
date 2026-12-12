import { useEffect, useRef, useState } from 'react';
import { addTrackToLocalPlaylist } from '../../lib/localLibrary';
import { searchTracks, artwork, type SCTrack } from '../../lib/soundcloud';
import { fmtDuration } from '../../lib/format';
import { toast } from '../../lib/toast';
import Artwork from '../Artwork';
import PlaylistDialog from './PlaylistDialog';

/**
 * "Add songs" — search SoundCloud from inside the playlist and append what you
 * pick, without leaving the page. Results stay on screen so you can add several
 * in a row; the row says "Added" afterwards rather than vanishing.
 */
export default function AddSongsDialog({
  playlistId,
  existingIds,
  open,
  onClose,
}: {
  playlistId: string;
  existingIds: number[];
  open: boolean;
  onClose: () => void;
}) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<SCTrack[]>([]);
  const [state, setState] = useState<'idle' | 'searching' | 'done' | 'error'>('idle');
  const [added, setAdded] = useState<Set<number>>(new Set());
  const seq = useRef(0);

  useEffect(() => {
    if (!open) return;
    setQ('');
    setResults([]);
    setState('idle');
    setAdded(new Set());
  }, [open]);

  useEffect(() => {
    if (!open || !q.trim()) {
      setState('idle');
      setResults([]);
      return;
    }
    const mine = ++seq.current;
    setState('searching');
    const t = window.setTimeout(() => {
      void searchTracks(q.trim())
        .then((res) => {
          if (seq.current !== mine) return;
          setResults(res.items);
          setState('done');
        })
        .catch(() => {
          if (seq.current !== mine) return;
          setResults([]);
          setState('error');
        });
    }, 320);
    return () => window.clearTimeout(t);
  }, [q, open]);

  const add = (track: SCTrack) => {
    if (added.has(track.id) || existingIds.includes(track.id)) {
      toast('Already in this playlist.');
      return;
    }
    const result = addTrackToLocalPlaylist(playlistId, track);
    if (result === 'added') {
      setAdded((prev) => new Set(prev).add(track.id));
      toast(`Added “${track.title}”.`);
    } else if (result === 'full') toast('This playlist is full (500 songs).');
    else toast('Could not add that song.');
  };

  return (
    <PlaylistDialog
      open={open}
      onClose={onClose}
      title="Add songs"
      subtitle="Search SoundCloud — tap a result to add it to the end of this playlist"
      footer={
        <button type="button" className="pl-btn pl-btn-primary" onClick={onClose}>
          Done
        </button>
      }
    >
      <label className="pl-field">
        <span className="pl-field-label">Search</span>
        <input
          className="pl-input"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Song, artist, anything"
          aria-label="Search songs to add"
          spellCheck={false}
          autoFocus
          autoComplete="off"
        />
      </label>

      {state === 'searching' && <p className="pl-hint">Searching…</p>}
      {state === 'error' && <p className="pl-hint pl-hint-invalid">SoundCloud did not answer. Try again.</p>}
      {state === 'done' && results.length === 0 && <p className="pl-hint">Nothing found for “{q.trim()}”.</p>}

      {results.length > 0 && (
        <ul className="pl-results">
          {results.map((track) => {
            const isIn = added.has(track.id) || existingIds.includes(track.id);
            return (
              <li key={track.id}>
                <button
                  type="button"
                  className={`pl-result${isIn ? ' is-added' : ''}`}
                  onClick={() => add(track)}
                  disabled={isIn}
                >
                  <Artwork src={artwork(track.artwork_url, 't120x120')} title={track.title} size={38} />
                  <span className="pl-result-text">
                    <span className="pl-result-title">{track.title}</span>
                    <span className="pl-result-artist">{track.user?.username ?? 'Unknown artist'}</span>
                  </span>
                  <span className="pl-result-time">{fmtDuration(track.duration)}</span>
                  <span className="pl-result-add" aria-hidden="true">
                    {isIn ? (
                      <svg viewBox="0 0 16 16" width="14" height="14" fill="none">
                        <path d="M3 8.5 6.3 12 13 4.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    ) : (
                      <svg viewBox="0 0 16 16" width="14" height="14" fill="none">
                        <path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
                      </svg>
                    )}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </PlaylistDialog>
  );
}
