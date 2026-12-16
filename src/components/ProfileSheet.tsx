import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { openSettings } from '../lib/router';
import { currentUsername } from '../lib/account';
import ProfileSettingsSection from './ProfileSettingsSection';

/**
 * "Profile settings" from the account menu: display name, bio, public/private —
 * and nothing else. App settings live behind their own gear icon, which this
 * sheet links to at the bottom for the people who expected it here.
 */
export default function ProfileSheet() {
  const [open, setOpen] = useState(false);
  const username = currentUsername();

  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener('jacos:open-profile', onOpen);
    return () => window.removeEventListener('jacos:open-profile', onOpen);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  if (!open || !username) return null;

  return createPortal(
    <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
      <div className="modal signin-modal" role="dialog" aria-modal="true" aria-labelledby="profile-settings-title">
        <div className="signin-hero">
          <button className="icon-btn signin-close" onClick={() => setOpen(false)} aria-label="Close">
            <svg width="18" height="18" viewBox="0 0 18 18" fill="none"><path d="M4 4l10 10M14 4L4 14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
          </button>
          <h2 id="profile-settings-title" className="signin-title">Profile settings</h2>
          <p className="signin-subtitle">How your page looks to everyone else — display name, bio and whether it is public.</p>
        </div>
        <div className="signin-body">
          <ProfileSettingsSection />
          <p className="signin-fineprint">
            Looking for cache, mirror or connection settings?{' '}
            <button
              className="linkish"
              onClick={() => {
                setOpen(false);
                openSettings();
              }}
            >
              Open app settings
            </button>
            .
          </p>
        </div>
      </div>
    </div>,
    document.body,
  );
}
