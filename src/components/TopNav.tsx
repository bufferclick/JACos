import { useEffect, useState } from 'react';
import Logo from './Logo';
import GitHubMark from './GitHubMark';
import SettingsModal from './SettingsModal';
import { parseQuery, looksLikeSoundCloudInput, mentionTarget } from '../lib/query';
import { resolveUrl, ClientIdUnavailableError, ApiError } from '../lib/soundcloud';
import { navigate } from '../lib/router';
import { toast } from '../lib/toast';
import { getThemePref, setThemePref, type ThemePref } from '../lib/theme';
import { openSignIn } from '../lib/router';
import { currentUsername, isSignedIn, onAccountChange } from '../lib/account';
import AccountMenu from './AccountMenu';
import NotificationsBell from './NotificationsBell';
import MobileMenu from './MobileMenu';
import InstallAppButton from './InstallAppButton';
import MemoryUsageIndicator from './MemoryUsageIndicator';
import CreatePlaylistModal from './CreatePlaylistModal';
import { playlistSlug } from '../lib/localLibrary';
import type { LocalPlaylist } from '../lib/localLibrary';

export const GITHUB_URL = 'https://github.com/bufferclick/JACos';

export default function TopNav() {
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<'account' | null>(null);
  const [theme, setTheme] = useState<ThemePref>(() => getThemePref());
  const [signedIn, setSignedIn] = useState(() => isSignedIn());
  /** the phone menu, and the "new playlist" sheet it can open */
  const [menuOpen, setMenuOpen] = useState(false);
  const [newPlaylistOpen, setNewPlaylistOpen] = useState(false);
  const me = currentUsername();

  useEffect(() => onAccountChange(() => setSignedIn(isSignedIn())), []);

  useEffect(() => {
    const open = (e: Event) => {
      const section = (e as CustomEvent<{ section?: 'account' }>).detail?.section;
      setSettingsSection(section ?? null);
      setSettingsOpen(true);
    };
    window.addEventListener('jacos:open-settings', open);
    return () => window.removeEventListener('jacos:open-settings', open);
  }, []);

  const submit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) return;
    // @name → JACo's profile, @@name → the SoundCloud artist
    const mention = mentionTarget(trimmed);
    if (mention) {
      setQuery('');
      navigate(
        mention.kind === 'jacos'
          ? `/${encodeURIComponent(mention.name.toLowerCase())}`
          : `/soundcloud/${encodeURIComponent(mention.name)}`,
      );
      return;
    }
    // plain words search SoundCloud; URLs and @handles resolve
    if (!looksLikeSoundCloudInput(trimmed)) {
      setQuery('');
      navigate(`/search/${encodeURIComponent(trimmed)}`);
      return;
    }
    const parsed = parseQuery(trimmed);
    if (parsed.kind !== 'url') {
      toast('That doesn’t look like a SoundCloud URL.');
      return;
    }
    setBusy(true);
    try {
      const target = await resolveUrl(parsed.url);
      if (target.kind === 'user') navigate(`/soundcloud/${encodeURIComponent(target.user.permalink)}`);
      else if (target.kind === 'playlist') navigate(`/playlist/${target.playlist.id}`);
      else if (target.kind === 'track') {
        const uploader = target.track.user?.permalink;
        if (uploader) {
          toast('That was a single track — opened its uploader instead.');
          navigate(`/soundcloud/${encodeURIComponent(uploader)}`);
        } else {
          toast('That URL is a single track. Paste a profile or playlist URL.');
        }
      } else {
        toast('Could not resolve that URL.');
      }
      setQuery('');
    } catch (err) {
      if (err instanceof ClientIdUnavailableError || (err instanceof ApiError && [0, 401, 403].includes(err.status))) {
        toast('Couldn’t load this from SoundCloud. Open Settings to fix the connection.', {
          actionLabel: 'Settings',
          onAction: () => setSettingsOpen(true),
        });
      } else {
        toast(err instanceof Error ? err.message : 'Could not resolve that URL.');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <header className="topnav">
        <div className="topnav-inner">
          {/* phones: the rail's whole list, one tap away */}
          <button
            className="icon-btn topnav-menu"
            onClick={() => setMenuOpen(true)}
            aria-label="Menu"
            title="Menu"
            aria-expanded={menuOpen}
          >
            <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
              <path d="M3 5.5h14M3 10h14M3 14.5h14" />
            </svg>
          </button>
          <Logo size={40} />
          <div className="v1-announcement" role="group" aria-label="JACos v1 release announcement">
            <span className="v1-confetti" aria-hidden="true">
              <i /><i /><i /><i /><i />
            </span>
            <strong>Update v1 releases!</strong>
            <a href="/changelog">View changes</a>
          </div>
          <form className="search" role="search" onSubmit={(e) => void submit(e)}>
            <svg className="search-icon" width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <circle cx="7" cy="7" r="5.2" stroke="currentColor" strokeWidth="1.6" />
              <path d="m11.2 11.2 3.4 3.4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search, paste a URL, or type @name · @@artist"
              aria-label="Search SoundCloud, paste a URL, or type @name for a JACo's profile and @@artist for a SoundCloud artist"
              spellCheck={false}
              autoComplete="off"
              enterKeyHint="go"
            />
            {busy && <span className="search-spinner" aria-hidden="true" />}
          </form>

          <div className="topnav-right">
            <MemoryUsageIndicator />
            <span className="topnav-get-app"><InstallAppButton /></span>
            {signedIn && me ? (
              <a className="btn btn-orange-solid btn-sm topnav-upload" href="/upload" title="Upload a song to JACo’s">
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path d="M8 11V2.6M4.8 5.8 8 2.6l3.2 3.2" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
                  <path d="M2.4 11.2v1.6c0 .6.5 1.1 1.1 1.1h9c.6 0 1.1-.5 1.1-1.1v-1.6" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
                </svg>
                <span>Upload</span>
              </a>
            ) : null}
            {signedIn && me ? <NotificationsBell /> : null}
            {signedIn && me ? (
              <AccountMenu />
            ) : (
              <button className="btn btn-ghost btn-sm topnav-signin" onClick={() => openSignIn()}>
                Sign in
              </button>
            )}
            <button
              className="icon-btn theme-btn"
              onClick={() => {
                const order: ThemePref[] = ['system', 'light', 'dark'];
                const next = order[(order.indexOf(theme) + 1) % order.length];
                setThemePref(next);
                setTheme(next);
              }}
              aria-label={`Theme: ${theme}. Click to change.`}
              title={`Theme: ${theme} (click to cycle system / light / dark)`}
            >
              {theme === 'dark' ? (
                <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M16.2 12.4A7 7 0 0 1 7.6 3.8a7 7 0 1 0 8.6 8.6Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round"/></svg>
              ) : (
                <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true"><circle cx="10" cy="10" r="4.1" stroke="currentColor" strokeWidth="1.5"/><path d="M10 1.5v2.4M10 16.1v2.4M1.5 10h2.4M16.1 10h2.4M4 4l1.7 1.7M14.3 14.3 16 16M4 16l1.7-1.7M14.3 5.7 16 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/></svg>
              )}
            </button>
            <a className="btn btn-github topnav-github" href={GITHUB_URL} target="_blank" rel="noreferrer" title="View the source on GitHub">
              <GitHubMark size={17} />
              <span>View on GitHub</span>
            </a>
            <button className="icon-btn settings-btn" onClick={() => setSettingsOpen(true)} aria-label="Settings" title="Settings">
              <svg width="19" height="19" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                <path d="M10 12.6a2.6 2.6 0 1 0 0-5.2 2.6 2.6 0 0 0 0 5.2Z" stroke="currentColor" strokeWidth="1.5" />
                <path d="M16.4 12.3a1.6 1.6 0 0 0 .32 1.76l.06.06a1.9 1.9 0 0 1-2.7 2.7l-.06-.06a1.6 1.6 0 0 0-1.76-.32 1.6 1.6 0 0 0-.96 1.46v.17a1.9 1.9 0 0 1-3.8 0v-.26a1.6 1.6 0 0 0-.96-1.46 1.6 1.6 0 0 0-1.76.32l-.06.06a1.9 1.9 0 1 1-2.7-2.7l.06-.06a1.6 1.6 0 0 0 .32-1.76 1.6 1.6 0 0 0-1.46-.96h-.17a1.9 1.9 0 0 1 0-3.8h.26a1.6 1.6 0 0 0 1.46-.96 1.6 1.6 0 0 0-.32-1.76l-.06-.06a1.9 1.9 0 1 1 2.7-2.7l.06.06a1.6 1.6 0 0 0 1.76.32h.08a1.6 1.6 0 0 0 .9-1.46V3.1a1.9 1.9 0 0 1 3.8 0v.26a1.6 1.6 0 0 0 .96 1.46 1.6 1.6 0 0 0 1.76-.32l.06-.06a1.9 1.9 0 1 1 2.7 2.7l-.06.06a1.6 1.6 0 0 0-.32 1.76v.08a1.6 1.6 0 0 0 1.46.9h.17a1.9 1.9 0 0 1 0 3.8h-.26a1.6 1.6 0 0 0-1.46.9Z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round"/>
              </svg>
            </button>
          </div>
        </div>
      </header>

      <MobileMenu
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        onNewPlaylist={() => setNewPlaylistOpen(true)}
      />
      <CreatePlaylistModal
        open={newPlaylistOpen}
        onClose={() => setNewPlaylistOpen(false)}
        onCreated={(pl: LocalPlaylist) => navigate(`/playlist/${encodeURIComponent(playlistSlug(pl))}`)}
      />

      {/*
        A phone has no room for the search field in the header, and hiding it
        outright left the app with no way to search except the tab bar. This is
        the same submit path as the header field, sized for a thumb.
      */}
      <div className="mobile-search container">
        <form role="search" onSubmit={(e) => void submit(e)}>
          <svg className="search-icon" width="17" height="17" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <circle cx="7" cy="7" r="5.2" stroke="currentColor" strokeWidth="1.6" />
            <path d="m11.2 11.2 3.4 3.4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search, or type @name · @@artist"
            aria-label="Search SoundCloud, or type @name for a JACo's profile and @@artist for a SoundCloud artist"
            spellCheck={false}
            autoComplete="off"
            enterKeyHint="search"
          />
        </form>
      </div>
      <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} initialSection={settingsSection ?? undefined} />
    </>
  );
}
