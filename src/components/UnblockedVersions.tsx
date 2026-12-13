import { useEffect, useState } from 'react';
import { usePlayer } from '../state/PlayerContext';
import { fmtDuration } from '../lib/format';
import { getUnblockedVersions, songToTrack, type JacosSong } from '../lib/jacosSongs';
import { hashPlaylistId } from '../lib/localLibrary';

/**
 * A row the server sent that is only *partly* usable.
 *
 * `jacos_unblocked_versions` answers with `upload_id`, but the client used to
 * keep the row's id as `song.id` — for real unblocks that arrives `undefined`,
 * and rendering the row then read `.length` of nothing and took the whole page
 * down (the "Cannot read properties of undefined (reading 'length')" crash when
 * opening unblocks). Fill in a stable id so a row can always be drawn.
 */
function normaliseSong(row: JacosSong & { upload_id?: string; id?: string }): JacosSong {
  const id = String(row.id ?? row.upload_id ?? '');
  return {
    ...row,
    id: id || `anon-${hashPlaylistId(`${row.title}|${row.username ?? ''}|${row.duration_ms ?? 0}`)}`,
    username: row.username || 'unknown',
    title: row.title || 'Untitled',
    slug: row.slug || '',
    audio_path: row.audio_path || '',
    duration_ms: Number(row.duration_ms) || 0,
    artwork_url: row.artwork_url ?? null,
    description: row.description ?? null,
  };
}
import type { SCTrack } from '../lib/soundcloud';

/**
 * "Unblocked versions" — the uploaded copies of a song SoundCloud will not play.
 *
 * When a track is blocked and somebody has uploaded their own copy, the player
 * says so and plays the copy ("*Harvey* is blocked — playing the unblocked
 * version"). This panel is the same information on demand: who uploaded it and
 * a play button. No unblocks is a normal, stated outcome, not an error.
 */
export default function UnblockedVersions({
  title,
  artist,
  trackId,
  compact = false,
  onPick,
}: {
  title: string;
  artist?: string | null;
  trackId?: number | null;
  /** row-sized version for the track page menu */
  compact?: boolean;
  /** listen to this one instead of a one-off play (the player uses this) */
  onPick?: (track: SCTrack) => void;
}) {
  const [versions, setVersions] = useState<JacosSong[] | null>(null);
  const { playQueue, current, toggle, status } = usePlayer();
  const list = Array.isArray(versions) ? versions : null;

  useEffect(() => {
    let cancelled = false;
    setVersions(null);
    void getUnblockedVersions(trackId ?? null, title, artist ?? '')
      .then((rows) => {
        if (!cancelled) setVersions(Array.isArray(rows) ? rows.map(normaliseSong) : []);
      })
      .catch(() => {
        if (!cancelled) setVersions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [title, artist, trackId]);

  if (list === null) {
    return <p className={`unblocked-note${compact ? ' is-compact' : ''}`}>Looking for unblocked versions…</p>;
  }

  if (list.length === 0) {
    return (
      <p className={`unblocked-note${compact ? ' is-compact' : ''}`}>
        No unblocked versions of this song yet. If you have a copy, upload it as an unblock and earn +10 fame
        once it is accepted.
      </p>
    );
  }

  return (
    <section className={`unblocked${compact ? ' is-compact' : ''}`} aria-label="Unblocked versions">
      <h3 className="unblocked-title">
        Unblocked versions <span className="unblocked-count">{list.length}</span>
      </h3>
      <ul className="unblocked-list">
        {list.map((song) => {
          const track = songToTrack(song);
          const playing = current?.id === track.id && status === 'playing';
          return (
            <li key={song.id} className="unblocked-row">
              <button
                type="button"
                className="unblocked-play"
                aria-label={playing ? 'Pause' : `Play the version by ${song.username}`}
                onClick={() => {
                  if (onPick) {
                    onPick(track);
                    return;
                  }
                  if (current?.id === track.id) toggle();
                  else playQueue([track], 0, { type: 'single', id: track.id, title: track.title });
                }}
              >
                {playing ? (
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1" /><rect x="14" y="5" width="4" height="14" rx="1" /></svg>
                ) : (
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13l10-6.5z" /></svg>
                )}
              </button>
              <span className="unblocked-main">
                <a className="unblocked-song" href={`/${encodeURIComponent(song.username)}/${encodeURIComponent(song.slug)}`}>
                  {song.title}
                </a>
                <a className="unblocked-by" href={`/${encodeURIComponent(song.username)}`}>
                  by {song.username}
                </a>
              </span>
              <span className="unblocked-time">{fmtDuration(song.duration_ms)}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
