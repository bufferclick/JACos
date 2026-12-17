import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { isSignedIn } from '../lib/account';
import { openSignIn } from '../lib/router';

/**
 * First-visit nudge for guests: JACo's works without an account, but an account
 * is what gives you a profile to share. Shown once (per device and per browser
 * profile), never again after a dismiss, and never to anyone already signed in.
 */
const ASKED_KEY = 'jacos:asked_account';

export default function GuestPrompt() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (isSignedIn()) return;
    let asked = true;
    try {
      asked = localStorage.getItem(ASKED_KEY) === '1';
    } catch {
      asked = true;
    }
    if (asked) return;
    // Show it as soon as the first paint is done. The old 2.6 s delay read as
    // "sometimes it takes a while" — there is nothing to wait for.
    const t = window.setTimeout(() => setOpen(true), 350);
    return () => window.clearTimeout(t);
  }, []);

  const dismiss = () => {
    try {
      localStorage.setItem(ASKED_KEY, '1');
    } catch {
      /* private mode — it will ask again next time, which is fine */
    }
    setOpen(false);
  };

  if (!open) return null;

  return createPortal(
    <div className="modal-overlay guest-overlay" onMouseDown={(e) => e.target === e.currentTarget && dismiss()}>
      <div className="modal guest-prompt" role="dialog" aria-modal="true" aria-labelledby="guest-prompt-title">
        <div className="guest-hero">
          <span className="guest-glyph" aria-hidden="true">[\\]</span>
          <h2 id="guest-prompt-title">Want a profile of your own?</h2>
          <p>
            You can listen to everything without an account. An account adds a page at
            <code>/yourname</code> you can share with friends, and keeps your likes and playlists across
            devices.
          </p>
        </div>
        <div className="guest-actions">
          <button
            className="btn btn-orange-solid"
            onClick={() => {
              dismiss();
              openSignIn();
            }}
          >
            Create an account
          </button>
          <button className="btn btn-ghost" onClick={dismiss}>
            Just keep listening
          </button>
        </div>
        <p className="guest-fine">Guest likes and playlists are temporary for this session. Sign in to save them to your account.</p>
      </div>
    </div>,
    document.body,
  );
}
