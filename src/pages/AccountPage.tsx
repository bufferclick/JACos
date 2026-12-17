import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  getPublicProfile,
  getPreviewProfile,
  getProfilePlaylists,
  type ProfilePlaylistSummary,
  type RemoteProfile,
  pullLibrary,
  updateProfile,
} from '../lib/supabase';
import { currentUsername, isSignedIn } from '../lib/account';
import { getPublicPlaylist } from '../lib/publicPlaylists';
import { getLocalPlaylist } from '../lib/localLibrary';
import { useDocumentTitle, navigate, openProfileSettings, soundcloudArtistPath, soundcloudTrackPath } from '../lib/router';
import { toast } from '../lib/toast';
import { fmtFullCount } from '../lib/format';
import { artwork, type SCTrack } from '../lib/soundcloud';
import TrackRow from '../components/TrackRow';
import OwnerBadge from '../components/OwnerBadge';
import { fmtListening } from '../components/Leaderboard';
import { trackCardHref } from '../lib/jacosSongs';
import { usePlayer } from '../state/PlayerContext';
import type { LocalPlaylist } from '../lib/localLibrary';
import { useUnblockCount } from '../hooks/useUnblockCount';
import UnblockedSheet from '../components/UnblockedSheet';
import {
  deleteMySong,
  getHypes,
  getFame,
  getMyHypes,
  getSongsBy,
  hypeProfile,
  songToTrack,
  toggleSongLike,
  getMySongLikes,
  unhypeProfile,
  getHypedPeopleOf,
  type FameEntry,
  type HypeRow,
  type HypedProfile,
  type JacosSong,
} from '../lib/jacosSongs';
import { onLiveChange } from '../lib/live';
import { applyProfileTheme, isProfileTheme, setThemeOwner } from '../lib/theme';
import { fmtDuration } from '../lib/format';
import { publicUrl } from '../lib/urls';

/**
 * `/username` — someone's JACo's profile.
 *
 * Public by default: their top four most-played tracks as the artwork grid
 * (a half grid when they've played fewer than four), likes, playlists and a
 * play counter. The owner additionally gets profile settings inline.
 *
 * A playlist no longer hijacks this path: `/<name>` is always an account, and
 * `/playlist/<name>` is always a playlist. When no account matches, the page
 * says so and *offers* the playlist with the same name instead of silently
 * replacing the profile.
 */
