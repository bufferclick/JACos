import { useEffect, useState } from 'react';
import { isSiteOwner } from '../lib/owner';
import { ownerWipeDatabase } from '../lib/supabase';
import { emptyJacosAudioBucket } from '../lib/jacosSongs';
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
type Scope = 'device' | 'database' | 'both';

export default function WipeDataPanel() {
  const [owner, setOwner] = useState(false);
  const [ownerChecked, setOwnerChecked] = useState(false);
  const [step, setStep] = useState<0 | 1 | 2 | 3>(0);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [scope, setScope] = useState<Scope>('database');
  /** what the server reported, or why it refused */
  const [report, setReport] = useState<Record<string, number> | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    void isSiteOwner().then((isOwner) => {
      setOwner(isOwner);
      setOwnerChecked(true);
    });
  }, []);

  if (!ownerChecked || !owner) return null;

  const wipe = async () => {
    setBusy(true);
    setReport(null);
    setFailure(null);
    try {
      // Server data first: profiles, libraries, visits, every other
      // account. The server refuses unless the JWT really belongs to @buffer.
      if (scope === 'database' || scope === 'both') {
        const report = await ownerWipeDatabase('WIPE JACOS');
        // The rows go in SQL; the audio files cannot (this project forbids
        // deleting `storage.objects` directly), so they go through the Storage
        // API — and if that fails the panel says so instead of leaving orphaned
        // files behind a "wiped" message.
        if (report?.storage_api_needed || (Number(report?.audio_files) || 0) > 0) {
          const audio = await emptyJacosAudioBucket().catch((err: unknown) => ({
            ok: false,
            deleted: 0,
            error: err instanceof Error ? err.message : 'Storage refused the delete.',
          }));
          setReport({ ...(report ?? {}), audio_files: audio.ok ? audio.deleted : Number(report?.audio_files) || 0 });
          if (!audio.ok) {
            toast(`The database was wiped, but the audio files were not removed (${audio.error}).`, { ttl: 10_000 });
          }
        } else {
          setReport(report ?? {});
        }
        // "fame" and "listen_seconds" are sums, not row counts — say so, or
        // "1200 fame" reads like 1200 deleted rows
        const SUM_LABELS: Record<string, string> = { fame: 'fame points', listen_seconds: 'seconds of listening' };
        const parts = Object.entries(report ?? {})
          .filter(([, v]) => Number(v) > 0)
          .map(([k, v]) => `${v} ${SUM_LABELS[k] ?? k.replace(/_/g, ' ')}`)
          .join(', ');
        const total = Object.values(report ?? {}).reduce((n, v) => n + (Number(v) || 0), 0);
        toast(
          total === 0
            ? 'The database was already empty — nothing to delete.'
            : `JACo's database wiped — ${parts || `${total} rows`}.`,
          { ttl: 8000 },
        );
        setStep(3);
      }
      if (scope === 'database') {
        // database only: keep this device's own library intact, and leave the
        // report on screen (step 3) instead of closing the panel.
        setTyped('');
        return;
      }

      // Local device: saved sessions, device preferences and caches. Account
      // library data lives on Supabase; choosing device-only does not delete it.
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
    } catch (err) {
      // Say what the server said. A silent catch here is why "I press yes and
      // nothing happens" was indistinguishable from a successful wipe.
      const message = err instanceof Error ? err.message : String(err);
      setFailure(message);
      toast(`Wipe failed: ${message}`, { ttl: 12000 });
      setStep(3);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="modal-section wipe-panel">
      <h3>Owner tools</h3>
      <p className="modal-help">
        This account runs JACo&rsquo;s, so it can wipe the data. Choose what goes — it cannot be undone.
      </p>
      <div className="wipe-scope" role="radiogroup" aria-label="What to wipe">
        {([
          ['database', 'The whole database', 'Every profile, library, play count, visit and other account — frees usernames such as Buffer.'],
          ['device', 'This device only', 'Saved sessions, device preferences and cached audio. Your account library stays in Supabase.'],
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

      {step === 3 && (failure || report) && (
        <div className={`wipe-result${failure ? ' is-error' : ''}`} role="status">
          {failure ? (
            <>
              <p className="wipe-warn">The server refused the wipe.</p>
              <pre className="wipe-report">{failure}</pre>
            </>
          ) : (
            <>
              <p className="wipe-warn">Done — the server reported:</p>
              <ul className="wipe-report-list">
                {Object.entries(report ?? {})
                  .filter(([key]) => key !== 'storage_api_needed')
                  .map(([key, value]) => (
                  <li key={key}>
                    <span>{key.replace(/_/g, ' ')}</span>
                    <strong>{String(value)}</strong>
                  </li>
                ))}
              </ul>
            </>
          )}
          <button className="btn btn-ghost btn-sm" onClick={() => setStep(0)}>Close</button>
        </div>
      )}

      {step === 2 && (
        <div className="wipe-step">
          <p className="wipe-warn">
            Verification 2 of 2 — final check.{' '}
            {scope === 'database'
              ? 'Every profile, library, play count and visit is deleted, and every account except yours.'
              : scope === 'device'
                ? 'This device loses saved sessions, preferences and cached audio; account-library data remains in Supabase.'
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
