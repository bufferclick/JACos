import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { usePlayer } from '../state/PlayerContext';
import { artwork } from '../lib/soundcloud';
import { fmtDuration } from '../lib/format';
import type { SCTrack } from '../lib/soundcloud';

/**
 * Up next — the second half of the queue, visible and editable.
 *
 * The list is persisted, so a hand-built queue survives a reload, and it is
 * what plays once the current list runs out.
 */
export default function QueuePanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { upNext, removeFromQueue, jumpTo, clearUpNext, current, queue, index } = usePlayer();
  const [tab, setTab] = useState<'next' | 'rest'>('next');

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const rest = queue.slice(index + 1);

  return createPortal(
    <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal queue-modal" role="dialog" aria-modal="true" aria-label="Up next">
        <div className="modal-head">
          <h2>Up next</h2>
          <div className="queue-head-actions">
            {tab === 'next' && upNext.length > 0 && (
              <button className="btn btn-ghost btn-sm" onClick={clearUpNext}>Clear</button>
            )}
            <button className="icon-btn" onClick={onClose} aria-label="Close up next">
              <svg width="18" height="18" viewBox="0 0 18 18" fill="none"><path d="M4 4l10 10M14 4L4 14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
            </button>
          </div>
        </div>

        <div className="queue-tabs" role="tablist">
          <button role="tab" aria-selected={tab === 'next'} className={`queue-tab${tab === 'next' ? ' is-active' : ''}`} onClick={() => setTab('next')}>
            Queued <span>{upNext.length}</span>
          </button>
          <button role="tab" aria-selected={tab === 'rest'} className={`queue-tab${tab === 'rest' ? ' is-active' : ''}`} onClick={() => setTab('rest')}>
            Later in this list <span>{rest.length}</span>
          </button>
        </div>

        <div className="modal-body queue-body">
          {current && (
            <div className="queue-now">
              <span className="queue-now-label">Now playing</span>
              <QueueRow track={current} muted />
            </div>
          )}

          {tab === 'next' ? (
            upNext.length === 0 ? (
              <div className="empty-panel queue-empty">
                <h2>Nothing queued</h2>
                <p>Use “Play next” or “Add to queue” from any track’s … menu.</p>
              </div>
            ) : (
              <ul className="queue-list">
                {upNext.map((track, i) => (
                  <li key={`${track.id}-${i}`}>
                    <QueueRow
                      track={track}
                      onPlay={() => { jumpTo(i); onClose(); }}
                      onRemove={() => removeFromQueue(i)}
                    />
                  </li>
                ))}
              </ul>
            )
          ) : rest.length === 0 ? (
            <div className="empty-panel queue-empty">
              <h2>End of the list</h2>
              <p>This is the last track of what you started.</p>
            </div>
          ) : (
            <ul className="queue-list">
              {rest.map((track, i) => (
                <li key={`${track.id}-${i}`}>
                  <QueueRow track={track} muted />
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

function QueueRow({
  track,
  onPlay,
  onRemove,
  muted,
}: {
  track: SCTrack;
  onPlay?: () => void;
  onRemove?: () => void;
  muted?: boolean;
}) {
  const art = artwork(track.artwork_url, 't120x120');
  return (
    <div className={`queue-row${muted ? ' is-muted' : ''}`}>
      <button
        type="button"
        className="queue-row-main"
        onClick={onPlay}
        disabled={!onPlay}
        title={onPlay ? `Play ${track.title}` : track.title}
      >
        <span className="queue-art">
          {art ? <img src={art} alt="" width={40} height={40} loading="lazy" /> : <span className="queue-art-fallback" aria-hidden="true">{track.title.slice(0, 1).toUpperCase()}</span>}
        </span>
        <span className="queue-meta">
          <span className="queue-title">{track.title}</span>
          <span className="queue-sub">{track.user?.username ?? 'Unknown artist'}</span>
        </span>
        <span className="queue-time">{fmtDuration(track.duration)}</span>
      </button>
      {onRemove && (
        <button className="track-action" onClick={onRemove} aria-label={`Remove ${track.title} from the queue`} title="Remove">
          <svg viewBox="0 0 18 18" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true"><path d="M5 5l8 8M13 5l-8 8" /></svg>
        </button>
      )}
    </div>
  );
}
