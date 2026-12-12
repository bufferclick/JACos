import { useState } from 'react';
import { resetMyData, deleteMyAccount } from '../lib/jacosSongs';
import { signOutAccount, forgetAccount } from '../lib/account';
import { toast } from '../lib/toast';
import { navigate } from '../lib/router';

type Action = 'reset' | 'delete';

/**
 * "Reset my data" and "Delete my account" — available to everyone, in their own
 * profile settings.
 *
 * Both are destructive and irreversible, so both ask **twice**: pick the action,
 * then type the word. Reset empties the account and keeps the name; delete
 * removes the account itself. Nothing happens on a single click.
 */
export default function DangerZone({ username }: { username: string }) {
  const [action, setAction] = useState<Action | null>(null);
  const [confirmWord, setConfirmWord] = useState('');
  const [busy, setBusy] = useState(false);

  const word = action === 'delete' ? 'DELETE' : 'RESET';

  const run = async () => {
    if (!action) return;
    setBusy(true);
    if (action === 'reset') {
      const ok = await resetMyData();
      setBusy(false);
      if (!ok) {
        toast('Could not reset — try again.');
        return;
      }
      // wipe this device's copy of the account too, or the reset looks fake
      window.localStorage.removeItem(`jacos:local_likes`);
      window.localStorage.removeItem(`jacos:local_playlists`);
      window.localStorage.removeItem(`jacos:recent`);
      window.dispatchEvent(new CustomEvent('jacos:library-changed'));
      setAction(null);
      setConfirmWord('');
      toast('Account reset — everything is gone, the name is still yours.');
      navigate(`/${encodeURIComponent(username)}`);
      window.location.reload();
      return;
    }
    const ok = await deleteMyAccount();
    setBusy(false);
    if (!ok) {
      toast('Could not delete the account — try again.');
      return;
    }
    forgetAccount(username);
    await signOutAccount().catch(() => undefined);
    toast('Account deleted.');
    window.localStorage.clear();
    navigate('/');
    window.location.reload();
  };

  return (
    <section className="danger-zone" aria-label="Danger zone">
      <h3 className="danger-title">Danger zone</h3>

      <div className="danger-row">
        <div>
          <strong>Reset all my data</strong>
          <p>Likes, playlists, plays, fame, uploads, notifications. The account and the name stay.</p>
        </div>
        <button
          className="btn btn-outline btn-sm"
          onClick={() => {
            setAction(action === 'reset' ? null : 'reset');
            setConfirmWord('');
          }}
        >
          {action === 'reset' ? 'Cancel' : 'Reset data'}
        </button>
      </div>

      <div className="danger-row">
        <div>
          <strong>Delete my account</strong>
          <p>The account, the name, everything on it. This cannot be undone.</p>
        </div>
        <button
          className="btn btn-outline btn-sm danger-btn"
          onClick={() => {
            setAction(action === 'delete' ? null : 'delete');
            setConfirmWord('');
          }}
        >
          {action === 'delete' ? 'Cancel' : 'Delete account'}
        </button>
      </div>

      {action && (
        <div className="danger-confirm" role="alertdialog" aria-label={`Confirm ${action}`}>
          <p>
            <strong>Last check.</strong>{' '}
            {action === 'reset'
              ? 'Everything on this account will be erased. Type'
              : 'The account will be removed permanently. Type'}{' '}
            <code>{word}</code> to continue.
          </p>
          <input
            className="text-input"
            value={confirmWord}
            onChange={(e) => setConfirmWord(e.target.value)}
            placeholder={word}
            autoComplete="off"
            spellCheck={false}
          />
          <div className="danger-actions">
            <button
              className="btn btn-ghost btn-sm"
              onClick={() => {
                setAction(null);
                setConfirmWord('');
              }}
              disabled={busy}
            >
              Keep my account
            </button>
            <button
              className="btn btn-sm danger-btn"
              onClick={() => void run()}
              disabled={busy || confirmWord.trim().toUpperCase() !== word}
            >
              {busy ? 'Working…' : action === 'reset' ? 'Reset everything' : 'Delete for good'}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
