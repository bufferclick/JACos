import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { signIn, signUp, usernameProblem, normalizeUsername, usernameTaken } from '../lib/supabase';
import {
  mergeAccountIntoLocal,
  startLibrarySync,
  stopLibrarySync,
  currentUsername,
  activeLibraryOwner,
  hasUnsavedLibraryChanges,
  rememberAccount,
  ensureCurrentAccountRemembered,
  getKnownAccounts,
  switchAccount,
  forgetAccount,
  activateAccountLibrary,
  startFreshAccountLibrary,
  keepLocalLibraryForAccount,
} from '../lib/account';
import { toast } from '../lib/toast';
import { jacosProfilePath, navigate } from '../lib/router';
import Logo from './Logo';
import { avatarOf, usePublicProfile } from '../lib/publicProfile';
import { clearLibraryMemory } from '../lib/localLibrary';

type Mode = 'signin' | 'signup';

/**
 * The account sheet. Opened from the top bar (or anywhere via
 * `jacos:open-signin`). Small on purpose: a username, a password, and — when
 * creating an account — one question about your temporary guest-session data.
 */
/**
 * The picture of an account in the switcher.
 *
 * A letter is not a profile: the list is exactly where you choose *who* you are,
 * and the only thing distinguishing two accounts was the first letter of their
 * handles. Each row now shows the picture the account chose.
 */