export default function AccountPage({ username, preview = false }: { username: string; preview?: boolean }) {
  const [state, setState] = useState<'loading' | 'ready' | 'missing'>('loading');
  const [profile, setProfile] = useState<RemoteProfile | null>(null);
  const [library, setLibrary] = useState<{ likes?: SCTrack[]; playlists?: LocalPlaylist[] } | null>(null);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [libraryFailed, setLibraryFailed] = useState(false);
  const [profilePlaylists, setProfilePlaylists] = useState<ProfilePlaylistSummary[] | null>(null);
  const [profilePlaylistsLoading, setProfilePlaylistsLoading] = useState(false);
  const [profilePlaylistsFailed, setProfilePlaylistsFailed] = useState(false);
  const [tab, setTab] = useState<'likes' | 'playlists' | 'songs'>('songs');
  const [songs, setSongs] = useState<JacosSong[]>([]);
  const [hyped, setHyped] = useState(false);
  const [fameOpen, setFameOpen] = useState(false);
  const [fameRows, setFameRows] = useState<FameEntry[] | null>(null);
  const [hypesOpen, setHypesOpen] = useState(false);
  const [hypePeople, setHypePeople] = useState<HypeRow[] | null>(null);
  /**
   * The other half of the pair: who *this* profile hypes.
   *
   * Followers and Following, under the names the app uses. Hypes is who hyped
   * them; Hyped is who they hyped. There is no separate "Following" stat:
   * hyping *is* following, and two numbers for one thing was a bug, not a pair.
   */
  /** the artists whose uploads the signed-in account follows (a device list) */
  /** the third of the pair: who this profile has actually hyped */
  const [hypedOpen, setHypedOpen] = useState(false);
  const [hypedPeople, setHypedPeople] = useState<HypedProfile[] | null>(null);
  const [hypeBusy, setHypeBusy] = useState(false);
  const { playQueue } = usePlayer();
  const [editing, setEditing] = useState(false);
  const [displayName, setDisplayName] = useState('');
  const [bio, setBio] = useState('');
  const [isPublic, setIsPublic] = useState(true);
  /** per-section privacy, saved the moment it is toggled */
  const [privacy, setPrivacy] = useState({ plays: false, most_played: false, likes: false, playlists: false, fame: false, songs: false });
  const [savingProfile, setSavingProfile] = useState(false);
  /** a playlist with the same name, offered as a link — never auto-redirected to */
  const [sameName, setSameName] = useState<{ kind: 'local' | 'public'; slug: string } | null>(null);
  useDocumentTitle(username);

  /** bumped by a live ping, so one effect owns every refetch */
  const [liveTick, setLiveTick] = useState(0);
  /** the state the page is *currently* showing, for refresh decisions */
  const stateRef = useRef<string>('loading');
  stateRef.current = state;
  const me = currentUsername();
  /*
   * In preview, "me" is nobody.
   *
   * Every difference between your profile and a visitor's is `isMe`: the links
   * on the stats, the private-library panel, the edit buttons, the Hype button.
   * Previewing by pretending to be a visitor is therefore exactly one line —
   * and it cannot drift from the real visitor's view, because it *is* that view.
   */
  const isMe = !preview && !!me && me === username.toLowerCase();
  const { current, status } = usePlayer();

  useEffect(() => {
    let cancelled = false;
    /*
     * Only a *first* load shows the skeleton.
     *
     * Every live ping bumped `liveTick` and this effect re-ran — and it began by
     * setting the page back to `loading`, so a background change (someone hyped
     * somebody, an upload was reviewed) replaced the whole profile with the
     * skeleton for a second. On a page with the album-art grid and a song list
     * that reads as "it reloaded itself for no reason".
     */
    setState((prev) => (prev === 'ready' ? prev : 'loading'));
    (async () => {
      const p = await (preview ? getPreviewProfile(username) : getPublicProfile(username));
      if (cancelled) return;
      if (!p && stateRef.current === 'ready') {
        // a refresh that failed is not evidence the account vanished: keep the
        // page it is already showing rather than replacing it with "no profile"
        return;
      }
      if (!p) {
        // Not an account. Do NOT jump to a playlist with the same name — that
        // is what made /buffer feel broken. Offer it as a choice instead.
        const local = getLocalPlaylist(username);
        if (local) {
          if (!cancelled) setSameName({ kind: 'local', slug: username });
          if (!cancelled) setState('missing');
          return;
        }
        const playlist = await getPublicPlaylist(username).catch(() => null);
        if (cancelled) return;
        if (playlist) setSameName({ kind: 'public', slug: playlist.slug });
        setState('missing');
        return;
      }
      setProfile(p);
      setDisplayName(p.display_name ?? '');
      setBio(p.bio ?? '');
      setIsPublic(p.is_public);
      /*
       * The *stored* preference, not this caller's view.
       *
       * `hide_*` is "hidden from you" — false for the owner by design, so
       * seeding from it made every switch read as ON after a reload and a
       * section you had switched off "came back". `my_hide_*` is the saved
       * value and is only ever sent to the owner.
       */
      const mine = (key: 'plays' | 'most_played' | 'likes' | 'playlists' | 'fame' | 'songs') => {
        const stored = p[`my_hide_${key}` as keyof typeof p];
        return typeof stored === 'boolean' ? stored : !!p[`hide_${key}` as keyof typeof p];
      };
      setPrivacy({
        plays: mine('plays'),
        most_played: mine('most_played'),
        likes: mine('likes'),
        playlists: mine('playlists'),
        fame: mine('fame'),
        songs: mine('songs'),
      });
      setState('ready');
      // Owners get their private library through the authenticated pull. A
      // visitor gets only the playlist rows the profile has chosen to share;
      // the RPC checks visibility and strips edit keys on the server.
      if (isMe) {
        setLibraryLoading(true);
        const lib = (await pullLibrary()) as { likes?: SCTrack[]; playlists?: LocalPlaylist[] } | null;
        if (!cancelled) {
          setLibrary(lib);
          setLibraryFailed(lib === null);
          setLibraryLoading(false);
        }
      } else if (!p.hide_playlists) {
        setProfilePlaylistsLoading(true);
        const rows = await getProfilePlaylists(p.username);
        if (!cancelled) {
          setProfilePlaylists(rows);
          setProfilePlaylistsFailed(rows === null);
          setProfilePlaylistsLoading(false);
        }
      } else {
        setProfilePlaylists([]);
        setProfilePlaylistsFailed(false);
        setProfilePlaylistsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [username, isMe, preview, liveTick]);

  // Keep the hash deep links used by profile stat counts functional on both
  // direct loads and browser back/forward, including on mobile.
  useEffect(() => {
    if (state !== 'ready' || !profile) return;
    let scrollTimer: number | null = null;
    const syncHash = () => {
      const section = window.location.hash.slice(1).toLowerCase();
      if (section === 'likes' && !profile.hide_likes) setTab('likes');
      else if (section === 'playlists' && !profile.hide_playlists) setTab('playlists');
      else if (section === 'songs') setTab('songs');
      else return;
      if (scrollTimer !== null) window.clearTimeout(scrollTimer);
      scrollTimer = window.setTimeout(() => scrollToSection(section), 80);
    };
    syncHash();
    window.addEventListener('hashchange', syncHash);
    window.addEventListener('popstate', syncHash);
    return () => {
      if (scrollTimer !== null) window.clearTimeout(scrollTimer);
      window.removeEventListener('hashchange', syncHash);
      window.removeEventListener('popstate', syncHash);
    };
  }, [state, profile?.username, profile?.hide_likes, profile?.hide_playlists]);

  /*
   * Numbers on this page change while you are on it (a hype, a review, an
   * upload). Refreshing on *every* event is what made the page feel like it
   * reloaded at random: liking a song is a social change, and the like fired
   * this, which refetched the profile and the songs, which re-rendered the whole
   * page. Events are coalesced into one refresh per 1.5 seconds, and a like is
   * excluded entirely (nothing on the page's counters depends on it).
   */
  useEffect(() => {
    let timer: number | null = null;
    const bump = () => {
      if (timer !== null) return;
      timer = window.setTimeout(() => {
        timer = null;
        setLiveTick((t) => t + 1);
      }, 1500);
    };
    const offLive = onLiveChange(bump);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      offLive();
    };
  }, []);

  // JACo's uploads: public, shown on every profile (this is what makes a profile
  // a place to listen, not just a stats card)
  useEffect(() => {
    let cancelled = false;
    void getSongsBy(username).then((rows) => {
      if (!cancelled) setSongs(rows);
    });
    return () => {
      cancelled = true;
    };
  }, [username, liveTick]);

  useEffect(() => {
    if (isMe || !isSignedIn()) {
      setHyped(false);
      return;
    }
    void getMyHypes().then((names) => setHyped(names.includes(username.toLowerCase())));
  }, [username, isMe, liveTick]);

  // the list behind the Hypes number: who, not just how many
  useEffect(() => {
    if (!hypesOpen || !profile) return;
    let alive = true;
    setHypePeople(null);
    void getHypes(profile.username).then((rows) => {
      if (alive) setHypePeople(rows);
    });
    return () => {
      alive = false;
    };
  }, [hypesOpen, profile?.username, liveTick]);

  /**
   * Hyped = everyone whose profile this one has pressed Hype on.
   *
   * Following = everyone whose *uploads* it follows. They are different lists on
   * purpose: one is a person saying they like you, the other is following an
   * artist's songs. Both are public, like Hypes.
   */
  useEffect(() => {
    if (!hypedOpen || !profile) return;
    let alive = true;
    setHypedPeople(null);
    void getHypedPeopleOf(profile.username).then((rows) => {
      if (alive) setHypedPeople(rows);
    });
    return () => {
      alive = false;
    };
  }, [hypedOpen, profile?.username, liveTick]);


  /** Fame is a history, not a mystery number: open it and read every award. */
  useEffect(() => {
    if (!fameOpen || !profile) return;
    let alive = true;
    setFameRows(null);
    void getFame(profile.username).then((rows) => {
      if (alive) setFameRows(rows);
    });
    return () => {
      alive = false;
    };
  }, [fameOpen, profile?.username, liveTick]);

  /**
   * Wear this profile's colours — and only on this page.
   *
   * A theme belongs to the account, not the visitor: while you are on
   * `/<someone>` the app is painted in their accent, and the moment you go
   * anywhere else it is torn back off to your own theme. There is no state
   * stored for a visitor beyond the profile row itself.
   */
  useEffect(() => {
    setThemeOwner(username);
    return () => setThemeOwner(null);
  }, [username]);

  useEffect(() => {
    const theme = profile?.theme;
    const custom = profile?.theme_custom ?? null;
    if (isProfileTheme(theme)) {
      applyProfileTheme(theme, custom);
      return () => applyProfileTheme(null);
    }
    // the row has not arrived yet (or has no theme): fall back to asking, so a
    // stored custom colour is still worn even if the profile payload is thin
    let alive = true;
    void getPublicProfile(username).then((p) => {
      if (!alive || !p) return;
      if (isProfileTheme(p.theme)) applyProfileTheme(p.theme, p.theme_custom ?? null);
    });
    return () => {
      alive = false;
      applyProfileTheme(null);
    };
  }, [profile?.theme, profile?.theme_custom, profile?.username, username]);

  const topTracks = useMemo(() => (profile?.top_tracks ?? []).slice(0, 4), [profile]);
  /**
   * Seconds of audio actually played.
   *
   * The server's number only. This used to be `max(server, local)` to paper over
   * a flush that could be lost, and the local counter is shared by the whole
   * browser — so every account opened in the same browser inherited the same
   * "listening time", which is why every profile showed an identical, made-up
   * figure. A flush lost by closing the tab costs a few seconds; a number that
   * is the same for everybody costs the feature its meaning.
   */
  const listenSeconds = profile?.listen_seconds ?? 0;
  const plays = profile?.plays ?? 0;
  const title = profile?.display_name?.trim() || profile?.username || username;
  const profilePlaylistRows: ProfilePlaylistSummary[] | null = isMe
    ? library?.playlists?.map((playlist) => ({
        id: playlist.id,
        name: playlist.name,
        createdAt: playlist.createdAt,
        updatedAt: playlist.updatedAt,
        track_count: playlist.tracks.length,
        artwork_url: playlist.tracks[0]?.artwork_url ?? null,
      })) ?? null
    : profilePlaylists;
  const playlistRowsLoading = isMe ? libraryLoading : profilePlaylistsLoading;
  const playlistRowsFailed = isMe ? libraryFailed : profilePlaylistsFailed;

  /**
   * Save the profile — automatically.
   *
   * The "Save profile" button was doing what a save button does, but the edit
   * panel is three fields and two switches; asking someone to remember to press
   * it meant "I turned off public and nothing happened". Changes are debounced
   * 800ms and written on their own, and the switch itself is optimistic.
   */
  const saveTimer = useRef<number | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const saveNow = useCallback(
    async (patch: Parameters<typeof updateProfile>[0]) => {
      setSavingProfile(true);
      try {
        await updateProfile(patch);
        setSavedAt(Date.now());
        return true;
      } catch (err) {
        toast(err instanceof Error ? err.message : 'Could not save the profile.');
        return false;
      } finally {
        setSavingProfile(false);
      }
    },
    [],
  );

  /** text fields: debounce, so typing a bio is one request, not forty */
  useEffect(() => {
    if (!editing || !isMe || !profile) return;
    if (displayName === (profile.display_name ?? '') && bio === (profile.bio ?? '')) return;
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      const next = { display_name: displayName.trim(), bio: bio.trim() };
      setProfile((p) => (p ? { ...p, ...next } : p));
      void saveNow(next);
    }, 800);
    return () => {
      if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    };
  }, [displayName, bio, editing, isMe, profile, saveNow]);

  /** switches: write immediately, and reflect the value the user just chose */
  const setPublic = (next: boolean) => {
    const previous = isPublic;
    setIsPublic(next);
    setProfile((p) => (p ? { ...p, is_public: next } : p));
    void saveNow({ is_public: next }).then((saved) => {
      if (!saved) {
        setIsPublic(previous);
        setProfile((p) => (p ? { ...p, is_public: previous } : p));
      }
    });
  };
  const togglePrivacy = (key: 'plays' | 'most_played' | 'likes' | 'playlists' | 'fame' | 'songs', next: boolean) => {
    /*
     * One switch, one write, and the stored value follows.
     *
     * `hide_*` is the visitor-facing view, so keep the owner's profile data
     * intact while optimistically updating only the switch. `my_hide_*` is the
     * server-supplied preference that seeds it again after a refresh.
     */
    const previous = privacy[key];
    const updated = { ...privacy, [key]: next };
    setPrivacy(updated);
    // Owners keep seeing their own data; only the visitor-facing response hides it.
    void saveNow({
      hide_plays: updated.plays,
      hide_most_played: updated.most_played,
      hide_likes: updated.likes,
      hide_playlists: updated.playlists,
      hide_fame: updated.fame,
      hide_songs: updated.songs,
    }).then((saved) => {
      if (!saved) {
        setPrivacy((current) => current[key] === next ? { ...current, [key]: previous } : current);
      }
    });
  };

  if (state === 'loading') {
    return (
      <div className="page container account-page" aria-busy="true">
        <div className="account-hero">
          <div className="skel" style={{ width: 132, height: 132, borderRadius: '50%' }} />
          <div style={{ flex: 1 }}>
            <div className="skel" style={{ width: 220, height: 30, marginBottom: 12 }} />
            <div className="skel" style={{ width: 160, height: 16 }} />
          </div>
        </div>
        <div className="top-grid">
          {Array.from({ length: 4 }).map((_, i) => <div key={i} className="skel" style={{ aspectRatio: '1', borderRadius: 8 }} />)}
        </div>
      </div>
    );
  }

  // A banned account is still a real account: its page says who it is, with the
  // label, and shows nothing else. Silence would look like a typo in the URL.
  if (profile?.is_banned) {
    return (
      <div className="page container account-page">
        <div className="banned-profile">
          <h1 className="banned-name">
            {profile.username} <span className="banned-tag">[BANNED]</span>
          </h1>
          <p className="banned-note">This account has been banned. Its songs, likes and playlists are not shown.</p>
        </div>
      </div>
    );
  }

  if (state === 'missing' || !profile) {
    return (
      <div className="page container">
        <div className="empty-panel">
          <h2>No JACo’s profile called “{username}”</h2>
          <p>
            Usernames are 2–24 characters: letters, digits and <code>. _ - ? !</code>, no spaces.
            {!isSignedIn() && <> Want it? <button className="linkish" onClick={() => navigate('/signin')}>Create an account</button>.</>}
          </p>
          {sameName && (
            <p className="empty-aside">
              There is a <strong>playlist</strong> called “{username}” though —{' '}
              <a className="linkish" href={`/playlist/${encodeURIComponent(sameName.slug)}`}>open /playlist/{sameName.slug}</a>.
            </p>
          )}
          <div className="empty-actions">
            <a className="btn btn-outline btn-sm" href={`/soundcloud/${encodeURIComponent(username)}`}>
              Look for “{username}” on SoundCloud instead
            </a>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="page container account-page">
      {preview && (
        /*
         * A visitor's view, said out loud.
         *
         * Nothing on this page is editable in preview — the edit panel, the
         * switches, the private-library tab and the Hype button are all keyed
         * off `isMe`, which is false here — so the banner is the only way back
         * to the page you actually own.
         */
        <div className="preview-banner" role="status">
          <strong>Preview</strong>
          <span>This is @{username} as a visitor sees it.</span>
          <a className="btn btn-sm btn-outline" href={`/${encodeURIComponent(username)}`}>
            Back to my profile
          </a>
        </div>
      )}
      {/* ---------------- hero ---------------- */}
      <header className="account-hero">
        {/* A chosen song is the picture; otherwise 1 fully-listened track fills
            the circle, 2 halves it, 3 thirds it, 4 quarters it. */}
        {profile.pfp_track?.artwork_url ? (
          /*
           * One rounded square holding the chosen picture, not a circle with a
           * single flat colour inside it. A 132px round crop of a cover shows a
           * patch of sky; a square shows the cover.
           */
          <div
            className="account-avatar is-chosen"
            title={`Artwork from ${profile.pfp_track.title}`}
          >
            <span className="account-avatar-cell">
              <img src={artwork(profile.pfp_track.artwork_url, 't300x300') ?? ''} alt="" />
            </span>
          </div>
        ) : (
        <div className={`account-avatar grid-${Math.min(4, topTracks.length) || 0}${topTracks.length === 0 ? ' is-empty' : ''}`}>
          {topTracks.slice(0, 4).map((t, i) => {
            const art = artwork(t.artwork_url, 't300x300');
            return (
              <span key={`${t.id}-${i}`} className="account-avatar-cell">
                {art ? <img src={art} alt="" loading="lazy" /> : <span className="account-avatar-fallback" aria-hidden="true">{t.title.slice(0, 1)}</span>}
              </span>
            );
          })}
          {topTracks.length === 0 && <span className="account-avatar-empty" aria-hidden="true">♪</span>}
        </div>
        )}

        <div className="account-info">
          <h1 className="account-name">
            {title}
            {/* exactly one badge: the named one when there is one, otherwise
                "Site Owner". Two badges beside a name is a wall, not a label —
                and the permissions do not need advertising. */}
            {(profile.badge || profile.is_site_owner) && (
              <OwnerBadge label={profile.badge ?? null} />
            )}
          </h1>
          <p className="account-handle">
            <span>@{profile.username}</span>
            {!profile.is_public && <span className="account-private">private</span>}
          </p>
          {profile.bio && <p className="account-bio">{profile.bio}</p>}
          {/* On your own profile, Likes and Playlists open the matching library
              tab; visitors only get the public count, not an inert link to the
              owner-only library payload. Hypes and Hyped open their public people
              lists for everyone. Plays stays a number: another person's listening
              history is not a page. */}
          <dl className="account-stats">
            <div>
              <dt>Plays</dt>
              <dd>
                {profile.hide_plays ? (
                  <span className="stat-hidden" title="This profile keeps its listening private">—</span>
                ) : isMe ? (
                  <a className="stat-link" href={`/${encodeURIComponent(profile.username)}/most-played`} title="See every track and its play count">
                    {fmtFullCount(plays)}
                  </a>
                ) : (
                  /* somebody else's plays is a number, not a door: their
                     listening history is theirs */
                  <span title={`${fmtFullCount(plays)} songs played to three quarters`}>{fmtFullCount(plays)}</span>
                )}
              </dd>
            </div>
            <div>
              <dt>Listening</dt>
              <dd>
                {profile.hide_plays ? (
                  <span className="stat-hidden" title="This profile keeps its listening private">—</span>
                ) : (
                  <span title={`${fmtFullCount(Math.round(listenSeconds))} seconds of audio played`}>
                    {fmtListening(listenSeconds)}
                  </span>
                )}
              </dd>
            </div>
            <div>
              <dt>Likes</dt>
              {/* switched off must read as a dash, not as the number: that is
                  the whole point of "what your profile shows" */}
              <dd>
                {profile.hide_likes ? (
                  <span className="stat-hidden" title="This profile keeps its likes private">—</span>
                ) : (
                  <a
                    className="stat-link"
                    href={`/${encodeURIComponent(profile.username)}#likes`}
                    onClick={(event) => { event.preventDefault(); openLibraryTab('likes'); }}
                    title={`See ${isMe ? 'your' : `${title}’s`} liked tracks`}
                  >
                    {fmtFullCount(profile.track_count)}
                  </a>
                )}
              </dd>
            </div>
            <div>
              <dt>Playlists</dt>
              <dd>
                {profile.hide_playlists ? (
                  <span className="stat-hidden" title="This profile keeps its playlists private">—</span>
                ) : (
                  <a
                    className="stat-link"
                    href={`/${encodeURIComponent(profile.username)}#playlists`}
                    onClick={(event) => { event.preventDefault(); openLibraryTab('playlists'); }}
                    title={`See ${isMe ? 'your' : `${title}’s`} public playlists`}
                  >
                    {fmtFullCount(isMe ? profile.playlist_count : (profilePlaylistRows?.length ?? 0))}
                  </a>
                )}
              </dd>
            </div>
            <div>
              <dt>Fame</dt>
              {/*
                Fame used to be a link that scrolled to the songs section — a
                number that looked clickable and then dropped you into the
                middle of the page for no reason. It is just a number now; the
                one line under the stats explains where it comes from.
              */}
              <dd>
                {profile.hide_fame ? (
                  <span className="stat-hidden" title="This profile keeps its fame private">—</span>
                ) : (
                  <button
                    type="button"
                    className="stat-link"
                    onClick={() => setFameOpen(true)}
                    title="See every fame award — +1 per accepted song, +10 for an accepted unblock"
                  >
                    {fmtFullCount(profile.fame ?? 0)}
                  </button>
                )}
              </dd>
            </div>
            <div>
              <dt>Hypes</dt>
              <dd>
                <button
                  type="button"
                  className="stat-link"
                  onClick={() => setHypesOpen(true)}
                  title="See everyone who hyped this profile"
                  aria-label={`See everyone who hyped ${profile.username}`}
                >
                  {fmtFullCount(profile.hypes ?? 0)}
                </button>
              </dd>
            </div>
            <div>
              <dt>Hyped</dt>
              <dd>
                <button
                  type="button"
                  className="stat-link"
                  onClick={() => setHypedOpen(true)}
                  title="See everyone this profile has hyped"
                  aria-label={`See the profiles ${profile.username} has hyped`}
                >
                  {profile.hypes_of != null ? fmtFullCount(profile.hypes_of) : '—'}
                </button>
              </dd>
            </div>
          </dl>
          <p className="fame-hint">
            Fame comes from uploading songs to JACo’s: <strong>+1</strong> per accepted song, <strong>+10</strong> if it
            stands in for a blocked one.
          </p>
          <div className="account-actions">
            {isMe ? (
              <>
                {/* the same editor as Settings → Profile: one place to change
                    name, bio, picture and the danger zone */}
                <button className="btn btn-outline btn-sm" onClick={() => openProfileSettings()}>
                  Edit profile
                </button>
                <button className="btn btn-ghost btn-sm" onClick={() => void copyLink()}>Copy profile link</button>
                {/* your profile, from the outside: the switches are invisible from in here */}
                <a className="btn btn-outline btn-sm" href={`/${encodeURIComponent(profile.username)}/preview`}>
                  Preview profile
                </a>
                <a className="btn btn-orange-solid btn-sm" href="/upload">+ Upload a song</a>
              </>
            ) : (
              <>
                <button
                  className={`btn btn-sm ${hyped ? 'btn-outline' : 'btn-orange-solid'}`}
                  disabled={hypeBusy}
                  onClick={() => {
                    setHypeBusy(true);
                    void (hyped ? unhypeProfile(profile.username) : hypeProfile(profile.username)).then((res) => {
                      setHypeBusy(false);
                      if (!res.ok) {
                        toast(!isSignedIn() ? 'Sign in to hype a profile.' : res.error || 'Could not hype that profile.');
                        return;
                      }
                      /*
                       * The number moves on the press, not on a round trip.
                       *
                       * It used to bump `liveTick`, and `liveTick` cannot refetch
                       * sooner than 1.5s — so a hype looked like it had done
                       * nothing right up until you doubted it. The count is
                       * adjusted here, and the refetch that follows is only there
                       * to correct it if the server disagrees.
                       */
                      setHyped(!hyped);
                      setProfile((p) =>
                        p ? { ...p, hypes: Math.max(0, (p.hypes ?? 0) + (hyped ? -1 : 1)) } : p,
                      );
                      setHypePeople(null);
                      setLiveTick((t) => t + 1);
                      toast(hyped ? 'Hype removed.' : `Hyped ${profile.username} — you will hear about their next upload.`);
                    });
                  }}
                >
                  {hyped ? 'Hyped ✓' : 'Hype'}
                </button>
                <button className="btn btn-ghost btn-sm" onClick={() => void copyLink()}>Copy profile link</button>
              </>
            )}
          </div>
        </div>
      </header>

      {editing && isMe && (
        <section className="account-edit" aria-label="Edit profile">
          <div className="edit-head">
            <h2>Edit profile</h2>
            <span className={`edit-status${savingProfile ? ' is-saving' : ''}`} aria-live="polite">
              {savingProfile ? 'Saving…' : savedAt ? 'Saved' : 'Changes save themselves'}
            </span>
          </div>

          <label className="field-label" htmlFor="display-name">Display name</label>
          <input
            id="display-name"
            className="text-input"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder={profile.username}
            maxLength={40}
          />

          <label className="field-label" htmlFor="bio">Bio</label>
          <textarea
            id="bio"
            className="text-input"
            value={bio}
            onChange={(e) => setBio(e.target.value)}
            rows={3}
            maxLength={280}
            placeholder="A line about your taste."
          />

          <h3 className="edit-sub">Who can see what</h3>
          <p className="edit-note">
            Switch anything off and it disappears for everyone but you. Hypes and Hyped are the exception —
            they are the public record of who wants to hear what, so they always show.
          </p>

          <div className="privacy-row is-switch account-visibility">
            <span className="privacy-row-text">
              <strong>Public profile</strong>
              <small>Off means only you can open this page. Your songs stay playable from /songs.</small>
            </span>
            <label className="switch privacy-switch">
              <input
                type="checkbox"
                checked={isPublic}
                onChange={(e) => setPublic(e.target.checked)}
                aria-label="Public profile"
              />
              <span className="switch-track" aria-hidden="true"><span className="switch-thumb" /></span>
            </label>
          </div>

          <div className={`privacy-list${isPublic ? '' : ' is-muted'}`} aria-label="Sections others can see">
            {([
              ['most_played', 'Most played', 'The four tracks you played most and the artwork grid.'],
              ['plays', 'Plays and listening', 'Your total play count and listening time.'],
              ['likes', 'Likes', 'How many tracks you have liked.'],
              ['playlists', 'Playlists', 'How many playlists you have made.'],
              ['fame', 'Fame', 'Your fame total and the history behind it.'],
              ['songs', 'Songs', 'The songs you have uploaded to JACo’s.'],
            ] as const).map(([key, label, note]) => (
              <label key={key} className={`privacy-row is-switch${!privacy[key] ? ' is-on' : ''}`}>
                <span className="privacy-row-text">
                  <strong>{label}</strong>
                  <small>{isPublic ? note : 'Hidden while your profile is private.'}</small>
                </span>
                <span className="switch privacy-switch">
                  <input
                    type="checkbox"
                    checked={!privacy[key]}
                    disabled={!isPublic}
                    onChange={(e) => togglePrivacy(key, !e.target.checked)}
                    aria-label={`Show ${label} on your profile`}
                  />
                  <span className="switch-track" aria-hidden="true"><span className="switch-thumb" /></span>
                </span>
              </label>
            ))}
            {/* not switchable, and said so instead of left as a silent gap */}
            <div className="privacy-row is-locked" aria-disabled="true">
              <span className="privacy-lock" aria-hidden="true">
                <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.6">
                  <rect x="3.4" y="7" width="9.2" height="6.4" rx="1.4" />
                  <path d="M5.6 7V5.2a2.4 2.4 0 0 1 4.8 0V7" strokeLinecap="round" />
                </svg>
              </span>
              <span>
                <strong>Hypes and Hyped</strong>
                <small>Always public — who hyped you, and who you hyped.</small>
              </span>
            </div>
          </div>

          <div className="edit-actions">
            <button className="btn btn-outline btn-sm" onClick={() => setEditing(false)}>Done</button>
          </div>
        </section>
      )}

      {/* ---------------- top 4 grid ---------------- */}
      {profile.hide_most_played ? (
        <section className="account-section" aria-label="Most played">
          <div className="section-head"><h2>Most played</h2></div>
          <div className="empty-panel">
            <h2>Hidden</h2>
            <p>@{profile.username} keeps their Most played list private.</p>
          </div>
        </section>
      ) : (
      <section className="account-section" aria-label="Most played">
        <div className="section-head">
          <h2>Most played</h2>
          {/* You can only look at your own list: a profile shows the top four,
              which is what the page is for. */}
          {isMe && (
            <a className="section-link" href={`/${encodeURIComponent(profile.username)}/most-played`}>
              See every song and its play count
            </a>
          )}
        </div>
        {topTracks.length === 0 ? (
          <div className="empty-panel">
            <h2>No plays yet</h2>
            <p>Finish a track and it appears here — the four most-played become the artwork grid.</p>
          </div>
        ) : (
          <div className={`top-grid count-${topTracks.length}`}>
            {topTracks.map((t, i) => {
              const art = artwork(t.artwork_url, 't500x500');
              const rank = typeof t.plays === 'number' ? t.plays : 0;
              // Pressing a song opens its page (the user asked for exactly that);
              // the little play badge plays it without leaving the profile.
              // A JACO'S SONG IS NOT A SOUNDCLOUD SONG. `songToTrack` sets
              // `permalink_url` to `/<user>/<slug>`, which the old code read as
              // soundcloud.com/<user>/<slug> and sent you to
              // /soundcloud/-9261700198/-9261700198 — a page that cannot exist.
              const href = trackCardHref({
                id: t.id,
                username: t.username,
                jacos_slug: (t as { jacos_slug?: string | null }).jacos_slug ?? null,
                permalink_url: (t as { permalink_url?: string | null }).permalink_url ?? null,
              });
              const cardTitle = `${t.title}${rank ? ` — ${rank} play${rank === 1 ? '' : 's'}` : ''}`;
              return (
                <article key={`${t.id}-${i}`} className="top-card">
                  <div className="top-art">
                    <a className="top-art-link" href={href ?? undefined} aria-label={`Open ${t.title}`} title={cardTitle}>
                      {art ? <img src={art} alt="" loading="lazy" /> : <span className="top-art-fallback" aria-hidden="true">{t.title.slice(0, 1)}</span>}
                      <span className="top-rank" aria-hidden="true">#{i + 1}</span>
                      {rank > 0 && <span className="top-plays">{fmtFullCount(rank)} play{rank === 1 ? '' : 's'}</span>}
                    </a>
                    <button
                      type="button"
                      className="top-play"
                      aria-label={`Play ${t.title}`}
                      title={`Play ${t.title}`}
                      onClick={() => playQueue(
                        [{ id: Number(t.id), title: t.title, duration: 0, artwork_url: t.artwork_url }],
                        0,
                        { type: 'single', id: Number(t.id), title: t.title },
                      )}
                    >
                      <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M9 6.4v11.2a.85.85 0 0 0 1.3.72l8.9-5.6a.85.85 0 0 0 0-1.44l-8.9-5.6A.85.85 0 0 0 9 6.4Z" /></svg>
                    </button>
                    <CardUnblocks track={t} />
                  </div>
                  <a className="top-title-link" href={href ?? undefined} title={cardTitle}>
                    <span className="top-title">{t.title}</span>
                  </a>
                  <span className="top-sub">{t.username ?? 'SoundCloud'}</span>
                </article>
              );
            })}
          </div>
        )}
      </section>
      )}

      {/* ---------------- library ---------------- */}
      <section
        className="account-section"
        id="account-library"
        aria-label={isMe ? 'Your library' : `${title}'s library`}
      >
        {!isMe && (profile.hide_likes || profile.hide_playlists) && (
          <div className="empty-panel">
            <h2>Library privacy</h2>
            <p>
              @{profile.username} keeps their {profile.hide_likes && profile.hide_playlists ? 'Likes and Playlists' : profile.hide_likes ? 'Likes' : 'Playlists'} private.
            </p>
          </div>
        )}
        <div className="tabs" role="tablist" aria-label={isMe ? 'Your library' : `${title}'s profile sections`}>
          <button
            role="tab"
            aria-selected={tab === 'songs'}
            aria-controls="songs"
            className={`tab${tab === 'songs' ? ' is-active' : ''}`}
            onClick={() => openLibraryTab('songs')}
          >
            Songs <span className="tab-count">{isMe ? songs.length : fmtFullCount(profile.song_count ?? 0)}</span>
          </button>
          {!profile.hide_likes && (
            <button
              role="tab"
              aria-selected={tab === 'likes'}
              aria-controls="likes"
              className={`tab${tab === 'likes' ? ' is-active' : ''}`}
              onClick={() => openLibraryTab('likes')}
            >
              Likes <span className="tab-count">{isMe ? library?.likes?.length ?? profile.track_count : profile.track_count}</span>
            </button>
          )}
          {!profile.hide_playlists && (
            <button
              role="tab"
              aria-selected={tab === 'playlists'}
              aria-controls="playlists"
              className={`tab${tab === 'playlists' ? ' is-active' : ''}`}
              onClick={() => openLibraryTab('playlists')}
            >
              Playlists <span className="tab-count">{isMe ? library?.playlists?.length ?? profile.playlist_count : profilePlaylistRows?.length ?? profile.playlist_count}</span>
            </button>
          )}
        </div>

        {tab === 'songs' && (
          <div id="songs" role="tabpanel">
            {isMe ? (
              <SongsSection
                key="mine"
                songs={songs}
                username={profile.username}
                isMe
                onDeleted={(id) => setSongs((prev) => prev.filter((x) => x.id !== id))}
              />
            ) : profile.hide_songs ? (
              <div className="empty-panel">
                <h2>Songs kept private</h2>
                <p>{title} does not share the songs they have uploaded.</p>
              </div>
            ) : (
              <SongsSection key={profile.username} songs={songs} username={profile.username} isMe={false} />
            )}
          </div>
        )}

        {tab === 'likes' && !profile.hide_likes && (
          <div id="likes" role="tabpanel">
            {isMe ? (
              (library?.likes?.length ?? 0) > 0 ? (
                <div className="track-list">
                  {library!.likes!.map((track, i) => (
                    <TrackRow
                      key={track.id}
                      track={track}
                      index={i}
                      queueTracks={library!.likes!}
                      source={{ type: 'tracks', id: 2_000_000_001, title: 'Likes' }}
                    />
                  ))}
                </div>
              ) : (
                <div className="empty-panel">
                  <h2>No likes yet</h2>
                  <p>Tap the heart on any track and it lands here, on every device you sign in to.</p>
                  <a className="btn btn-orange-solid btn-sm" href="/search">Find tracks</a>
                </div>
              )
            ) : (
              <div className="empty-panel">
                <h2>Likes</h2>
                <p>
                  {title} has liked {fmtFullCount(profile.track_count)} track{profile.track_count === 1 ? '' : 's'}. The full Likes list is only available to the profile owner.
                </p>
              </div>
            )}
          </div>
        )}

        {tab === 'playlists' && !profile.hide_playlists && (
          <div id="playlists" role="tabpanel">
            {playlistRowsLoading ? (
              <div className="empty-panel" aria-busy="true"><h2>Loading playlists…</h2></div>
            ) : playlistRowsFailed || profilePlaylistRows === null ? (
              <div className="empty-panel">
                <h2>Couldn’t load playlists</h2>
                <p>Try again in a moment.</p>
                <button className="btn btn-outline btn-sm" onClick={() => setLiveTick((tick) => tick + 1)}>Retry</button>
              </div>
            ) : profilePlaylistRows.length > 0 ? (
              <ul className="lib-list">
                {profilePlaylistRows.map((playlist) => (
                  <li key={playlist.id}>
                    <a
                      className="lib-item"
                      href={`/playlist/@${encodeURIComponent(profile.username)}/${encodeURIComponent(playlist.id)}`}
                    >
                      <span className="lib-item-art">
                        {artwork(playlist.artwork_url, 't200x200') ? (
                          <img src={artwork(playlist.artwork_url, 't200x200') ?? ''} alt="" loading="lazy" />
                        ) : (
                          <span className="lib-item-fallback" aria-hidden="true">{playlist.name.slice(0, 1).toUpperCase()}</span>
                        )}
                      </span>
                      <span className="lib-item-meta">
                        <span className="lib-item-title">{playlist.name}</span>
                        <span className="lib-item-sub">Playlist · {playlist.track_count} track{playlist.track_count === 1 ? '' : 's'}</span>
                      </span>
                    </a>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="empty-panel">
                <h2>{isMe ? 'No playlists yet' : 'No playlists to show'}</h2>
                <p>
                  {isMe
                    ? 'Make one from any track with the ＋ button — it follows you to other devices.'
                    : `${title} has not made any playlists yet.`}
                </p>
              </div>
            )}
          </div>
        )}
      </section>

      {current && status === 'playing' && (
        <p className="list-note">Now playing: {current.title}</p>
      )}

      {hypesOpen && (
        <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && setHypesOpen(false)}>
          <div className="modal modal-sm" role="dialog" aria-modal="true" aria-label={`People who hyped ${profile.username}`}>
            <div className="modal-body">
              <div className="dl-head">
                <div>
                  <h2 className="dl-title">Hyped by</h2>
                  <p className="dl-copy">
                    {fmtFullCount(profile.hypes ?? 0)} {profile.hypes === 1 ? 'person wants' : 'people want'} to hear
                    {' '}{isMe ? 'your' : `${title}’s`} next upload.
                  </p>
                </div>
                <button className="icon-btn" onClick={() => setHypesOpen(false)} aria-label="Close">
                  <svg width="16" height="16" viewBox="0 0 18 18" fill="none">
                    <path d="M4 4l10 10M14 4L4 14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                  </svg>
                </button>
              </div>
              {hypePeople === null ? (
                <p className="unblocked-note">Looking…</p>
              ) : hypePeople.length === 0 ? (
                <p className="unblocked-note">Nobody yet. The Hype button tells you about someone&rsquo;s next upload.</p>
              ) : (
                <ul className="hype-people">
                  {hypePeople.map((h) => (
                    <li key={`${h.username}-${h.at}`}>
                      <a href={`/${encodeURIComponent(h.username)}`} onClick={() => setHypesOpen(false)}>
                        {h.avatar_url ? (
                          <img src={h.avatar_url} alt="" width={32} height={32} loading="lazy" />
                        ) : (
                          <span className="hype-person-mark" aria-hidden="true" />
                        )}
                        <span>
                          <strong>{h.name?.trim() || h.username}</strong>
                          <small>@{h.username}</small>
                        </span>
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}
      {hypedOpen && (
        <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && setHypedOpen(false)}>
          <div className="modal modal-sm" role="dialog" aria-modal="true" aria-label={`Everyone ${profile.username} hyped`}>
            <div className="modal-body">
              <div className="dl-head">
                <div>
                  <h2 className="dl-title">Hyped</h2>
                  <p className="dl-copy">
                    Everyone {isMe ? 'you have' : `${title} has`} pressed Hype on — they hear about each of those
                    profiles&rsquo; next uploads.
                  </p>
                </div>
                <button className="icon-btn" onClick={() => setHypedOpen(false)} aria-label="Close">
                  <svg width="16" height="16" viewBox="0 0 18 18" fill="none">
                    <path d="M4 4l10 10M14 4L4 14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                  </svg>
                </button>
              </div>
              {hypedPeople === null ? (
                <p className="unblocked-note">Looking…</p>
              ) : hypedPeople.length === 0 ? (
                <p className="unblocked-note">
                  Nobody yet. Pressing Hype on a profile is what puts someone here.
                </p>
              ) : (
                <ul className="hype-people">
                  {hypedPeople.map((h) => (
                    <li key={`${h.username}-${h.at}`}>
                      <a href={`/${encodeURIComponent(h.username)}`} onClick={() => setHypedOpen(false)}>
                        {h.avatar_url ? (
                          <img src={h.avatar_url} alt="" width={32} height={32} loading="lazy" />
                        ) : (
                          <span className="hype-person-mark" aria-hidden="true">
                            {h.username.slice(0, 1).toUpperCase()}
                          </span>
                        )}
                        <span>
                          <strong>{h.name?.trim() || h.username}</strong>
                          <small>@{h.username}</small>
                        </span>
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}
      {fameOpen && (
        <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && setFameOpen(false)}>
          <div className="modal modal-sm" role="dialog" aria-modal="true" aria-label={`Fame earned by ${profile.username}`}>
            <div className="modal-body">
              <div className="dl-head">
                <div>
                  <h2 className="dl-title">Fame</h2>
                  <p className="dl-copy">
                    {fmtFullCount(profile.fame ?? 0)} fame — every award, newest first.
                  </p>
                </div>
                <button className="icon-btn" onClick={() => setFameOpen(false)} aria-label="Close">
                  <svg width="16" height="16" viewBox="0 0 18 18" fill="none">
                    <path d="M4 4l10 10M14 4L4 14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                  </svg>
                </button>
              </div>
              {fameRows === null ? (
                <p className="unblocked-note">Looking…</p>
              ) : fameRows.length === 0 ? (
                <p className="unblocked-note">
                  No fame yet. An accepted song is +1; an accepted unblock is +1 and +10.
                </p>
              ) : (
                <ul className="fame-list">
                  {fameRows.map((row, i) => (
                    <li key={`${row.at}-${i}`}>
                      <span className={`fame-amount${row.amount >= 10 ? ' is-big' : ''}`} aria-label={`plus ${row.amount} fame`}>
                        +{row.amount}
                      </span>
                      <span className="fame-reason">
                        <strong>{fameReasonText(row.reason)}</strong>
                        {row.detail && (
                          <small>
                            {(() => {
                              const d = fameDetail(row.detail);
                              if (!d.href) return d.title;
                              return (
                                <>
                                  {d.title} — <a href={d.href}>{d.path}</a>
                                </>
                              );
                            })()}
                          </small>
                        )}
                      </span>
                      <time dateTime={row.at} title={new Date(row.at).toLocaleString()}>
                        {relativeDay(row.at)}
                      </time>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );

  function openLibraryTab(next: 'songs' | 'likes' | 'playlists'): void {
    if (!profile || (next === 'likes' && profile.hide_likes) || (next === 'playlists' && profile.hide_playlists)) return;
    setTab(next);
    const url = new URL(window.location.href);
    url.hash = next;
    if (window.location.href !== url.href) window.history.pushState({ profileTab: next }, '', url);
    scrollToSection(next);
  }

  function scrollToSection(id: string): void {
    window.setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80);
  }

  async function copyLink(): Promise<void> {
    try {
      await navigator.clipboard.writeText(publicUrl(`/${encodeURIComponent(profile?.username ?? '')}`));
      toast('Profile link copied.');
    } catch {
      toast(`/${profile?.username}`);
    }
  }
}

/**
 * The JACo's songs on a profile. These are the tracks the person uploaded
 * themselves — they play, like, queue and download exactly like any other.
 */
function SongsSection({
  songs,
  username,
  isMe,
  onDeleted,
}: {
  songs: JacosSong[];
  username: string;
  isMe: boolean;
  onDeleted?: (id: string) => void;
}) {
  const { playQueue, current, status, toggle } = usePlayer();
  const me = currentUsername();
  /*
   * Like state, per song: the tally *and* whether this account likes it.
   *
   * The old version showed a bare number and had no idea whether you had
   * already liked the song, so the first press looked like it did nothing, the
   * second looked like a bug, and the number reset the moment the profile
   * refetched. Now the heart is filled when you like it, pressing is optimistic,
   * and a failure puts the old value back with a reason.
   */
  const [likes, setLikes] = useState<Record<string, number>>(() =>
    Object.fromEntries(songs.map((s) => [s.slug, typeof s.likes === 'number' ? s.likes : 0])),
  );
  const [liked, setLiked] = useState<Set<string>>(() => new Set());
  const [busyLike, setBusyLike] = useState<Set<string>>(() => new Set());
  /**
   * Which songs the person has pressed in this session.
   *
   * Two things were resetting the heart: a refetch of the song list arriving
   * with stale `likes` counts, and the likes RPC answering late with the state
   * from *before* the press. Anything already pressed is therefore never
   * overwritten by a fetch — the server is asked what it thinks, and the local
   * answer wins for anything touched here.
   */
  const touched = useRef<Set<string>>(new Set());

  // new rows from a refresh start with the server's count, not zero
  useEffect(() => {
    setLikes((prev) => {
      const next = { ...prev };
      for (const s of songs) {
        if (touched.current.has(s.slug)) continue;
        next[s.slug] = typeof s.likes === 'number' ? s.likes : next[s.slug] ?? 0;
      }
      return next;
    });
  }, [songs]);

  // who likes what, for this profile's songs
  useEffect(() => {
    let alive = true;
    void getMySongLikes(username, songs.map((s) => s.slug)).then((res) => {
      if (!alive) return;
      setLikes((prev) => {
        const next = { ...prev };
        for (const [slug, count] of Object.entries(res.likes)) {
          if (touched.current.has(slug)) continue;
          next[slug] = count;
        }
        return next;
      });
      setLiked((prev) => {
        const next = new Set(prev);
        for (const slug of res.liked) if (!touched.current.has(slug)) next.add(slug);
        return next;
      });
      // a song this account likes but that the session never pressed is the
      // server's word to give; a pressed one is not
      setLiked((prev) => {
        const serverLiked = new Set(res.liked);
        const next = new Set(prev);
        for (const song of songs) {
          if (touched.current.has(song.slug)) continue;
          if (serverLiked.has(song.slug)) next.add(song.slug);
          else next.delete(song.slug);
        }
        return next;
      });
    });
    return () => {
      alive = false;
    };
  }, [username, me, songs]);

  const likeSong = async (song: JacosSong) => {
    if (!me) {
      toast('Sign in to like a song.');
      return;
    }
    if (busyLike.has(song.slug)) return;
    const wasLiked = liked.has(song.slug);
    const before = likes[song.slug] ?? 0;

    // optimistic: the heart and the count move on the press, not on the round trip
    touched.current.add(song.slug);
    setBusyLike((prev) => new Set(prev).add(song.slug));
    setLiked((prev) => {
      const next = new Set(prev);
      if (wasLiked) next.delete(song.slug);
      else next.add(song.slug);
      return next;
    });
    setLikes((prev) => ({ ...prev, [song.slug]: Math.max(0, before + (wasLiked ? -1 : 1)) }));

    // make it liked, do not flip it: a stale server state must not undo the press
    const res = await toggleSongLike(song.username, song.slug, !wasLiked);
    setBusyLike((prev) => {
      const next = new Set(prev);
      next.delete(song.slug);
      return next;
    });
    if (!res) {
      // put it back exactly as it was, and say why
      setLiked((prev) => {
        const next = new Set(prev);
        if (wasLiked) next.add(song.slug);
        else next.delete(song.slug);
        return next;
      });
      setLikes((prev) => ({ ...prev, [song.slug]: before }));
      toast('Could not save that like — try again.');
      return;
    }
    setLikes((prev) => ({ ...prev, [song.slug]: res.likes }));
    setLiked((prev) => {
      const next = new Set(prev);
      if (res.liked) next.add(song.slug);
      else next.delete(song.slug);
      return next;
    });
  };

  if (songs.length === 0) {
    return (
      <div className="empty-panel">
        <h2>{isMe ? 'No songs yet' : `${username} has not uploaded anything`}</h2>
        <p>
          {isMe
            ? 'Upload your own audio and it lands here at /<you>/<song> — +1 fame for every accepted song.'
            : 'JACo’s songs are uploaded by the people who make them.'}
        </p>
        {isMe && <a className="btn btn-orange-solid btn-sm" href="/upload">+ Upload a song</a>}
      </div>
    );
  }

  const queue = songs.map(songToTrack);

  return (
    <div className="jacos-songs">
      <div className="section-head">
        <h2>
          Songs <span className="tab-count">{songs.length}</span>
        </h2>
        {isMe && <a className="btn btn-orange-solid btn-sm" href="/upload">+ Upload</a>}
      </div>
      <ul className="jacos-song-list">
        {songs.map((song, i) => {
          const track = queue[i];
          const playing = current?.id === track.id && status === 'playing';
          return (
            <li key={song.id} className="jacos-song-row">
              <button
                type="button"
                className="jacos-song-play"
                aria-label={playing ? 'Pause' : `Play ${song.title}`}
                /* pressing again pauses; the old handler reloaded from the start,
                   so "pause" looked like a restart with no sound */
                onClick={() => {
                  if (current?.id === track.id) toggle();
                  else playQueue([track], 0, { type: 'single', id: track.id, title: song.title });
                }}
              >
                {playing ? (
                  <svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1" /><rect x="14" y="5" width="4" height="14" rx="1" /></svg>
                ) : (
                  <svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13l10-6.5z" /></svg>
                )}
              </button>
              <img className="jacos-song-art" src={artwork(song.artwork_url, 't120x120') ?? ''} alt="" loading="lazy" />
              <span className="jacos-song-text">
                <a className="jacos-song-title" href={`/${encodeURIComponent(song.username)}/${encodeURIComponent(song.slug)}`}>
                  {song.title}
                </a>
                <span className="jacos-song-sub">
                  {fmtDuration(song.duration_ms)}
                  {song.is_unblock && <span className="jacos-song-badge">unblock</span>}
                </span>
              </span>
              <button
                type="button"
                className={`badge-btn jacos-song-like${liked.has(song.slug) ? ' is-liked' : ''}`}
                onClick={() => void likeSong(song)}
                disabled={busyLike.has(song.slug)}
                aria-pressed={liked.has(song.slug)}
                title={me ? (liked.has(song.slug) ? 'Unlike this song' : 'Like this song') : 'Sign in to like it'}
                aria-label={`${liked.has(song.slug) ? 'Unlike' : 'Like'} ${song.title} — ${likes[song.slug] ?? 0} likes`}
              >
                <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
                  <path
                    d="M8 13.6S2.7 10.2 1.2 6.6C.2 4 2.2 1.9 4.2 1.9c1.4 0 2.7.8 3.8 2.2 1.1-1.4 2.4-2.2 3.8-2.2 2 0 4 2.1 3 4.7-1.5 3.6-6.8 7-6.8 7Z"
                    fill={liked.has(song.slug) ? 'currentColor' : 'none'}
                    stroke="currentColor"
                    strokeWidth="1.3"
                    strokeLinejoin="round"
                  />
                </svg>
                {likes[song.slug] ?? 0}
              </button>
              <a className="jacos-song-url" href={`/${encodeURIComponent(song.username)}/${encodeURIComponent(song.slug)}`} title="Open this song's page">
                /{song.username}/{song.slug}
              </a>
              {isMe && (
                <button
                  type="button"
                  className="jacos-song-del"
                  aria-label={`Delete ${song.title}`}
                  title="Delete this song"
                  onClick={() => {
                    if (!window.confirm(`Delete “${song.title}” from JACo’s? This cannot be undone.`)) return;
                    void deleteMySong(song.id).then((ok) => {
                      if (!ok) {
                        toast('Could not delete that song.');
                        return;
                      }
                      onDeleted?.(song.id);
                      toast(`Deleted “${song.title}”.`);
                    });
                  }}
                >
                  <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
                    <path d="M3 4.5h10M6.4 4.5V3.2h3.2v1.3M4.6 4.5l.6 8.1h5.6l.6-8.1" />
                  </svg>
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}


/** The "unblocks" chip on a most-played card — only when copies exist. */
function CardUnblocks({ track }: { track: { id: number | string; title: string; artwork_url: string | null; username?: string } }) {
  const asTrack = {
    id: Number(track.id),
    title: track.title,
    duration: 0,
    artwork_url: track.artwork_url,
    user: { id: 0, username: track.username ?? '', permalink: track.username ?? '', permalink_url: '', avatar_url: null },
  } as Parameters<typeof useUnblockCount>[0];
  const rawCount = useUnblockCount(asTrack);
  const count = Number.isFinite(rawCount) ? rawCount : 0;
  const [open, setOpen] = useState(false);
  if (count === 0) return null;
  return (
    <>
      <button
        type="button"
        className="card-unblocks"
        onClick={() => setOpen(true)}
      >
        unblocks{count > 1 ? ` ${count}` : ''}
      </button>
      {open && asTrack && (
        <UnblockedSheet track={asTrack} count={count} onClose={() => setOpen(false)} />
      )}
    </>
  );
}

/** How a fame award reads to a person, not a database. */
function fameReasonText(reason: string): string {
  switch (reason) {
    case 'unblock':
      return 'Unblocked a blocked song';
    case 'song':
      return 'Uploaded a song';
    default:
      return reason.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
  }
}

/**
 * The stored detail is `"<title> — /<user>/<slug>"`, which ran together with the
 * reason above it. Split it so the title reads as a title and the path as a
 * link, instead of one wrapped blob of text.
 */
function fameDetail(detail: string): { title: string; href: string | null; path: string | null } {
  const at = detail.lastIndexOf(' — /');
  if (at === -1) return { title: detail.trim(), href: null, path: null };
  const title = detail.slice(0, at).trim();
  const path = detail.slice(at + 3).trim();
  const href = /^\/[^\s]+\/[^\s]+$/.test(path) ? path.replace(/\s*\(.*\)$/, '') : null;
  return { title, href, path };
}

function relativeDay(iso: string): string {
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return '';
  const days = Math.floor((Date.now() - then) / 86_400_000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 30) return `${days} days ago`;
  return new Date(iso).toLocaleDateString();
}
