import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { SCTrack } from '../lib/soundcloud';
import { currentUsername } from '../lib/account';
import {
  getUnblockState,
  requestUnblock,
  soundcloudPageFor,
  watchUnblock,
  type UnblockState,
} from '../lib/jacosSongs';
import { toast } from '../lib/toast';

/**
 * "This song can't be played" — and what can be done about it.
 *
 * Three states, because there are three situations and saying the wrong one is
 * worse than saying nothing:
 *
 *  - **nobody has asked yet** → ask. Everyone else is notified; the first
 *    accepted copy claims it.
 *  - **you asked** → "your unblock is pending". Nothing to do but wait.
 *  - **someone else asked** → "we're working on it" with a yes/no: yes means you
 *    are told in JACo's when it lands *and* you hype whoever delivered it; no
 *    means you carry on and hear nothing.
 */
export default function BlockedPrompt({
  track,
  onClose,
}: {
  track: Pick<SCTrack, 'id' | 'title'> & {
    user?: { username?: string } | null;
    artwork_url?: string | null;
  };
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<UnblockState | null>(null);
  const [answered, setAnswered] = useState<null | boolean>(null);
  const me = currentUsername();

  const link = soundcloudPageFor({
    id: typeof track.id === 'number' ? track.id : 0,
    title: track.title,
    user: track.user,
  });
  const ref_ = {
    id: typeof track.id === 'number' && track.id > 0 ? track.id : null,
    title: track.title,
    artist: track.user?.username ?? null,
    link,
    // the request tile wears this; without it the hunt showed a blank square
    artwork_url: track.artwork_url ?? null,
  };

  // what is already happening for this song
  useEffect(() => {
    let alive = true;
    setState(null);
    void getUnblockState(ref_).then((s) => {
      if (alive) setState(s);
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [track.id, link]);

  const ask = async () => {
    if (busy) return;
    if (!me) {
      toast('Sign in first — an unblock request is sent under your name.');
      return;
    }
    setBusy(true);
    const res = await requestUnblock(ref_);
    setBusy(false);
    if (!res.ok) {
      toast(res.error ?? 'Could not send the request.');
      return;
    }
    setState((s) => ({ ...(s ?? { status: 'none', you_requested: false, watching: true }), status: s?.status === 'claimed' ? 'claimed' : 'open', you_requested: true, watching: true }));
    toast(
      res.already
        ? `You are on the list for “${track.title}” — you will hear when it lands.`
        : `Asked the room for “${track.title}”. Anyone who uploads it gets +1 hype and +10 fame.`,
      { ttl: 7000 },
    );
  };

  const answer = async (yes: boolean) => {
    setBusy(true);
    const ok = await watchUnblock(ref_, yes);
    setBusy(false);
    setAnswered(yes);
    if (!ok) {
      toast('Could not save that — try again.');
      return;
    }
    setState((s) => (s ? { ...s, watching: yes } : s));
    toast(
      yes
        ? `You will get a notification in JACo's when “${track.title}” is unblocked — and you'll hype whoever did it.`
        : 'No problem — you will not be notified about this one.',
      { ttl: 7000 },
    );
  };

  // an open or claimed request means the song is already being hunted
  const pending = state?.status === 'open' || state?.status === 'claimed';
  const mine = state?.you_requested === true;

  const closeBtn = (
    <button className="icon-btn" onClick={onClose} aria-label="Close">
      <svg width="16" height="16" viewBox="0 0 18 18" fill="none">
        <path d="M4 4l10 10M14 4L4 14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    </button>
  );

  return createPortal(
    <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal modal-sm" role="dialog" aria-modal="true" aria-label="This song is blocked">
        <div className="modal-body">
          <div className="dl-head">
            <div>
              <h2 className="dl-title">
                {pending
                  ? mine
                    ? 'Your unblock is pending'
                    : 'We are working on unblocking this song'
                  : 'This song is blocked'}
              </h2>
              <p className="dl-copy">
                {track.title}
                {track.user?.username ? ` · ${track.user.username}` : ''}
              </p>
            </div>
            {closeBtn}
          </div>

          {state === null && <p className="unblocked-note">Checking…</p>}

          {state !== null && !pending && (
            <>
              <p className="blocked-copy">
                SoundCloud will not stream it, and nobody has uploaded a copy yet — so it can&rsquo;t be played.
                Ask for an unblock and anyone who has the file can stand in for it.
              </p>
              <div className="blocked-points">
                <span>
                  Whoever uploads it gets <strong>+1 hype</strong> and <strong>+10 fame</strong>.
                </span>
                <span>Only the first accepted copy counts.</span>
              </div>
              <div className="blocked-actions">
                <button className="btn btn-orange-solid btn-sm" onClick={() => void ask()} disabled={busy}>
                  Request unblock
                </button>
                <button className="btn btn-outline btn-sm" onClick={onClose}>
                  Close
                </button>
              </div>
            </>
          )}

          {state !== null && pending && mine && (
            <>
              <p className="blocked-copy">
                You asked for “{track.title}”
                {state.fulfilled_by ? ' and someone sent a copy' : ''}. It&rsquo;s waiting to be accepted — the
                moment it is, it plays normally, and you&rsquo;ll be told here in JACo&rsquo;s.
              </p>
              <div className="blocked-points">
                <span>Status: {state.status === 'claimed' ? 'a copy is in review' : 'waiting for a copy'}</span>
                <span>
                  {state.watching
                    ? 'You are on the notify list for this one.'
                    : 'You are not on the notify list — press below to be told.'}
                </span>
              </div>
              <div className="blocked-actions">
                {!state.watching && (
                  <button className="btn btn-orange-solid btn-sm" onClick={() => void answer(true)} disabled={busy}>
                    Notify me
                  </button>
                )}
                <button className="btn btn-outline btn-sm" onClick={onClose}>
                  Close
                </button>
              </div>
            </>
          )}

          {state !== null && pending && !mine && (
            <>
              <p className="blocked-copy">
                Somebody already asked for it — {state.requester ? `@${state.requester}` : 'someone'} is waiting, and
                the first accepted copy will stand in for it. Stay tuned.
              </p>
              {answered === null ? (
                <>
                  <p className="blocked-copy">
                    Would you like to be notified when the song gets unblocked? If you say yes, you&rsquo;ll get a
                    notification in JACo&rsquo;s <strong>and</strong> you&rsquo;ll hype whoever helped unblock it.
                  </p>
                  <div className="blocked-actions">
                    <button className="btn btn-orange-solid btn-sm" onClick={() => void answer(true)} disabled={busy}>
                      Yes, notify me
                    </button>
                    <button className="btn btn-outline btn-sm" onClick={() => void answer(false)} disabled={busy}>
                      No thanks
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div className="blocked-points">
                    <span>
                      {answered
                        ? 'You will get a notification in JACo’s when it is accepted — and you will hype whoever unblocked it.'
                        : 'You will not be notified about this one.'}
                    </span>
                  </div>
                  <div className="blocked-actions">
                    <button className="btn btn-outline btn-sm" onClick={onClose}>
                      Close
                    </button>
                  </div>
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
