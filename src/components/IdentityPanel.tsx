import { useEffect, useState } from 'react';
import { currentUsername, isSignedIn, onAccountChange } from '../lib/account';
import { changeUsername, fetchMe, updateSessionUsername, type MeRow } from '../lib/supabase';
import { toast } from '../lib/toast';
import { forgetOwnerCache } from '../lib/owner';
import OwnerBadge from './OwnerBadge';

/**
 * Identity, in App settings: the JACo's ID, and the username change.
 *
 * The ID is a prime number and the only stable name an account has — the handle
 * can change, and when it does the old one goes back into the pool for anybody
 * to take. It is copied from here and shown nowhere else, so it never becomes a
 * URL somebody can guess at.
 */
export default function IdentityPanel() {
  const [signedIn, setSignedIn] = useState(() => isSignedIn());
  const [me, setMe] = useState<MeRow | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  /** seconds until the next change is allowed; 0 means now */
  const [wait, setWait] = useState(0);

  useEffect(() => onAccountChange(() => setSignedIn(isSignedIn())), []);

  useEffect(() => {
    if (!signedIn) {
      setMe(null);
      return;
    }
    let alive = true;
    void fetchMe().then((row) => {
      if (!alive || !row) return;
      setMe(row);
      setName(currentUsername() ?? row.username);
      setWait(row.can_change_username_in ?? 0);
    });
    return () => {
      alive = false;
    };
  }, [signedIn]);

  // the clock only needs to be right to the second, and it is a countdown
  useEffect(() => {
    if (wait <= 0) return;
    const timer = window.setInterval(() => setWait((v) => Math.max(0, v - 1)), 1000);
    return () => window.clearInterval(timer);
  }, [wait]);

  if (!signedIn) return null;

  const copyId = async () => {
    if (!me?.jaco_id) return;
    const id = String(me.jaco_id);
    try {
      await navigator.clipboard.writeText(id);
      toast(`JACo's ID copied: ${id}`);
    } catch {
      toast(id);
    }
  };

  const saveName = async () => {
    const next = name.trim().toLowerCase();
    if (!next || next === (me?.username ?? currentUsername())) return;
    setBusy(true);
    try {
      const res = await changeUsername(next);
      updateSessionUsername(res.username);
      // the owner flag is per account, but the cached answer was fetched under
      // the old name
      forgetOwnerCache();
      setMe((prev) =>
        prev
          ? { ...prev, username: res.username, username_changed_at: new Date().toISOString(), can_change_username_in: 600 }
          : prev,
      );
      setWait(600);
      setName(res.username);
      toast(`You are @${res.username} now. @${res.previous} is free for anyone to take.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not change the username.';
      // the server says how long to wait in seconds; surface it as a clock
      const seconds = /again in (\d+) seconds/.exec(msg);
      if (seconds) {
        setWait(Number(seconds[1]));
        toast(`You can change it again in ${Math.ceil(Number(seconds[1]) / 60)} minutes.`);
      } else {
        toast(msg);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <section className="modal-section">
        <h3>Account name</h3>
        <p className="modal-help">
          Change your username whenever you like, once every ten minutes. When you do, the old name goes back into
          the pool — anybody can take it.
        </p>
        <div className="field-row">
          <input
            className="text-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="new name"
            maxLength={20}
            spellCheck={false}
            autoComplete="off"
            aria-label="New username"
          />
          <button className="btn btn-dark btn-sm" disabled={busy || wait > 0} onClick={() => void saveName()}>
            {busy ? 'Saving…' : wait > 0 ? `Again in ${Math.ceil(wait / 60)}m` : 'Change'}
          </button>
        </div>
        {me?.is_site_owner && (
          <p className="modal-help" style={{ marginTop: 8 }}>
            <OwnerBadge label={me.badge} /> This account runs the site. The badge follows the account, not the
            username.
          </p>
        )}
      </section>

      <section className="modal-section">
        <h3>JACo&rsquo;s ID</h3>
        <p className="modal-help">
          Every account has a prime number that never changes, whatever the username does. It is how an account
          is actually known.
        </p>
        <div className="jaco-id-row">
          <span className="jaco-id-label">
            <strong>Just Another Copy of An ID</strong>
            <small>{me?.jaco_id ? 'Yours, permanently.' : 'Loading…'}</small>
          </span>
          <span className="jaco-id-value">{me?.jaco_id ?? '—'}</span>
          <button className="btn btn-outline btn-sm" disabled={!me?.jaco_id} onClick={() => void copyId()}>
            Copy JACo&rsquo;s ID
          </button>
        </div>
      </section>
    </>
  );
}
