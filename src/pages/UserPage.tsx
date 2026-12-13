import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  getUser,
  getUserPlaylists,
  getUserTracks,
  avatar,
  artwork as artworkUrl,
  ClientIdUnavailableError,
  type SCUser,
  type SCPlaylist,
  type SCTrack,
} from '../lib/soundcloud';
import { fmtCount, fmtFullCount } from '../lib/format';
import { readJSON, writeJSON } from '../lib/storage';
import TrackRow from '../components/TrackRow';
import PlaylistCard from '../components/PlaylistCard';
import ErrorPanel from '../components/ErrorPanel';
import { UserHeaderSkeleton, CardGridSkeleton } from '../components/Skeleton';
import { toast } from '../lib/toast';
import { describeFailure } from '../lib/failures';
import { getFollowedArtists, isFollowingArtist, toggleFollowArtist } from '../lib/localLibrary';
import { setFollowingCount } from '../lib/supabase';
import { announceSocialChange } from '../lib/jacosSongs';
import type { PlaySource } from '../state/PlayerContext';

const EMPTY_TRACKS: SCTrack[] = [];
const EMPTY_PLAYLISTS: SCPlaylist[] = [];

type LoadState =
  | { status: 'loading' }
  | { status: 'error'; message: string; isClientIdIssue: boolean }
  | { status: 'ready'; user: SCUser; playlists: SCPlaylist[]; tracks: SCTrack[]; trackLimitHit: boolean };

