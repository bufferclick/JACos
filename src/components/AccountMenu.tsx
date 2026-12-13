import { useEffect, useRef, useState } from 'react';
import { currentUsername, isSignedIn, onAccountChange, signOutAccount } from '../lib/account';
import { navigate, openSignIn, openProfileSettings, openSettings } from '../lib/router';
import { toast } from '../lib/toast';

/**
 * Top-right name button → menu. Exactly what a profile button should do:
 * Profile goes to your page, Settings opens the account settings sheet,
 * Sign out is at the bottom and never looks like the other two.
 */
export default function AccountMenu() {
  const [name, setName] = useState<string | null>(() => currentUsername());
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement | null>(null);

  useEffect(
    () =>
      onAccountChange(() => {
        setName(currentUsername());
        if (!isSignedIn()) setOpen(false);
      }),
    [],
  );

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (!name || !isSignedIn()) return null;

  const go = (fn: () => void) => () => {
    setOpen(false);
    fn();
  };

  return (
    <div className="account-menu-wrap" ref={wrap}>
      <button
        className={`topnav-account${open ? ' is-open' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        title="Your account"
      >
        <span className="topnav-avatar" aria-hidden="true">{name.slice(0, 1).toUpperCase()}</span>
        <span className="topnav-username">@{name}</span>
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true" className="topnav-caret">
          <path d="M2 4l3 3 3-3" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      {open && (
        <div className="account-menu" role="menu">
          <div className="account-menu-head">
            <span className="topnav-avatar" aria-hidden="true">{name.slice(0, 1).toUpperCase()}</span>
            <span>
              <span className="account-menu-name">{name}</span>
              <span className="account-menu-handle">@{name}</span>
            </span>
          </div>

          <button className="account-menu-item" role="menuitem" onClick={go(() => navigate(`/${encodeURIComponent(name)}`))}>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <circle cx="8" cy="5.6" r="2.6" />
              <path d="M2.8 13.4c.6-2.5 2.7-3.8 5.2-3.8s4.6 1.3 5.2 3.8" strokeLinecap="round" />
            </svg>
            Profile
          </button>

          <button className="account-menu-item" role="menuitem" onClick={go(() => openProfileSettings())}>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
              <circle cx="8" cy="8" r="2.1" />
              <path d="M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M12.4 3.6l-1.1 1.1M4.7 11.3l-1.1 1.1" strokeLinecap="round" />
            </svg>
            Profile settings
          </button>

          <button className="account-menu-item" role="menuitem" onClick={go(() => openSettings())}>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
              <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />
            </svg>
            App settings
          </button>

          <button className="account-menu-item" role="menuitem" onClick={go(() => navigate('/likes'))}>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <path d="M8 13.2S2.4 10 2.4 6.1A2.9 2.9 0 0 1 8 4.6a2.9 2.9 0 0 1 5.6 1.5C13.6 10 8 13.2 8 13.2Z" strokeLinejoin="round" />
            </svg>
            Your likes
          </button>

          <button className="account-menu-item" role="menuitem" onClick={go(() => navigate('/playlists'))}>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
              <path d="M2.5 4.5h8M2.5 8h8M2.5 11.5h5" />
              <path d="M13 6.2v5.1" />
              <circle cx="11.8" cy="11.6" r="1.2" fill="currentColor" stroke="none" />
            </svg>
            Your playlists
          </button>

          <button className="account-menu-item" role="menuitem" onClick={go(() => navigate('/changelog'))}>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M3.6 2.9h6.6a2.2 2.2 0 0 1 2.2 2.2v8H5.8a2.2 2.2 0 0 1-2.2-2.2z" />
              <path d="M3.6 10.9a2.2 2.2 0 0 1 2.2-2.2h6.6M6 5.6h4" />
            </svg>
            Changelog
          </button>

          <div className="account-menu-sep" />

          <button className="account-menu-item" role="menuitem" onClick={go(() => openSignIn())}>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M9.5 5.2V3.6a1 1 0 0 0-1-1H3.4a1 1 0 0 0-1 1v8.8a1 1 0 0 0 1 1h5.1a1 1 0 0 0 1-1v-1.6" />
              <path d="M6.8 8h6.6M11 5.6 13.4 8 11 10.4" />
            </svg>
            Switch account
          </button>

          <button
            className="account-menu-item is-danger"
            role="menuitem"
            onClick={go(() => {
              void signOutAccount().then(() => {
                toast('Signed out. Everything stays in this browser.');
                navigate('/');
              });
            })}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M6.4 4.4V3a1 1 0 0 1 1-1h5.1a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H7.4a1 1 0 0 1-1-1v-1.4" />
              <path d="M8.6 8H2M4.2 5.8 2 8l2.2 2.2" />
            </svg>
            Sign out
          </button>
        </div>
      )}
    </div>
  );
}
