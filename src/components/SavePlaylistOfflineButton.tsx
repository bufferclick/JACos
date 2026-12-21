import { useEffect, useMemo, useRef, useState } from 'react';
import { saveTrackOffline, type DownloadResult } from '../lib/download';
import { toast } from '../lib/toast';
import type { SCTrack } from '../lib/soundcloud';

interface OfflineFailure {
  track: SCTrack;
  reason: string;
}

type SaveState =
  | { status: 'idle' }
  | { status: 'saving'; done: number; total: number; currentTitle: string; source: string; saved: number }
  | { status: 'done'; saved: number; total: number; failed: OfflineFailure[] };

/** Pin every unique track in this playlist in the device-local audio cache. */
export default function SavePlaylistOfflineButton({ tracks }: { tracks: SCTrack[] }) {
  const uniqueTracks = useMemo(() => {
    const byId = new Map<number, SCTrack>();
    for (const track of tracks) {
      if (track && Number.isFinite(track.id) && track.id > 0 && !byId.has(track.id)) byId.set(track.id, track);
    }
    return [...byId.values()];
  }, [tracks]);
  const trackKey = uniqueTracks.map(({ id }) => id).sort((a, b) => a - b).join(',');
  const [state, setState] = useState<SaveState>({ status: 'idle' });
  const runId = useRef(0);
  const trackKeyRef = useRef(trackKey);
  const saving = state.status === 'saving';
  const complete = state.status === 'done' && state.failed.length === 0 && state.saved === state.total;

  // A local playlist can change while this control is mounted. Keep completion
  // state tied to the actual set of track IDs, but not their display order.
  useEffect(() => {
    if (trackKeyRef.current === trackKey) return;
    trackKeyRef.current = trackKey;
    runId.current += 1;
    setState({ status: 'idle' });
  }, [trackKey]);

  useEffect(() => () => {
    runId.current += 1;
  }, []);

  const savePlaylist = async () => {
    if (saving || complete || uniqueTracks.length === 0) return;
    const retrying = state.status === 'done' && state.failed.length > 0;
    const previouslySaved = retrying ? state.saved : 0;
    const work = retrying ? state.failed.map(({ track }) => track) : uniqueTracks;
    const total = uniqueTracks.length;
    const run = ++runId.current;
    const isActive = () => runId.current === run && trackKeyRef.current === trackKey;
    const failures: OfflineFailure[] = [];
    let saved = previouslySaved;

    setState({
      status: 'saving',
      done: 0,
      total: work.length,
      currentTitle: work[0]?.title ?? '',
      source: '',
      saved,
    });

    for (const [index, track] of work.entries()) {
      if (!isActive()) return;
      setState((previous) => previous.status === 'saving' && isActive()
        ? { ...previous, done: index, currentTitle: track.title, source: '' }
        : previous);

      let result: DownloadResult;
      try {
        result = await saveTrackOffline(track, (source) => {
          if (!isActive()) return;
          setState((previous) => previous.status === 'saving' && isActive() ? { ...previous, source } : previous);
        });
      } catch {
        result = { ok: false, reason: 'Could not save this track right now.' };
      }
      if (!isActive()) return;

      if (result.ok) saved += 1;
      else failures.push({ track, reason: result.reason });

      setState((previous) => previous.status === 'saving' && isActive()
        ? { ...previous, done: index + 1, saved }
        : previous);
    }

    if (!isActive()) return;
    setState({ status: 'done', saved, total, failed: failures });
    if (failures.length === 0) {
      toast(`Saved all ${saved} playlist tracks for offline play.`, { ttl: 6000 });
    } else {
      toast(`Saved ${saved} of ${total} tracks offline; ${failures.length} could not be saved.`, { ttl: 7000 });
    }
  };

  const buttonText = saving
    ? `Saving ${Math.min(state.done + 1, state.total)} of ${state.total}…`
    : complete
      ? 'Saved for offline play'
      : state.status === 'done' && state.failed.length > 0
        ? `Retry ${state.failed.length} failed track${state.failed.length === 1 ? '' : 's'}`
        : 'Download playlist offline';

  return (
    <>
      <button
        className="btn btn-outline btn-block"
        type="button"
        onClick={() => void savePlaylist()}
        disabled={uniqueTracks.length === 0 || saving || complete}
        title="Save every playlist track in this device’s offline audio cache"
      >
        {buttonText}
      </button>

      {saving && state.status === 'saving' && (
        <div className="playlist-offline-status" role="status" aria-live="polite">
          <progress aria-label="Playlist offline save progress" value={state.done} max={state.total} />
          <span>
            Saving “{state.currentTitle}”{state.source ? ` via ${state.source}` : ''} · {state.saved} saved so far.
          </span>
        </div>
      )}

      {state.status === 'done' && (
        <div className={`playlist-offline-status${state.failed.length > 0 ? ' is-error' : ''}`} role="status">
          <span>{state.saved} of {state.total} tracks saved to this device for offline play.</span>
          {state.failed.length > 0 && (
            <details>
              <summary>{state.failed.length} track{state.failed.length === 1 ? '' : 's'} need another try</summary>
              <ul>
                {state.failed.map(({ track, reason }) => <li key={track.id}><strong>{track.title}</strong>: {reason}</li>)}
              </ul>
            </details>
          )}
        </div>
      )}
    </>
  );
}