function SwitchAvatar({ username }: { username: string }) {
  const profile = usePublicProfile(username);
  const src = avatarOf(profile);
  if (src) {
    return <img className="switch-avatar switch-avatar-img" src={src} alt="" width={30} height={30} loading="lazy" />;
  }
  return (
    <span className="switch-avatar" aria-hidden="true">
      {username.slice(0, 1).toUpperCase()}
    </span>
  );
}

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
  const [known, setKnown] = useState(() => getKnownAccounts());
  const [switching, setSwitching] = useState<string | null>(null);
  /** 'checking' | 'free' | 'taken' | null — resolved 1s after typing stops */
  const [available, setAvailable] = useState<'checking' | 'free' | 'taken' | null>(null);

  useEffect(() => {
    const onOpen = () => {
      setOpen(true);
      // the account in use is always listed, even if it was restored from
      // storage rather than typed in this tab
      ensureCurrentAccountRemembered();
      setKnown(getKnownAccounts());
      setError(null);
      setMode('signin');
      setMerge(null);
    };
    window.addEventListener('jacos:open-signin', onOpen);
    return () => window.removeEventListener('jacos:open-signin', onOpen);
  }, []);

  // Live username check: one second after typing stops, say whether it is free.
  useEffect(() => {
    if (mode !== 'signup') {
      setAvailable(null);
      return;
    }
    const u = normalizeUsername(username);
    if (!u || usernameProblem(u)) {
      setAvailable(null);
      return;
    }
    setAvailable('checking');
    const timer = window.setTimeout(() => {
      void usernameTaken(u).then((taken) => {
        if (taken === null) setAvailable(null);
        else setAvailable(taken ? 'taken' : 'free');
      });
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [username, mode]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  if (!open) return null;

  /*
   * The three-character rule is a *signup* rule. Applying it to sign-in locked
   * out every two-character name that had already been created (`pc`, or one
   * made with the hidden `%%xx%%` form): the password was accepted, and then the
   * form said the username was too short. Signing in only needs a name and a
   * password.
   */
  const problem = mode === 'signup' ? usernameProblem(username) : null;
  const passwordProblem = password.length > 0 && password.length < 6 ? 'At least 6 characters.' : null;
  const confirmProblem = mode === 'signup' && confirm.length > 0 && confirm !== password ? 'Passwords don’t match.' : null;
  const activeLibraryOwnerNow = currentUsername() ?? activeLibraryOwner();
  const signingUpToOtherAccount = mode === 'signup'
    && activeLibraryOwnerNow !== '__guest'
    && activeLibraryOwnerNow !== normalizeUsername(username);
  const canSubmit =
    !busy &&
    username.trim().length > 0 &&
    password.length >= 6 &&
    !problem &&
    !confirmProblem &&
    (mode === 'signin' || (merge !== null && (!signingUpToOtherAccount || merge === false))) &&
    !(mode === 'signup' && available === 'taken');

  const submit = async () => {
    if (!canSubmit) return;
    const previousOwner = currentUsername();
    const libraryOwner = activeLibraryOwner();
    const sourceOwner = previousOwner ?? libraryOwner;
    const targetOwner = normalizeUsername(username);
    stopLibrarySync();
    setBusy(true);
    setError(null);
    try {
      if (mode === 'signin') {
        await signIn(username, password);
        rememberAccount(username);
        // A switch between account identities must never import one account's
        // in-memory view into another. A guest session is merged only because
        // the person explicitly signed in.
        if (sourceOwner !== '__guest' && sourceOwner !== targetOwner) clearLibraryMemory();
        activateAccountLibrary(targetOwner);
        const summary = await mergeAccountIntoLocal({
          mergeCurrentLibrary: sourceOwner === '__guest' || (sourceOwner === targetOwner && hasUnsavedLibraryChanges()),
          importPlayCounts: sourceOwner === '__guest',
        });
        startLibrarySync();
        toast(`Signed in as ${targetOwner}. ${summary}`);
        setOpen(false);
        navigate(jacosProfilePath(targetOwner));
      } else {
        await signUp(username, password);
        rememberAccount(username);
        if (merge && (sourceOwner === '__guest' || sourceOwner === targetOwner)) {
          // This is either an explicit guest-to-account import, or the same
          // account being confirmed again. Pull, merge, and confirm the server
          // write before telling the user the library came with it.
          if (sourceOwner === '__guest') keepLocalLibraryForAccount();
          else activateAccountLibrary(targetOwner);
          const summary = await mergeAccountIntoLocal({ importPlayCounts: sourceOwner === '__guest' });
          startLibrarySync();
          toast(`Account created. ${summary}`);
        } else if (sourceOwner === targetOwner) {
          // “Start from the account” must never replace a real account row with
          // an empty browser view. Reload the selected account's server library.
          clearLibraryMemory();
          activateAccountLibrary(targetOwner);
          const summary = await mergeAccountIntoLocal();
          startLibrarySync();
          toast(`Account ready. ${summary}`);
        } else {
          // Never move a different signed-in account's private library to this
          // one, even if the merge option was selected.
          startFreshAccountLibrary(targetOwner);
          startLibrarySync({ pushCurrent: true });
          toast(merge
            ? 'Account created empty — another account’s library was not transferred.'
            : 'Account created — it starts empty, as a new account should.');
        }
        setOpen(false);
        navigate(jacosProfilePath(targetOwner));
      }
    } catch (err) {
      if (currentUsername()) startLibrarySync();
      const message = err instanceof Error ? err.message : 'Something went wrong.';
      setError(
        /taken/i.test(message)
          ? 'That username is taken. Pick another — nothing was created.'
          : message,
      );
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <div className="modal-overlay signin-overlay" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
      <div className="modal signin-modal" role="dialog" aria-modal="true" aria-labelledby="signin-title">
        <div className="signin-hero">
          <div className="signin-brand">
            <Logo size={30} />
            <span className="signin-wordmark">JACo&rsquo;s</span>
          </div>
          <button className="icon-btn signin-close" onClick={() => setOpen(false)} aria-label="Close">
            <svg width="18" height="18" viewBox="0 0 18 18" fill="none"><path d="M4 4l10 10M14 4L4 14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
          </button>
          <h2 id="signin-title" className="signin-title">
            {mode === 'signin' ? 'Welcome back' : 'Claim your username'}
          </h2>
          <p className="signin-subtitle">
            {mode === 'signin'
              ? 'Sign in to keep your likes, playlists and plays in sync.'
              : 'Your profile is public by default — likes, playlists and your most-played four as the artwork.'}
          </p>
        </div>

        <div className="signin-tabs" role="tablist" aria-label="Sign in or create an account">
          <button
            role="tab"
            aria-selected={mode === 'signin'}
            className={`signin-tab${mode === 'signin' ? ' is-active' : ''}`}
            onClick={() => { setMode('signin'); setError(null); }}
          >
            Sign in
          </button>
          <button
            role="tab"
            aria-selected={mode === 'signup'}
            className={`signin-tab${mode === 'signup' ? ' is-active' : ''}`}
            onClick={() => { setMode('signup'); setError(null); setMerge(null); }}
          >
            Create account
          </button>
        </div>

        <div className="signin-body">
          {known.length > 0 && (
            <div className="switch-list" role="group" aria-label="Accounts on this device">
              <p className="switch-title">Accounts on this device</p>
              {known.map((acct) => {
                const active = currentUsername() === acct.username;
                return (
                  <div key={acct.username} className={`switch-row${active ? ' is-active' : ''}`}>
                    <button
                      className="switch-main"
                      disabled={active || switching !== null}
                      onClick={async () => {
                        setSwitching(acct.username);
                        setError(null);
                        const ok = await switchAccount(acct.username);
                        setSwitching(null);
                        if (ok) {
                          clearLibraryMemory();
                          activateAccountLibrary(acct.username);
                          const summary = await mergeAccountIntoLocal();
                          startLibrarySync();
                          toast(`Switched to @${acct.username}. ${summary}`);
                          setOpen(false);
                          navigate(jacosProfilePath(acct.username));
                        } else {
                          setMode('signin');
                          setUsername(acct.username);
                          setPassword('');
                          setError(
                            `@${acct.username}'s saved sign-in has expired — enter the password once and it will stick.`,
                          );
                        }
                      }}
                    >
                      <SwitchAvatar username={acct.username} />
                      <span className="switch-name">@{acct.username}</span>
                      {active && <span className="switch-badge">signed in</span>}
                      {switching === acct.username && <span className="btn-spinner" aria-hidden="true" />}
                    </button>
                    {!active && (
                      <button
                        className="switch-forget"
                        title={`Forget @${acct.username} on this device`}
                        aria-label={`Forget @${acct.username} on this device`}
                        onClick={() => {
                          forgetAccount(acct.username);
                          setKnown(getKnownAccounts());
                          toast(`Forgot @${acct.username} on this device.`);
                        }}
                      >
                        ✕
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {currentUsername() && (
            <p className="signin-note">
              Signed in as <strong>@{currentUsername()}</strong> — signing in again switches account.
            </p>
          )}

          <label className="field-label" htmlFor="signin-username">
            Username
            <span className="field-hint">/{(username ? normalizeUsername(username) : 'yourname')}</span>
          </label>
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
          {mode === 'signup' && !problem && available && (
            <p className={`field-note${available === 'taken' ? ' is-bad' : available === 'free' ? ' is-good' : ''}`} role="status">
              {available === 'checking' ? 'Checking…' : available === 'taken' ? 'That username is taken — try another.' : 'That username is free.'}
            </p>
          )}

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

              <div className="merge-choice" role="group" aria-label="Merge current session data">
                <p className="merge-title">
                  {signingUpToOtherAccount
                    ? 'Start this account without another account’s library?'
                    : 'Merge this session into the new account?'}
                </p>
                <p className="modal-help">
                  {signingUpToOtherAccount
                    ? `You are signed in as @${activeLibraryOwnerNow}. Account libraries stay separate; sign out first if you want to merge guest-session data into a new account.`
                    : 'Guest likes, playlists and history are temporary. Choose Merge to save them to the new account; otherwise start empty. The browser never keeps a persistent library copy.'}
                </p>
                <div className="merge-options">
                  <button
                    className={`theme-option${merge === true ? ' is-active' : ''}`}
                    onClick={() => setMerge(true)}
                    disabled={signingUpToOtherAccount}
                    aria-pressed={merge === true}
                  >
                    {signingUpToOtherAccount ? 'Cannot merge across accounts' : 'Merge my data'}
                  </button>
                  <button
                    className={`theme-option${merge === false ? ' is-active' : ''}`}
                    onClick={() => setMerge(false)}
                    aria-pressed={merge === false}
                  >
                    Start empty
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

          <p className="signin-fineprint">
            Usernames are lowercase addresses at <code>/u/username</code>. Passwords need 6 characters and nothing
            else. Signed-in likes, playlists, history and play counts are saved to Supabase; the browser only holds a
            temporary in-memory view. Offline edits are not saved locally.
          </p>
        </div>
      </div>
    </div>,
    document.body,
  );
}
