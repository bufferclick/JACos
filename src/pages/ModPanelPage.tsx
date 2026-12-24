import { useEffect, useState } from 'react';
import { jacosProfilePath, useDocumentTitle, navigate } from '../lib/router';
import { getSession, getPublicProfile } from '../lib/supabase';
import { toast } from '../lib/toast';
import { modBan, modUnban } from '../lib/jacosSongs';
import { isSiteOwner } from '../lib/owner';

/**
 * `/u/<username>/mod` — the moderation panel.
 *
 * Owner-only (`@buffer`); the server enforces it too, so the page is a
 * convenience, not the lock. Account bans keep the name out of circulation, IP
 * and device bans stop the same person making a new account. Device bans are
 * keyed on a hash of a device id the browser generates, not on hardware —
 * a web page cannot read a MAC address or a serial number, and pretending
 * otherwise would be a lie.
 */
export default function ModPanelPage({ username }: { username: string }) {
  useDocumentTitle(`${username} — mod`);
  /**
   * Owner-only, by the account's flag — so renaming the account does not lock
   * the owner out of their own panel, and a new account taking the old name
   * does not inherit it.
   */
  const [isOwner, setIsOwner] = useState(false);
  useEffect(() => {
    void isSiteOwner().then(setIsOwner);
  }, []);
  const [target, setTarget] = useState<{ username: string; is_banned?: boolean } | null>(null);
  const [reason, setReason] = useState('');
  const [value, setValue] = useState('');
  const [kind, setKind] = useState<'account' | 'ip'>('account');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!isOwner) return;
    void getPublicProfile(username).then((profile) => {
      setTarget(profile ? { username: profile.username, is_banned: (profile as { is_banned?: boolean }).is_banned } : null);
    });
  }, [username, isOwner]);

  if (!isOwner) {
    return (
      <div className="page container">
        <div className="empty-state">
          <h2>Not your panel</h2>
          <p>Moderation belongs to the site owner.</p>
          <button className="btn btn-outline" onClick={() => navigate(jacosProfilePath(username))}>
            Back to profile
          </button>
        </div>
      </div>
    );
  }

  const submit = async () => {
    if (kind !== 'account' && !value.trim()) {
      toast('Enter the IP address to ban.');
      return;
    }
    setBusy(true);
    const result = await modBan(username, kind, kind === 'account' ? username : value.trim(), reason.trim());
    setBusy(false);
    if (result.ok) {
      setTarget((t) => (t ? { ...t, is_banned: kind === 'account' } : t));
      toast(`${kind === 'account' ? 'Account' : 'IP'} ban applied to ${username}.`);
    } else {
      toast(result.error, { ttl: 7000 });
    }
  };

  return (
    <div className="page container narrow mod-page">
      <header className="mod-head">
        <h1>Moderation</h1>
        <p>
          Target: <a href={jacosProfilePath(username)}>@{username}</a>
          {target?.is_banned && <span className="mod-banned"> · banned</span>}
        </p>
      </header>

      <div className="mod-kinds" role="radiogroup" aria-label="Ban kind">
        {(['account', 'ip'] as const).map((option) => (
          <button
            key={option}
            role="radio"
            aria-checked={kind === option}
            className={`mod-kind${kind === option ? ' is-active' : ''}`}
            onClick={() => setKind(option)}
          >
            <strong>{option === 'account' ? 'Account ban' : 'IP ban'}</strong>
            <small>
              {option === 'account'
                ? 'The profile shows the name with [BANNED]; it cannot sign up again under it.'
                : 'This address cannot create an account again.'}
            </small>
          </button>
        ))}
      </div>

      {kind !== 'account' && (
        <>
          <label className="upload-label" htmlFor="mod-value">IP address</label>
          <input
            id="mod-value"
            className="nlp-input"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="203.0.113.7"
            spellCheck={false}
          />
          <p className="slug-status">
            A web page cannot read an IP on its own — it has to come from the signup record on the server.
          </p>
        </>
      )}

      <label className="upload-label" htmlFor="mod-reason">Reason</label>
      <input
        id="mod-reason"
        className="nlp-input"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        placeholder="Shown to them if they ask"
      />

      <div className="upload-actions">
        <button className="btn btn-orange-solid" onClick={() => void submit()} disabled={busy}>
          {busy ? 'Applying…' : `Ban ${username}`}
        </button>
        <button
          className="btn btn-outline"
          disabled={busy}
          onClick={() => {
            void modUnban(username).then((ok) => {
              if (ok) setTarget((t) => (t ? { ...t, is_banned: false } : t));
              toast(ok ? `${username} is unbanned.` : 'Could not unban.');
            });
          }}
        >
          Lift account ban
        </button>
      </div>
    </div>
  );
}
