import { useState } from 'react';
import { currentUsername } from '../lib/account';
import { ownerWipeDatabase } from '../lib/supabase';
import { toast } from '../lib/toast';

/**
 * Owner-only nuclear option.
 *
 * Visible only for @buffer — not "disabled for everyone else"; the section is
 * not rendered at all, so no other account can even see that it exists.
 *
 * Two confirmations are required (a typed word, then a final press), because a
 * single mis-click here destroys every account and every library.
 */
const OWNER = 'buffer';

type Scope = 'device' | 'database' | 'both';

export default function WipeDataPanel() {
  const me = currentUsername();
  const [step, setStep] = useState<0 | 1 | 2>(0);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [scope, setScope] = useState<Scope>('database');

  if (me !== OWNER) return null;

  const wipe = async () => {
    setBusy(true);
    try {
      // Server data first: profiles, libraries, visits, presence, every other
      // account. The server refuses unless the JWT really belongs to @buffer.
      if (scope === 'database' || scope === 'both') {
        const report = await ownerWipeDatabase('WIPE JACOS');
        const parts = Object.entries(report ?? {}).map(([k, v]) => `${v} ${k}`).join(', ');
        toast(`JACo's database wiped${parts ? ` — ${parts}` : ''}.`, { ttl: 8000 });
      }
      if (scope === 'database') {
        // database only: keep this device's own library intact
        setStep(0);
        setTyped('');
        return;
      }

      // Local device: everything JACos wrote, including account snapshots.
      const keys: string[] = [];
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i);
        if (key && key.startsWith('jacos:')) keys.push(key);
      }
      for (const key of keys) localStorage.removeItem(key);

      // Caches (audio + app shell).
      if ('caches' in window) {
        const names = await caches.keys();
        await Promise.all(names.map((n) => caches.delete(n).catch(() => false)));
      }
      // Service worker registrations, so the old shell cannot come back.
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister().catch(() => false)));
      }
      toast('All JACos data on this device has been wiped.', { ttl: 6000 });
      try {
        localStorage.removeItem('jacos:asked_account');
      } catch {
        /* ignore */
      }
      setStep(0);
      setTyped('');
      window.setTimeout(() => window.location.replace('/'), 800);
    } catch {
      toast('Wipe failed part-way — try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="modal-section wipe-panel">
      <h3>Owner tools</h3>
      <p className="modal-help">
        This account (<code>@{OWNER}</code>) can wipe JACo&rsquo;s data. Choose what goes — it cannot be undone.
      </p>
      <div className="wipe-scope" role="radiogroup" aria-label="What to wipe">
        {([
          ['database', 'The whole database', 'Every profile, library, play count, visit and other account — frees usernames such as Buffer.'],
          ['device', 'This device only', 'Likes, playlists, history, saved sessions and cached audio in this browser.'],
          ['both', 'Database and this device', 'Everything, everywhere.'],
        ] as [Scope, string, string][]).map(([id, label, desc]) => (
          <label key={id} className={`wipe-option${scope === id ? ' is-active' : ''}`}>
            <input
              type="radio"
              name="wipe-scope"
              checked={scope === id}
              onChange={() => setScope(id)}
            />
            <span>
              <strong>{label}</strong>
              <span className="wipe-option-desc">{desc}</span>
            </span>
          </label>
        ))}
      </div>

      {step === 0 && (
        <button className="btn btn-ghost btn-sm wipe-start" onClick={() => setStep(1)}>
          Wipe all JACos data…
        </button>
      )}

      {step === 1 && (
        <div className="wipe-step">
          <p className="wipe-warn">Verification 1 of 2 — type <strong>WIPE</strong> to continue.</p>
          <input
            className="text-input"
            value={typed}
            onChange={(e) => setTyped(e.target.value.toUpperCase())}
            placeholder="WIPE"
            aria-label="Type WIPE to confirm"
            autoFocus
          />
          <div className="field-row" style={{ marginTop: 10 }}>
            <button className="btn btn-ghost btn-sm" onClick={() => { setStep(0); setTyped(''); }}>
              Cancel
            </button>
            <button className="btn btn-orange-solid btn-sm" disabled={typed !== 'WIPE'} onClick={() => setStep(2)}>
              Continue
            </button>
          </div>
        </div>
      )}

      {step === 2 && (
        <div className="wipe-step">
          <p className="wipe-warn">
            Verification 2 of 2 — final check.{' '}
            {scope === 'database'
              ? 'Every profile, library, play count and visit is deleted, and every account except yours.'
              : scope === 'device'
                ? 'This browser loses its likes, playlists, history and cached audio.'
                : 'The whole database and this device are cleared.'}
          </p>
          <div className="field-row" style={{ marginTop: 10 }}>
            <button className="btn btn-ghost btn-sm" onClick={() => setStep(0)} disabled={busy}>
              Cancel
            </button>
            <button className="btn btn-danger btn-sm" onClick={() => void wipe()} disabled={busy}>
              {busy ? 'Wiping…' : 'Yes, wipe everything'}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
