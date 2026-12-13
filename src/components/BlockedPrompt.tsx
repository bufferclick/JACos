import { useState } from 'react';
import { createPortal } from 'react-dom';
import type { SCTrack } from '../lib/soundcloud';
import { currentUsername } from '../lib/account';
import { requestUnblock, soundcloudPageFor } from '../lib/jacosSongs';
import { toast } from '../lib/toast';

/**
 * "This song is blocked, and can't be played."
 *
 * Shown only when a song has no stream *and* nobody on JACo's has uploaded a
 * copy — a copy is played automatically and never lands here. The one thing the
 * page can offer is asking the room for an unblock, so that is what the panel
 * does: one press, everyone else hears about it, first accepted copy wins.
 */
export default function BlockedPrompt({
  track,
  onClose,
}: {
  track: Pick<SCTrack, 'id' | 'title'> & { user?: { username?: string } | null };
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const me = currentUsername();

  const ask = async () => {
    if (busy) return;
    if (!me) {
      toast('Sign in first — an unblock request is sent under your name.');
      return;
    }
    setBusy(true);
    const link = soundcloudPageFor({
      id: typeof track.id === 'number' ? track.id : 0,
      title: track.title,
      user: track.user,
    });
    const res = await requestUnblock({
      id: typeof track.id === 'number' && track.id > 0 ? track.id : null,
      title: track.title,
      artist: track.user?.username ?? null,
      link,
    });
    setBusy(false);
    if (!res.ok) {
      toast(res.error ?? 'Could not send the request.');
      return;
    }
    setSent(true);
    toast(
      res.already
        ? `Someone already asked for “${track.title}” — you will hear when it lands.`
        : `Asked the room for “${track.title}”. Anyone who uploads it gets +1 hype and +10 fame.`,
      { ttl: 7000 },
    );
  };

  return createPortal(
    <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal modal-sm" role="dialog" aria-modal="true" aria-label="This song is blocked">
        <div className="modal-body">
          <div className="dl-head">
            <div>
              <h2 className="dl-title">This song is blocked</h2>
              <p className="dl-copy">
                {track.title}
                {track.user?.username ? ` · ${track.user.username}` : ''}
              </p>
            </div>
            <button className="icon-btn" onClick={onClose} aria-label="Close">
              <svg width="16" height="16" viewBox="0 0 18 18" fill="none">
                <path d="M4 4l10 10M14 4L4 14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              </svg>
            </button>
          </div>

          <p className="blocked-copy">
            SoundCloud will not stream it, and nobody has uploaded a copy yet — so it can&rsquo;t be played.
            Ask for an unblock and anyone who has the file can stand in for it.
          </p>

          <div className="blocked-points">
            <span>Whoever uploads it gets <strong>+1 hype</strong> and <strong>+10 fame</strong>.</span>
            <span>Only the first accepted copy counts.</span>
          </div>

          <div className="blocked-actions">
            <button className="btn btn-orange-solid btn-sm" onClick={() => void ask()} disabled={busy || sent}>
              {sent ? 'Request sent' : busy ? 'Sending…' : 'Request unblock'}
            </button>
            <button className="btn btn-outline btn-sm" onClick={onClose}>
              Close
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