export default function UserPage({ permalink }: { permalink: string }) {
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [tab, setTab] = useState<'playlists' | 'tracks'>('playlists');
  const [filter, setFilter] = useState('');
  const [sort, setSort] = useState<'newest' | 'plays' | 'likes' | 'title' | 'oldest'>('newest');
  const [following, setFollowing] = useState(false);

  const load = useCallback(async () => {
    setState({ status: 'loading' });
    try {
      const user = await getUser(permalink);
      const [playlists, tracks] = await Promise.all([
        getUserPlaylists(user.id).catch(() => [] as SCPlaylist[]),
        getUserTracks(user.id).catch(() => [] as SCTrack[]),
      ]);
      setState({ status: 'ready', user, playlists, tracks, trackLimitHit: tracks.length >= 100 });
      // remember for the homepage "Recently viewed" chips
      try {
        const prev = readJSON<{ permalink: string; username: string; avatar: string | null }[]>('recent', []);
        const next = [
          { permalink: user.permalink, username: user.username, avatar: avatar(user.avatar_url, 't120x120') },
          ...prev.filter((r) => r.permalink !== user.permalink),
        ].slice(0, 6);
        writeJSON('recent', next);
      } catch {
        /* non-fatal */
      }
    } catch (err) {
      const failure = describeFailure(err, { what: 'profile', permalink });
      setState({
        status: 'error',
        message: failure.message,
        isClientIdIssue: err instanceof ClientIdUnavailableError,
      });
    }
  }, [permalink]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    setFollowing(isFollowingArtist(permalink));
  }, [permalink, state.status]);

  // ---- within-artist search + sort (feature: artist page that works) ----
  //
  // These hooks used to live below the loading/error early returns. A profile
  // that finished loading therefore ran *more* hooks than the previous render,
  // which React forbids — "rendered more hooks than during the previous render"
  // (#310) — and the page died on its way to the good state. Every hook in this
  // component now sits above every return.
  const readyTracks = state.status === 'ready' ? state.tracks : EMPTY_TRACKS;
  const readyPlaylists = state.status === 'ready' ? state.playlists : EMPTY_PLAYLISTS;
  const searching = filter.trim().length > 0;

  const visibleTracks = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const base = q
      ? readyTracks.filter((t) => `${t.title} ${t.genre ?? ''} ${t.tag_list ?? ''}`.toLowerCase().includes(q))
      : readyTracks.slice();
    const byNewest = (a: SCTrack, b: SCTrack) => (b.created_at ?? '').localeCompare(a.created_at ?? '');
    switch (sort) {
      case 'plays':
        return base.sort((a, b) => (b.playback_count ?? 0) - (a.playback_count ?? 0));
      case 'likes':
        return base.sort((a, b) => (b.likes_count ?? b.favoritings_count ?? 0) - (a.likes_count ?? a.favoritings_count ?? 0));
      case 'title':
        return base.sort((a, b) => a.title.localeCompare(b.title));
      case 'oldest':
        return base.sort((a, b) => (a.created_at ?? '').localeCompare(b.created_at ?? ''));
      default:
        return base.sort(byNewest);
    }
  }, [readyTracks, filter, sort]);

  const visiblePlaylists = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return readyPlaylists;
    return readyPlaylists.filter((p) => `${p.title} ${(p as { genre?: string }).genre ?? ''}`.toLowerCase().includes(q));
  }, [readyPlaylists, filter]);

  if (state.status === 'loading') {
    return (
      <div className="page container">
        <UserHeaderSkeleton />
        <div className="tabs"><div className="tab is-active">Playlists</div></div>
        <CardGridSkeleton />
      </div>
    );
  }

  if (state.status === 'error') {
    return (
      <div className="page container">
        <ErrorPanel
          title="Couldn't load this profile"
          message={state.message}
          onRetry={() => void load()}
          showSettings={state.isClientIdIssue}
          externalHref={`https://soundcloud.com/${permalink}`}
          externalLabel="Open on soundcloud.com"
        />
      </div>
    );
  }

  const { user, playlists, tracks } = state;
  const trackCount = user.track_count ?? 0;

  const onToggleFollow = () => {
    const now = toggleFollowArtist({ id: user.id, permalink: user.permalink, username: user.username, avatar_url: user.avatar_url });
    setFollowing(now);
    // keep the public count honest — the list is local, the number is not
    const total = getFollowedArtists().length;
    void setFollowingCount(total);
    announceSocialChange();
    toast(
      now
        ? `Following ${user.username} — their new uploads show up on Home.`
        : `Unfollowed ${user.username}.`,
    );
  };
  const avatarSrc = avatar(user.avatar_url, 't120x120') ?? undefined;
  const tracksSource: PlaySource = { type: 'tracks', id: user.id, title: `${user.username} — uploads` };

  const copyProfile = async () => {
    try {
      // the JACoS address for this artist, not the SoundCloud one
      await navigator.clipboard.writeText(`${window.location.origin}/soundcloud/${encodeURIComponent(user.permalink)}`);
      toast('JACo’s link copied.');
    } catch {
      toast('Could not copy to clipboard.');
    }
  };

  return (
    <div className="page container">
      {/* ---------- profile header ---------- */}
      <header className="user-header">
        <div className="user-avatar">
          {avatarSrc ? (
            <img src={artworkUrl(user.avatar_url, 't300x300') ?? avatarSrc} alt={user.username} width={132} height={132} />
          ) : (
            <div className="user-avatar-fallback">{user.username.slice(0, 2).toUpperCase()}</div>
          )}
        </div>
        <div className="user-header-info">
          <h1 className="user-name">{user.username}</h1>
          <a className="user-permalink" href={user.permalink_url} target="_blank" rel="noreferrer">
            soundcloud.com/{user.permalink}
            <svg viewBox="0 0 20 20" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 4H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2v-3M12 3h5v5M17 3l-8.2 8.2"/></svg>
          </a>
          <dl className="user-stats">
            <div className="user-stat"><dt>Followers</dt><dd>{fmtFullCount(user.followers_count)}</dd></div>
            <div className="user-stat"><dt>Followings</dt><dd>{fmtCount(user.followings_count)}</dd></div>
            <div className="user-stat"><dt>Tracks</dt><dd>{fmtCount(user.track_count)}</dd></div>
            <div className="user-stat"><dt>Playlists</dt><dd>{fmtCount(user.playlist_count ?? playlists.length)}</dd></div>
          </dl>
          {user.description && <p className="user-bio">{user.description}</p>}
          <div className="user-actions">
            <button
              className={`btn btn-sm ${following ? 'btn-outline' : 'btn-orange-solid'}`}
              onClick={onToggleFollow}
              aria-pressed={following}
              title={following ? 'Stop following (saved in this browser)' : 'Follow — new uploads appear on Home'}
            >
              {following ? 'Following' : 'Follow'}
            </button>
            <a className="btn btn-outline btn-sm" href={user.permalink_url} target="_blank" rel="noreferrer">Open on SoundCloud</a>
            <button className="btn btn-ghost btn-sm" onClick={() => void copyProfile()}>Copy link</button>
          </div>
        </div>
      </header>

      {/* ---------- tabs ---------- */}
      <div className="tabs" role="tablist" aria-label="Profile content">
        <button role="tab" aria-selected={tab === 'playlists'} className={`tab${tab === 'playlists' ? ' is-active' : ''}`} onClick={() => setTab('playlists')}>
          Playlists <span className="tab-count">{playlists.length}</span>
        </button>
        <button role="tab" aria-selected={tab === 'tracks'} className={`tab${tab === 'tracks' ? ' is-active' : ''}`} onClick={() => setTab('tracks')}>
          Tracks <span className="tab-count">{user.track_count ?? tracks.length}</span>
        </button>
      </div>

      <div className="artist-toolbar">
        <div className="artist-filter">
          <svg className="search-icon" width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <circle cx="7" cy="7" r="5.2" stroke="currentColor" strokeWidth="1.6" />
            <path d="m11.2 11.2 3.4 3.4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
          <input
            type="search"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder={`Search in ${user.username}’s ${tab === 'tracks' ? 'tracks' : 'playlists'}…`}
            aria-label="Search within this artist"
            spellCheck={false}
          />
          {searching && (
            <button className="artist-filter-clear" onClick={() => setFilter('')} aria-label="Clear filter">✕</button>
          )}
        </div>
        {tab === 'tracks' && (
          <label className="artist-sort">
            <span>Sort</span>
            <select value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} aria-label="Sort tracks">
              <option value="newest">Newest</option>
              <option value="oldest">Oldest</option>
              <option value="plays">Most played</option>
              <option value="likes">Most liked</option>
              <option value="title">A–Z</option>
            </select>
          </label>
        )}
      </div>

      {tab === 'playlists' ? (
        visiblePlaylists.length > 0 ? (
          <div className="card-grid">
            {visiblePlaylists.map((pl) => <PlaylistCard key={pl.id} playlist={pl} />)}
          </div>
        ) : searching ? (
          <div className="empty-panel">
            <h2>No playlists match “{filter}”</h2>
            <p>Try a shorter word, or clear the filter.</p>
            <button className="btn btn-outline btn-sm" onClick={() => setFilter('')}>Clear filter</button>
          </div>
        ) : (
          <div className="empty-panel">
            <h2>No public playlists yet</h2>
            <p>{user.username} hasn&rsquo;t published any public playlists. {trackCount > 0 ? `They do have ${trackCount} track${trackCount === 1 ? '' : 's'} uploaded.` : ''}</p>
            {trackCount > 0 && (
              <button className="btn btn-orange-solid btn-sm" onClick={() => setTab('tracks')}>See their tracks</button>
            )}
          </div>
        )
      ) : (
        <div className="track-list">
          {visibleTracks.map((t, i) => (
            <TrackRow key={t.id} track={t} index={i} queueTracks={visibleTracks} source={tracksSource} />
          ))}
          {visibleTracks.length === 0 && searching && (
            <div className="empty-panel">
              <h2>No tracks match “{filter}”</h2>
              <p>{user.username} has {tracks.length} track{tracks.length === 1 ? '' : 's'} here — try a different word.</p>
              <button className="btn btn-outline btn-sm" onClick={() => setFilter('')}>Clear filter</button>
            </div>
          )}
          {tracks.length === 0 && (
            <div className="empty-panel">
              <h2>No public tracks</h2>
              <p>{user.username} hasn&rsquo;t uploaded any public tracks.</p>
            </div>
          )}
          {state.trackLimitHit && (
            <p className="list-note">Showing the first {tracks.length} uploads. <a href={user.permalink_url} target="_blank" rel="noreferrer">Continue on soundcloud.com ↗</a></p>
          )}
        </div>
      )}
    </div>
  );
}
