import { useEffect, useMemo, useState } from 'react';
import { useRoute, navigate } from '../lib/router';
import {
  getLikedTracks,
  getLocalPlaylists,
  onLocalLibraryChange,
  playlistSlug,
} from '../lib/localLibrary';
import { artwork } from '../lib/soundcloud';
import CreatePlaylistModal from './CreatePlaylistModal';
import InstallAppButton from './InstallAppButton';
import { openSignIn } from '../lib/router';
import { currentUsername, isSignedIn, onAccountChange } from '../lib/account';
import { ChevronRightIcon, HeartIcon, HomeIcon, LibraryIcon, PlaylistIcon, SearchIcon } from './NavIcons';
import { appVersion } from '../lib/buildInfo';

/**
 * Desktop left rail — soundcloud.com's shape: browse links on top, then the
 * library shortcuts and your playlists. The right-hand column is gone; on
 * phones the TabBar does this job instead.
 */
export default function NavRail() {
  const route = useRoute();
  const [tick, setTick] = useState(0);
  const [createOpen, setCreateOpen] = useState(false);

  // parseHash() returns a fresh object per render, so key effects and memos off
  // a stable signature instead of the object identity.
  const routeKey = JSON.stringify(route);

  useEffect(() => onLocalLibraryChange(() => setTick((t) => t + 1)), []);
  useEffect(() => setTick((t) => t + 1), [routeKey]);

  const likes = useMemo(() => getLikedTracks(), [tick, routeKey]);
  const playlists = useMemo(() => getLocalPlaylists(), [tick, routeKey]);

  const [signedIn, setSignedIn] = useState(() => isSignedIn());
  useEffect(() => onAccountChange(() => setSignedIn(isSignedIn())), []);
  const me = currentUsername();

  const onLibrary =
    route.name === 'library' ||
    route.name === 'likes' ||
    route.name === 'playlists' ||
    route.name === 'recent' ||
    route.name === 'mostplayed';

  return (
    <aside className="rail" aria-label="Browse and your library">
      <nav className="rail-nav" aria-label="Browse">
        <a className={`rail-link${route.name === 'home' ? ' is-active' : ''}`} href="/" aria-current={route.name === 'home' ? 'page' : undefined}>
          <HomeIcon />
          <span>Home</span>
        </a>
        <a className={`rail-link${route.name === 'search' ? ' is-active' : ''}`} href="/search" aria-current={route.name === 'search' ? 'page' : undefined}>
          <SearchIcon />
          <span>Search</span>
        </a>
        <a className={`rail-link${route.name === 'allsongs' ? ' is-active' : ''}`} href="/songs" aria-current={route.name === 'allsongs' ? 'page' : undefined}>
          <svg width={18} height={18} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M8 14.6V5.8l7-1.4v8.6" />
            <ellipse cx="6.2" cy="14.8" rx="1.9" ry="1.6" />
            <ellipse cx="13.2" cy="13.4" rx="1.9" ry="1.6" />
          </svg>
          <span>JACo&rsquo;s songs</span>
        </a>
        <a className={`rail-link${onLibrary ? ' is-active' : ''}`} href="/library" aria-current={onLibrary ? 'page' : undefined}>
          <LibraryIcon />
          <span>Library</span>
        </a>
      </nav>

      <div className="rail-group">
        <div className="rail-head">Your library</div>
        <a className={`rail-link rail-link-sm${route.name === 'likes' ? ' is-active' : ''}`} href="/likes">
          <HeartIcon size={18} />
          <span>Likes</span>
          <span className="rail-count">{likes.length}</span>
        </a>
        <a className={`rail-link rail-link-sm${route.name === 'playlists' ? ' is-active' : ''}`} href="/playlists">
          <PlaylistIcon size={18} />
          <span>Playlists</span>
          <span className="rail-count">{playlists.length}</span>
        </a>
        <a className={`rail-link rail-link-sm${route.name === 'recent' ? ' is-active' : ''}`} href="/recent">
          <svg width={18} height={18} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
            <circle cx="10" cy="10" r="7" />
            <path d="M10 6v4.4l2.8 1.8" />
          </svg>
          <span>Recently played</span>
        </a>
        {/* Hyped lives on every profile now (the Following number), so the rail
            is not the only way to reach it. The leaderboard takes the slot. */}
        <a className={`rail-link rail-link-sm${route.name === 'leaderboard' ? ' is-active' : ''}`} href="/leaderboard">
          <svg width={18} height={18} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 17V9M10 17V3M17 17v-6" />
          </svg>
          <span>Leaderboard</span>
        </a>
        <a className={`rail-link rail-link-sm${route.name === 'mostplayed' ? ' is-active' : ''}`} href={me ? `/${encodeURIComponent(me)}/most-played` : '/most-played'}>
          <svg width={18} height={18} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 14.5V9.2M7.6 14.5V5.4M12.2 14.5v-3.6M16.8 14.5V7" />
          </svg>
          <span>Most played</span>
        </a>
      </div>

      <div className="rail-group">
        <div className="rail-head">
          <span>Playlists</span>
          <a className="rail-head-link" href="/playlists">
            All <ChevronRightIcon size={13} />
          </a>
        </div>
        {playlists.length === 0 ? (
          <p className="rail-empty">Playlists you make live here — and only in this browser, unless you publish one.</p>
        ) : (
          <ul className="rail-playlists">
            {playlists.slice(0, 8).map((p) => {
              const art = artwork(p.tracks[0]?.artwork_url, 't120x120');
              const active = route.name === 'localplaylist' && route.id === p.id;
              return (
                <li key={p.id}>
                  <a
                    className={`rail-playlist${active ? ' is-active' : ''}`}
                    href={`/playlist/${encodeURIComponent(playlistSlug(p))}`}
                    title={`${p.name} — ${p.tracks.length} track${p.tracks.length === 1 ? '' : 's'}`}
                  >
                    <span className="rail-art">
                      {art ? (
                        <img src={art} alt="" width={36} height={36} loading="lazy" />
                      ) : (
                        <span className="rail-art-fallback" aria-hidden="true">{(p.name || '?').slice(0, 1).toUpperCase()}</span>
                      )}
                    </span>
                    <span className="rail-playlist-meta">
                      <span className="rail-playlist-name">{p.name}</span>
                      <span className="rail-playlist-sub">
                        {p.tracks.length} track{p.tracks.length === 1 ? '' : 's'}
                        {p.visibility === 'public' ? ' · public' : ''}
                      </span>
                    </span>
                  </a>
                </li>
              );
            })}
          </ul>
        )}
        <button className="rail-new" onClick={() => setCreateOpen(true)}>
          <span aria-hidden="true">＋</span> New playlist
        </button>
      </div>

      <div className="rail-group">
        <div className="rail-head">JACo’s</div>
        {signedIn && me ? (
          <a className={`rail-link rail-link-sm${route.name === 'account' && route.username === me ? ' is-active' : ''}`} href={`/${encodeURIComponent(me)}`}>
            <span className="rail-avatar" aria-hidden="true">{me.slice(0, 1).toUpperCase()}</span>
            <span>@{me}</span>
            <span className="rail-count">you</span>
          </a>
        ) : (
          <button className="rail-link rail-link-sm rail-action" onClick={() => openSignIn()}>
            <span className="rail-avatar is-guest" aria-hidden="true">?</span>
            <span>Sign in / create account</span>
          </button>
        )}
        <div className="rail-install">
          <InstallAppButton compact />
        </div>
      </div>

      <div className="rail-foot">
        <a className={`rail-link rail-link-sm${route.name === 'changelog' ? ' is-active' : ''}`} href="/changelog">
          <svg width={18} height={18} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M4.5 3.6h8.2a2.8 2.8 0 0 1 2.8 2.8v10H7.3a2.8 2.8 0 0 1-2.8-2.8z" />
            <path d="M4.5 13.6a2.8 2.8 0 0 1 2.8-2.8h8.2" />
            <path d="M7.6 7h5" />
          </svg>
          <span>Changelog</span>
          <span className="rail-count">v{appVersion}</span>
        </a>
      </div>

      <p className="rail-note">
        {signedIn
          ? 'Your likes, playlists and plays sync to your account. Cached audio stays on this device.'
          : 'Your likes and playlists stay in this browser. Sign in to keep them across devices.'}
      </p>

      <CreatePlaylistModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={(pl) => navigate(`/playlist/${encodeURIComponent(playlistSlug(pl))}`)}
      />
    </aside>
  );
}
