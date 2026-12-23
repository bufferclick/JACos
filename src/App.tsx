import { PlayerProvider, usePlayer } from './state/PlayerContext';
import { useRoute } from './lib/router';
import TopNav, { GITHUB_URL } from './components/TopNav';
import DesktopWindowBar from './components/DesktopWindowBar';
import PlayerBar from './components/PlayerBar';
import BlockedPrompt from './components/BlockedPrompt';
import Toasts from './components/Toasts';
import Logo from './components/Logo';
import GitHubMark from './components/GitHubMark';
import { appVersion, buildTitle } from './lib/buildInfo';
import { mentionTarget } from './lib/query';
import { jacosProfilePath, navigate } from './lib/router';
import { lazy, Suspense, useEffect, useLayoutEffect, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { checkForUpdate } from './lib/updateWatch';
import { startDesktopUpdater } from './lib/desktopUpdater';
import Home from './pages/Home';
import UserPage from './pages/UserPage';
import PlaylistPage from './pages/PlaylistPage';
import NotFound from './pages/NotFound';
import ResolvePage from './pages/ResolvePage';
import SearchPage from './pages/SearchPage';
import SongsPage from './pages/SongsPage';
import ChangelogPage from './pages/ChangelogPage';
import HypedPage from './pages/HypedPage';
import LeaderboardPage from './pages/LeaderboardPage';
import LikesPage from './pages/LikesPage';
import PlaylistsPage from './pages/PlaylistsPage';
import LocalPlaylistPage from './pages/LocalPlaylistPage';
import PublicPlaylistPage from './pages/PublicPlaylistPage';
import AnyPlaylistPage from './pages/AnyPlaylistPage';
import ProfilePlaylistPage from './pages/ProfilePlaylistPage';
import LibraryPage from './pages/LibraryPage';
import RecentPage from './pages/RecentPage';
import MostPlayedPage from './pages/MostPlayedPage';
import RawPlaylistPage from './pages/RawPlaylistPage';
import AccountPage from './pages/AccountPage';
import SignInPage from './pages/SignInPage';
import TrackPage from './pages/TrackPage';
import JacosSongPage from './pages/JacosSongPage';
import UploadPage from './pages/UploadPage';
import UnblockRequestPage from './pages/UnblockRequestPage';
import NotificationsPage from './pages/NotificationsPage';
import ModPanelPage from './pages/ModPanelPage';
import SignInSheet from './components/SignInSheet';
import ProfileSheet from './components/ProfileSheet';
import GuestPrompt from './components/GuestPrompt';
import NavRail from './components/NavRail';
import TabBar from './components/TabBar';
import { migrateLegacyLikes } from './lib/localLibrary';
import AppErrorBoundary from './components/AppErrorBoundary';
import { holdCachedPaint, isProfileTheme, paintOwnTheme, revealApp, setOwnTheme, themeOwner } from './lib/theme';
import { getPublicProfile } from './lib/supabase';
import { currentUsername, onAccountChange } from './lib/account';
import { onLiveChange } from './lib/live';
import { announceRelease } from './lib/jacosSongs';

const PlaybackLabPage = lazy(() => import('./pages/PlaybackLabPage'));

/**
 * Announce the running version once per release.
 *
 * Runs on every load and is free when the version is already known — the server
 * decides, so two browsers opening at once still produce one round of
 * notifications rather than two.
 */
function useReleaseAnnouncement(): void {
  useEffect(() => {
    void announceRelease(appVersion);
  }, []);
}

/**
 * Whose colours the app wears right now.
 *
 * Your own theme is the app's theme: once you pick one, every page is painted
 * in it — Home, Search, the player, everywhere. A profile is the one exception:
 * on `/u/<someone>` you wear *their* colour for as long as you are there, and the
 * moment you leave it your own comes back. Nothing is remembered about the visit.
 */
function loadMine(): void {
  const me = currentUsername();
  if (!me) {
    /*
     * Nobody signed in: the tint this browser painted at boot belonged to an
     * account that is gone, so it goes too. Otherwise the first-paint cache
     * stays held — it is the only thing keeping a signed-in refresh from
     * flashing the default for the moment before their profile is read.
     */
    holdCachedPaint(false);
    setOwnTheme(null);
    return;
  }
  void getPublicProfile(me).then((p) => {
    /*
     * Unreadable profile (offline, request failed): keep wearing the cached
     * tint — it is that account's last known colour, and repainting the default
     * because a fetch failed is a flash with nothing true behind it.
     */
    if (!p) return;
    holdCachedPaint(false);
    // setOwnTheme repaints on its own when no profile is on screen
    setOwnTheme(isProfileTheme(p.theme) ? p.theme : null, p.theme_custom ?? null);
  });
}

function useProfileThemeScope(): void {
  const route = useRoute();
  const viewing = route.name === 'account' ? (route as { username: string }).username : null;
  const key = JSON.stringify(route);

  // your theme, once per account — and again whenever you switch accounts
  useEffect(() => {
    loadMine();
    const off = onAccountChange(loadMine);
    return () => {
      off();
    };
  }, []);

  // a live ping means someone else may have changed their profile colour
  useEffect(() => onLiveChange(() => loadMine()), []);

  // off a profile means back to your own colours; onto one, AccountPage paints
  useEffect(() => {
    if (viewing) return;
    paintOwnTheme();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, viewing]);

  // a light/dark switch rebuilds the palette, so the tint has to be re-applied
  useEffect(() => {
    const onChange = () => {
      if (!themeOwner()) paintOwnTheme();
    };
    window.addEventListener('jacos:theme', onChange);
    return () => window.removeEventListener('jacos:theme', onChange);
  }, []);
}

/**
 * A search box entry that is really an address.
 *
 * The desktop box already understood `@name` (a JACo's profile) and `@@name`
 * (a SoundCloud artist), but typing either into the phone's search box — or
 * straight into /search/@name — searched for the literal text. Both boxes, and
 * a pasted URL, go through the same redirect here.
 */
function SearchTarget({ q }: { q: string }) {
  const trimmed = q.trim();
  const mention = mentionTarget(trimmed);
  const href = mention
    ? mention.kind === 'jacos'
      ? jacosProfilePath(mention.name)
      : `/soundcloud/${encodeURIComponent(mention.name)}`
    : null;

  useEffect(() => {
    if (href) navigate(href);
  }, [href]);

  if (href) {
    return (
      <div className="page container narrow">
        <div className="empty-panel">
          <h2>Opening {mention?.kind === 'jacos' ? 'the JACo’s profile' : 'the SoundCloud artist'} for you</h2>
          <p>
            <a href={href}>{href}</a>
          </p>
        </div>
      </div>
    );
  }
  return <SearchPage key={q} q={q} />;
}

function Routed() {
  const route = useRoute();
  useProfileThemeScope();
  useReleaseAnnouncement();
  // Every route renders inside its own boundary, keyed by the path, so one
  // broken page shows a message instead of an empty grey screen — and walking
  // away from it (or back) mounts a clean tree.
  return (
    <AppErrorBoundary resetKey={JSON.stringify(route)}>
      <RouteSwitch route={route} />
    </AppErrorBoundary>
  );
}

function RouteSwitch({ route }: { route: ReturnType<typeof useRoute> }) {
  switch (route.name) {
    case 'home':
      return <Home />;
    case 'user':
      return <UserPage key={route.permalink} permalink={route.permalink} />;
    case 'playlist':
      return <PlaylistPage key={route.id} id={route.id} />;
    case 'resolve':
      return <ResolvePage key={route.scPath} scPath={route.scPath} />;
    case 'allsongs':
      return <SongsPage />;
    case 'changelog':
      return <ChangelogPage />;
    case 'hyped':
      return <HypedPage />;
    case 'leaderboard':
      return <LeaderboardPage />;
    case 'playbacklab':
      return playbackLabPreviewEnabled()
        ? <Suspense fallback={<div className="page container"><p>Opening the playback diagnostic…</p></div>}><PlaybackLabPage /></Suspense>
        : <NotFound />;
    case 'search':
      // `@name` and `@@name` typed into a search box are a place, not a query
      return <SearchTarget key={route.q} q={route.q} />;
    case 'library':
      return <LibraryPage />;
    case 'likes':
      return <LikesPage />;
    case 'recent':
      return <RecentPage />;
    case 'mostplayed':
      return <MostPlayedPage key={route.username ?? 'me'} username={route.username} />;
    case 'account':
      return <AccountPage key={`${route.username}${route.preview ? ':preview' : ''}`} username={route.username} preview={route.preview} />;
    case 'track':
      return <TrackPage key={`${route.permalink}/${route.track}`} permalink={route.permalink} trackSlug={route.track} />;
    case 'jacosSong':
      return <JacosSongPage key={`${route.username}/${route.slug}`} username={route.username} slug={route.slug} />;
    case 'upload':
      return <UploadPage />;
    case 'unblockrequest':
      return <UnblockRequestPage key={route.id} id={route.id} />;
    case 'notifications':
      return <NotificationsPage key={route.username ?? 'me'} tab={route.tab} requestId={route.requestId} />;
    case 'mod':
      return <ModPanelPage key={route.username} username={route.username} />;
    case 'jacosSongs':
      return <ProfileSongsRedirect username={route.username} />;
    case 'signin':
      return <SignInPage />;
    case 'playlists':
      return <PlaylistsPage />;
    case 'localplaylist':
      return <LocalPlaylistPage key={route.id} id={route.id} />;
    case 'anyplaylist':
      return <AnyPlaylistPage key={route.id} slug={route.id} />;
    case 'profileplaylist':
      return <ProfilePlaylistPage key={`${route.username}/${route.id}`} username={route.username} id={route.id} />;
    case 'playlistraw':
      return <RawPlaylistPage key={route.slug} slug={route.slug} />;
    case 'publicplaylist':
      return <PublicPlaylistPage key={route.slug} slug={route.slug} />;
    default:
      return <NotFound />;
  }
}

function ProfileSongsRedirect({ username }: { username: string }) {
  useEffect(() => {
    window.location.replace(jacosProfilePath(username));
  }, [username]);
  return null;
}

function Footer() {
  return (
    <footer className="footer">
      <div className="container footer-inner">
        <div className="footer-brand">
          <Logo size={26} />
          <p>JACo&rsquo;s Soundcloud — Just Another Copy of Sweden&rsquo;s Soundcloud.<br />Made by Buffer. Open source under the MIT license.</p>
        </div>
        <div className="footer-col">
          <h4>Project</h4>
          <a href={GITHUB_URL} target="_blank" rel="noreferrer"><GitHubMark size={12} /> View on GitHub</a>
          <a href={`${GITHUB_URL}/issues`} target="_blank" rel="noreferrer">Report an issue</a>
          <a href={`${GITHUB_URL}/blob/main/LICENSE`} target="_blank" rel="noreferrer">MIT License</a>
        </div>
        <div className="footer-col">
          <h4>Legal</h4>
          <p className="footer-legal">
            Not affiliated with or endorsed by SoundCloud AB. All audio streams from SoundCloud&rsquo;s CDN and remains the property of its respective owners and uploaders. JACos is a client, not a host.
          </p>
        </div>
      </div>
      <div className="container footer-base">
        <span title={buildTitle()}>© {new Date().getFullYear()} Buffer · JACos v{appVersion}</span>
        <a href={GITHUB_URL} target="_blank" rel="noreferrer">github.com/bufferclick/JACos</a>
      </div>
    </footer>
  );
}

/**
 * A song that will not play *and* has no uploaded copy is not a dead end:
 * the whole app offers to ask for an unblock, wherever the press came from.
 * A copy existing means the player switches to it silently, so this only ever
 * appears when asking is the only thing left to do.
 */
function BlockedWatcher() {
  const { failedTrack } = usePlayer();
  const route = useRoute();
  const [dismissed, setDismissed] = useState<number | null>(null);
  if (!failedTrack || failedTrack.jacos) return null;
  // the track page states it inline, with the same one-press offer
  if (route.name === 'track' || route.name === 'jacosSong') return null;
  if (dismissed === failedTrack.id) return null;
  return <BlockedPrompt track={failedTrack} onClose={() => setDismissed(failedTrack.id)} />;
}

/** Keep the experiment on local builds and Cloudflare PR previews, never the production host. */
function playbackLabPreviewEnabled(): boolean {
  const host = window.location.hostname.toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host.endsWith('.e2b.app') ||
    (host.endsWith('.jac-os.pages.dev') && host !== 'jac-os.pages.dev');
}

function RoutedPlayerBar() {
  const route = useRoute();
  // The lab owns a separate HTMLMediaElement. Hiding the shared bar prevents an
  // accidental second player from competing for audio focus during a device test.
  if (route.name === 'playbacklab' && playbackLabPreviewEnabled()) return null;
  return <PlayerBar />;
}

export default function App() {
  useEffect(() => {
    void migrateLegacyLikes();
  }, []);

  // Tauri keeps the main window hidden until React has committed its first UI.
  // Reveal the themed shell first, then let Rust show the window and dismiss the
  // dark splash screen in the same startup handoff.
  useLayoutEffect(() => {
    if (!isTauri()) return;
    revealApp();
    void invoke('app_ready')
      .then(() => startDesktopUpdater())
      .catch((error) => console.error('Could not finish opening the JACos window:', error));
  }, []);

  /*
   * Ask the server which build it is running, as soon as the app is mounted.
   *
   * A tab that is already open keeps its bundle until it reloads, so a deploy
   * can be live for hours while the person looking at it sees last week's
   * version. This is the first check — the watcher repeats it.
   */
  useEffect(() => {
    void checkForUpdate();
  }, []);

  return (
    <AppErrorBoundary resetKey="app" scope="app">
      <PlayerProvider>
        <DesktopWindowBar />
        <TopNav />
        <div className="app-shell">
          <NavRail />
          <main className="app-main">
            <Routed />
          </main>
        </div>
        <Footer />
        <TabBar />
        <RoutedPlayerBar />
        <Toasts />
        <SignInSheet />
        <ProfileSheet />
        <GuestPrompt />
        <BlockedWatcher />
      </PlayerProvider>
    </AppErrorBoundary>
  );
}
