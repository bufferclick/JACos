import { useRoute } from '../lib/router';
import { HomeIcon, LibraryIcon, SearchIcon } from './NavIcons';

/**
 * Phone bottom navigation — the app equivalent of SoundCloud's Home / Search /
 * Library tabs. This is what was missing: before it, Likes and Playlists had no
 * reachable entry point at all below 1160px (the right column was hidden).
 */
export default function TabBar() {
  const route = useRoute();
  const onLibrary =
    route.name === 'library' ||
    route.name === 'likes' ||
    route.name === 'playlists' ||
    route.name === 'localplaylist' ||
    route.name === 'publicplaylist' ||
    route.name === 'anyplaylist' ||
    route.name === 'mostplayed' ||
    route.name === 'recent';

  const tabs = [
    { key: 'home', href: '/', label: 'Home', icon: <HomeIcon size={22} />, active: route.name === 'home' },
    { key: 'search', href: '/search', label: 'Search', icon: <SearchIcon size={22} />, active: route.name === 'search' },
    { key: 'library', href: '/library', label: 'Library', icon: <LibraryIcon size={22} />, active: onLibrary },
    /* the rail's changelog button has no rail to live in on a phone */
    {
      key: 'changelog',
      href: '/changelog',
      label: 'Updates',
      active: route.name === 'changelog',
      icon: (
        <svg width={22} height={22} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4.5 3.6h8.2a2.8 2.8 0 0 1 2.8 2.8v10H7.3a2.8 2.8 0 0 1-2.8-2.8z" />
          <path d="M4.5 13.6a2.8 2.8 0 0 1 2.8-2.8h8.2" />
          <path d="M7.6 7h5" />
        </svg>
      ),
    },
  ];

  return (
    <nav className="tabbar" aria-label="Main">
      {tabs.map((tab) => (
        <a
          key={tab.key}
          className={`tab${tab.active ? ' is-active' : ''}`}
          href={tab.href}
          aria-current={tab.active ? 'page' : undefined}
        >
          {tab.icon}
          <span>{tab.label}</span>
        </a>
      ))}
    </nav>
  );
}
