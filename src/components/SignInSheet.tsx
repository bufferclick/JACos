import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { signIn, signUp, usernameProblem, normalizeUsername } from '../lib/supabase';
import { mergeAccountIntoLocal, startLibrarySync, currentUsername } from '../lib/account';
import { toast } from '../lib/toast';
import { navigate } from '../lib/router';

type Mode = 'signin' | 'signup';

/**
 * The account sheet. Opened from the top bar (or anywhere via
 * `jacos:open-signin`). Small on purpose: a username, a password, and — when
 * creating an account — one question about your existing local data.
 */
export default function SignInSheet() {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<Mode>('signin');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  /** null = not asked yet (signup only), true = merge, false = start clean */
  const [merge, setMerge] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onOpen = () => {
      setOpen(true);
      setError(null);
      setMode('signin');
      setMerge(null);
    };
    window.addEventListener('jacos:open-signin', onOpen);
    return () => window.removeEventListener('jacos:open-signin', onOpen);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  if (!open) return null;

  const problem = mode === 'signup' ? usernameProblem(username) : null;
  const passwordProblem = password.length > 0 && password.length < 6 ? 'At least 6 characters.' : null;
  const confirmProblem = mode === 'signup' && confirm.length > 0 && confirm !== password ? 'Passwords don’t match.' : null;
  const canSubmit = !busy && username.trim().length > 0 && password.length >= 6 && !problem && !confirmProblem && (mode === 'signin' || merge !== null);

  const submit = async () => {
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    try {
      if (mode === 'signin') {
        await signIn(username, password);
        startLibrarySync();
        // Signing in offers the merge too — it only ever *adds* to this browser.
        const summary = await mergeAccountIntoLocal();
        toast(`Signed in as ${normalizeUsername(username)}. ${summary}`);
        setOpen(false);
        navigate(`/${normalizeUsername(username)}`);
      } else {
        await signUp(username, password);
        startLibrarySync();
        const summary = await mergeAccountIntoLocal();
        toast(
          merge
            ? `Account created. ${summary}`
            : `Account created — this browser’s likes and playlists are now mirrored to it.`,
        );
        setOpen(false);
        navigate(`/${normalizeUsername(username)}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
      <div className="modal signin-modal" role="dialog" aria-modal="true" aria-label={mode === 'signin' ? 'Sign in' : 'Create an account'}>
        <div className="modal-head">
          <h2>{mode === 'signin' ? 'Sign in' : 'Create your JACo’s account'}</h2>
          <button className="icon-btn" onClick={() => setOpen(false)} aria-label="Close">
            <svg width="18" height="18" viewBox="0 0 18 18" fill="none"><path d="M4 4l10 10M14 4L4 14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
          </button>
        </div>

        <div className="modal-body signin-body">
          <p className="modal-help">
            Your profile lives at <code>/username</code> — public by default, with your likes, playlists and the
            four tracks you play most.
            {currentUsername() ? ` You are signed in as ${currentUsername()}.` : ''}
          </p>

          <label className="field-label" htmlFor="signin-username">Username</label>
          <input
            id="signin-username"
            className="text-input"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="yourname"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
          />
          {problem && <p className="field-error">{problem}</p>}

          <label className="field-label" htmlFor="signin-password">Password</label>
          <input
            id="signin-password"
            className="text-input"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="at least 6 characters"
            autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
            onKeyDown={(e) => e.key === 'Enter' && mode === 'signin' && void submit()}
          />
          {passwordProblem && <p className="field-error">{passwordProblem}</p>}

          {mode === 'signup' && (
            <>
              <label className="field-label" htmlFor="signin-confirm">Repeat password</label>
              <input
                id="signin-confirm"
                className="text-input"
                type="password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                placeholder="same again"
                autoComplete="new-password"
              />
              {confirmProblem && <p className="field-error">{confirmProblem}</p>}

              <div className="merge-choice" role="group" aria-label="Merge local data">
                <p className="merge-title">Merge current data with new account?</p>
                <p className="modal-help">
                  This browser already has likes, playlists and history. Merging keeps them and mirrors them to
                  the account. Nothing is ever deleted either way.
                </p>
                <div className="merge-options">
                  <button
                    className={`theme-option${merge === true ? ' is-active' : ''}`}
                    onClick={() => setMerge(true)}
                    aria-pressed={merge === true}
                  >
                    Merge my data
                  </button>
                  <button
                    className={`theme-option${merge === false ? ' is-active' : ''}`}
                    onClick={() => setMerge(false)}
                    aria-pressed={merge === false}
                  >
                    Start from the account
                  </button>
                </div>
                {merge === null && <p className="field-error">Pick one to continue.</p>}
              </div>
            </>
          )}

          {error && <p className="signin-error" role="alert">{error}</p>}

          <button className="btn btn-orange-solid btn-block signin-submit" onClick={() => void submit()} disabled={!canSubmit}>
            {busy ? <span className="btn-spinner" aria-hidden="true" /> : null}
            {busy ? 'Working…' : mode === 'signin' ? 'Sign in' : 'Create account'}
          </button>

          <p className="signin-switch">
            {mode === 'signin' ? (
              <>No account yet?{' '}
                <button className="linkish" onClick={() => { setMode('signup'); setError(null); setMerge(null); }}>Create one</button>
              </>
            ) : (
              <>Already have one?{' '}
                <button className="linkish" onClick={() => { setMode('signin'); setError(null); }}>Sign in</button>
              </>
            )}
          </p>
        </div>
      </div>
    </div>,
    document.body,
  );
}
