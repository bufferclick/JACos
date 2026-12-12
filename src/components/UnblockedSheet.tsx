import { createPortal } from 'react-dom';
import type { SCTrack } from '../lib/soundcloud';
import { usePlayer } from '../state/PlayerContext';
import UnblockedVersions from './UnblockedVersions';

/**
 * The "unblocks" sheet, opened from a row or a card.
 *
 * It only ever appears for songs that actually have uploaded copies (the caller
 * checks the count), so the button existing is itself the signal.
 */
export default function UnblockedSheet({
  track,
  count,
  onClose,
}: {
  track: SCTrack;
  count: number;
  onClose: () => void;
}) {
  const { playQueue } = usePlayer();

  return createPortal(
    <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal modal-sm" role="dialog" aria-modal="true" aria-label="Unblocked versions">
        <div className="modal-body">
          <div className="dl-head">
            <div>
              <h2 className="dl-title">{count} unblocked version{count === 1 ? '' : 's'}</h2>
              <p className="dl-copy">{track.title} · {track.user?.username ?? 'unknown artist'}</p>
            </div>
            <button className="icon-btn" onClick={onClose} aria-label="Close">
              <svg width="16" height="16" viewBox="0 0 18 18" fill="none">
                <path d="M4 4l10 10M14 4L4 14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              </svg>
            </button>
          </div>
          <UnblockedVersions
            title={track.title}
            artist={track.user?.username ?? ''}
            trackId={track.id}
            onPick={(picked) => {
              onClose();
              playQueue([picked], 0, { type: 'single', id: picked.id, title: picked.title });
            }}
          />
        </div>
      </div>
    </div>,
    document.body,
  );
}
