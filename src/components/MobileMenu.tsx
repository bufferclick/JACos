import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { jacosProfilePath, navigate, useRoute } from '../lib/router';
import {
  getLikedTracks,
  getLocalPlaylists,
  getRecentlyPlayed,
  onLocalLibraryChange,
  playlistSlug,
} from '../lib/localLibrary';
import { currentUsername, isSignedIn } from '../lib/account';
import { appVersion } from '../lib/buildInfo';
import InstallAppButton from './InstallAppButton';
import {
  ChevronRightIcon,
  HeartIcon,
  HomeIcon,
  LibraryIcon,
  PlaylistIcon,
  SearchIcon,
} from './NavIcons';

/**
 * The phone menu.
 *
 * A phone has no rail, and the bottom bar has four tabs — so everything the rail
 * carries (JACo's songs, likes, playlists, recently played, most played, your
 * page, install, changelog, version) had nowhere to live on a phone. It was
 * reachable only by scrolling, and a screenshot of the rail appearing on a phone
 * showed all of it trying to be the desktop sidebar.
 *
 * This is the same list, as a sheet, opened from the header. Every row is a
 * thumb-sized target, the counts are real, and the version is at the bottom
 * where a "what am I running" question belongs.
 */
export default function MobileMenu({
  open,
  onClose,
  onNewPlaylist,
}: {
  open: boolean;
  onClose: () => void;
  onNewPlaylist: () => void;
}) {
  const route = useRoute();
  const [tick, setTick] = useState(0);
  const me = currentUsername();
  const signedIn = isSignedIn();

  useEffect(() => onLocalLibraryChange(() => setTick((t) => t + 1)), []);
  useEffect(() => setTick((t) => t + 1), [route]);

  const likes = useMemo(() => getLikedTracks(), [tick, route]);
  const playlists = useMemo(() => getLocalPlaylists(), [tick, route]);
  const recent = useMemo(() => getRecentlyPlayed(), [tick, route]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    // a sheet that scrolls must not scroll the page behind it
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);

  if (!open) return null;

  const go = (path: string) => () => {
    onClose();
    navigate(path);
  };

  return createPortal(
    <>
      <button className="mobile-menu-scrim" aria-label="Close menu" onClick={onClose} />
      <div className="mobile-menu" role="dialog" aria-modal="true" aria-label="Menu">
        <div className="mobile-menu-head">
          <span className="mobile-menu-title">Menu</span>
          <button className="icon-btn" onClick={onClose} aria-label="Close menu">
            <svg width="16" height="16" viewBox="0 0 18 18" fill="none" aria-hidden="true">
              <path d="M4 4l10 10M14 4L4 14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        <nav className="mobile-menu-group" aria-label="Browse">
          <button className={`mobile-menu-row${route.name === 'home' ? ' is-active' : ''}`} onClick={go('/')}>
            <HomeIcon size={20} />
            <span>Home</span>
          </button>
          <button className={`mobile-menu-row${route.name === 'search' ? ' is-active' : ''}`} onClick={go('/search')}>
            <SearchIcon size={20} />
            <span>Search</span>
          </button>
          <button className={`mobile-menu-row${route.name === 'allsongs' ? ' is-active' : ''}`} onClick={go('/songs')}>
            <svg width={20} height={20} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M8 14.6V5.8l7-1.4v8.6" />
              <ellipse cx="6.2" cy="14.8" rx="1.9" ry="1.6" />
              <ellipse cx="13.2" cy="13.4" rx="1.9" ry="1.6" />
            </svg>
            <span>JACo&rsquo;s songs</span>
          </button>
          <button className={`mobile-menu-row${route.name === 'library' ? ' is-active' : ''}`} onClick={go('/library')}>
            <LibraryIcon size={20} />
            <span>Library</span>
          </button>
        </nav>

        <div className="mobile-menu-group">
          <p className="mobile-menu-label">Your library</p>
          <button className="mobile-menu-row" onClick={go('/likes')}>
            <HeartIcon size={20} />
            <span>Likes</span>
            <span className="mobile-menu-count">{likes.length}</span>
          </button>
          <button className="mobile-menu-row" onClick={go('/playlists')}>
            <PlaylistIcon size={20} />
            <span>Playlists</span>
            <span className="mobile-menu-count">{playlists.length}</span>
          </button>
          <button className="mobile-menu-row" onClick={go('/recent')}>
            <svg width={20} height={20} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
              <circle cx="10" cy="10" r="7" />
              <path d="M10 6v4.4l2.8 1.8" />
            </svg>
            <span>Recently played</span>
            <span className="mobile-menu-count">{recent.length}</span>
          </button>
          <button className="mobile-menu-row" onClick={go(me ? jacosProfilePath(me, 'most-played') : '/most-played')}>
            <svg width={20} height={20} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M3 14.5V9.2M7.6 14.5V5.4M12.2 14.5v-3.6M16.8 14.5V7" />
            </svg>
            <span>Most played</span>
          </button>
          <button className="mobile-menu-row" onClick={() => { onClose(); onNewPlaylist(); }}>
            <span className="mobile-menu-plus" aria-hidden="true">＋</span>
            <span>New playlist</span>
          </button>
        </div>

        {playlists.length > 0 && (
          <div className="mobile-menu-group">
            <p className="mobile-menu-label">Playlists</p>
            {playlists.slice(0, 8).map((p) => (
              <button key={p.id} className="mobile-menu-row is-plain" onClick={go(`/playlist/${encodeURIComponent(playlistSlug(p))}`)}>
                <span className="mobile-menu-art" aria-hidden="true">{(p.name || '?').slice(0, 1).toUpperCase()}</span>
                <span className="mobile-menu-pl">{p.name}</span>
                <span className="mobile-menu-count">{p.tracks.length}</span>
              </button>
            ))}
          </div>
        )}

        <div className="mobile-menu-group">
          <p className="mobile-menu-label">JACo&rsquo;s</p>
          {signedIn && me ? (
            <button className="mobile-menu-row" onClick={go(jacosProfilePath(me))}>
              <span className="mobile-menu-mark" aria-hidden="true">{me.slice(0, 1).toUpperCase()}</span>
              <span>@{me}</span>
              <span className="mobile-menu-count">you</span>
            </button>
          ) : (
            <button className="mobile-menu-row" onClick={go('/signin')}>
              <span className="mobile-menu-mark is-guest" aria-hidden="true">?</span>
              <span>Sign in / create account</span>
            </button>
          )}
        </div>

        <div className="mobile-menu-group mobile-menu-install">
          <InstallAppButton compact />
        </div>

        <div className="mobile-menu-foot">
          <button className="mobile-menu-row is-plain" onClick={go('/changelog')}>
            <span>Changelog</span>
            <ChevronRightIcon size={14} />
            <span className="mobile-menu-version">v{appVersion}</span>
          </button>
        </div>
      </div>
    </>,
    document.body,
  );
}
