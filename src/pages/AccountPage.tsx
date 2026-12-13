import { useEffect, useMemo, useState } from 'react';
import { getPublicProfile, type RemoteProfile, pullLibrary, updateProfile } from '../lib/supabase';
import { currentUsername, isSignedIn } from '../lib/account';
import { getPublicPlaylist } from '../lib/publicPlaylists';
import { getLocalPlaylist } from '../lib/localLibrary';
import { useDocumentTitle, navigate, openProfileSettings, soundcloudArtistPath, soundcloudTrackPath } from '../lib/router';
import { toast } from '../lib/toast';
import { fmtFullCount } from '../lib/format';
import { artwork, type SCTrack } from '../lib/soundcloud';
import TrackRow from '../components/TrackRow';
import { usePlayer } from '../state/PlayerContext';
import { playlistSlug, type LocalPlaylist } from '../lib/localLibrary';
import { useUnblockCount } from '../hooks/useUnblockCount';
import UnblockedSheet from '../components/UnblockedSheet';
import {
  deleteMySong,
  getHypes,
  getFame,
  getMyHypes,
  getSongsBy,
  hypeProfile,
  onSocialChange,
  songToTrack,
  toggleSongLike,
  unhypeProfile,
  type FameEntry,
  type HypeRow,
  type JacosSong,
} from '../lib/jacosSongs';
import { onLiveChange } from '../lib/live';
import { applyProfileTheme, isProfileTheme, setThemeOwner } from '../lib/theme';
import { fmtDuration } from '../lib/format';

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
export default function AccountPage({ username }: { username: string }) {
  const [state, setState] = useState<'loading' | 'ready' | 'missing'>('loading');
  const [profile, setProfile] = useState<RemoteProfile | null>(null);
  const [library, setLibrary] = useState<{ likes?: SCTrack[]; playlists?: LocalPlaylist[] } | null>(null);
  const [tab, setTab] = useState<'likes' | 'playlists' | 'songs'>('songs');
  const [songs, setSongs] = useState<JacosSong[]>([]);
  const [hyped, setHyped] = useState(false);
  const [fameOpen, setFameOpen] = useState(false);
  const [fameRows, setFameRows] = useState<FameEntry[] | null>(null);
  const [hypesOpen, setHypesOpen] = useState(false);
  const [hypePeople, setHypePeople] = useState<HypeRow[] | null>(null);
  const [hypeBusy, setHypeBusy] = useState(false);
  const { playQueue } = usePlayer();
  const [editing, setEditing] = useState(false);
  const [displayName, setDisplayName] = useState('');
  const [bio, setBio] = useState('');
  const [isPublic, setIsPublic] = useState(true);
  /** a playlist with the same name, offered as a link — never auto-redirected to */
  const [sameName, setSameName] = useState<{ kind: 'local' | 'public'; slug: string } | null>(null);
  useDocumentTitle(username);

  /** bumped by a live ping, so one effect owns every refetch */
  const [liveTick, setLiveTick] = useState(0);
  const me = currentUsername();
  const isMe = !!me && me === username.toLowerCase();
  const { current, status } = usePlayer();

  useEffect(() => {
    let cancelled = false;
    setState('loading');
    (async () => {
      const p = await getPublicProfile(username);
      if (cancelled) return;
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
      setState('ready');
      // the library is only readable for your own account (RLS)
      if (isMe) {
        const lib = (await pullLibrary()) as { likes?: SCTrack[]; playlists?: LocalPlaylist[] } | null;
        if (!cancelled) setLibrary(lib);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [username, isMe, liveTick]);

  // Someone hyped, uploaded, was reviewed — the numbers on this page changed.
  // Without this the hype you just gave only appeared after a reload.
  useEffect(() => {
    const bump = () => setLiveTick((t) => t + 1);
    const offLive = onLiveChange(bump);
    const offLocal = onSocialChange(bump);
    return () => {
      offLive();
      offLocal();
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
  const plays = profile?.plays ?? 0;
  const title = profile?.display_name?.trim() || profile?.username || username;

  const save = async () => {
    try {
      await updateProfile({ display_name: displayName.trim(), bio: bio.trim(), is_public: isPublic });
      setProfile((p) => (p ? { ...p, display_name: displayName.trim(), bio: bio.trim(), is_public: isPublic } : p));
      setEditing(false);
      toast('Profile saved.');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not save the profile.');
    }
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
      {/* ---------------- hero ---------------- */}
      <header className="account-hero">
        {/* A chosen song is the picture; otherwise 1 fully-listened track fills
            the circle, 2 halves it, 3 thirds it, 4 quarters it. */}
        {profile.pfp_track?.artwork_url ? (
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
          <h1 className="account-name">{title}</h1>
          <p className="account-handle">
            /{profile.username}
            {!profile.is_public && <span className="account-private"> · private</span>}
          </p>
          {profile.bio && <p className="account-bio">{profile.bio}</p>}
          {/* each stat is a link to the page that shows that thing — Plays →
              most played, Likes → likes, Playlists → playlists */}
          <dl className="account-stats">
            <div>
              <dt>Plays</dt>
              <dd>
                <a className="stat-link" href={`/${encodeURIComponent(profile.username)}/most-played`} title="See every track and its play count">
                  {fmtFullCount(plays)}
                </a>
              </dd>
            </div>
            <div>
              <dt>Likes</dt>
              <dd>
                <a className="stat-link" href="#likes" onClick={(e) => { e.preventDefault(); setTab('likes'); scrollToSection('account-library'); }} title="See the liked tracks">
                  {fmtFullCount(profile.track_count)}
                </a>
              </dd>
            </div>
            <div>
              <dt>Playlists</dt>
              <dd>
                <a className="stat-link" href="#playlists" onClick={(e) => { e.preventDefault(); setTab('playlists'); scrollToSection('account-library'); }} title="See the playlists">
                  {fmtFullCount(profile.playlist_count)}
                </a>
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
                <button
                  type="button"
                  className="stat-link"
                  onClick={() => setFameOpen(true)}
                  title="See every fame award — +1 per accepted song, +10 for an accepted unblock"
                >
                  {fmtFullCount(profile.fame ?? 0)}
                </button>
              </dd>
            </div>
            <div>
              <dt>Hypes</dt>
              <dd>
                <button
                  type="button"
                  className="stat-link"
                  onClick={() => setHypesOpen(true)}
                  title="Everyone who hyped this profile"
                >
                  {fmtFullCount(profile.hypes ?? 0)}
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
                      setHyped(!hyped);
                      // the server just told us the new total — show it now, not
                      // after a reload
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
        <section className="account-edit">
          <label className="field-label" htmlFor="display-name">Display name</label>
          <input id="display-name" className="text-input" value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder={profile.username} maxLength={40} />
          <label className="field-label" htmlFor="bio">Bio</label>
          <textarea id="bio" className="text-input" value={bio} onChange={(e) => setBio(e.target.value)} rows={3} maxLength={280} placeholder="A line about your taste." />
          <label className="account-visibility">
            <input type="checkbox" checked={isPublic} onChange={(e) => setIsPublic(e.target.checked)} />
            <span>Public profile — anyone with the link can see your top tracks, likes and playlists.</span>
          </label>
          <button className="btn btn-orange-solid btn-sm" onClick={() => void save()}>Save profile</button>
        </section>
      )}

      {/* ---------------- top 4 grid ---------------- */}
      <section className="account-section" aria-label="Most played">
        <div className="section-head">
          <h2>Most played</h2>
          <a className="section-link" href={`/${encodeURIComponent(profile.username)}/most-played`}>
            See every song and its play count
          </a>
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
              const jacosSlug = (t as unknown as { jacos_slug?: string }).jacos_slug
                ?? (t.username ? String(t.id) : undefined);
              const isJacosCard = typeof t.id === 'number' && t.id < 0;
              const href = isJacosCard && t.username
                ? `/${encodeURIComponent(t.username)}/${encodeURIComponent(jacosSlug ?? '')}`
                : t.permalink_url
                  ? `/soundcloud/${encodeURIComponent(t.permalink_url.split('/')[3] ?? String(t.id))}/${encodeURIComponent(t.permalink_url.split('/')[4] ?? String(t.id))}`
                  : undefined;
              return (
                <a
                  key={`${t.id}-${i}`}
                  className="top-card"
                  href={href ?? '#'}
                  onClick={(e) => {
                    if (e.target instanceof HTMLElement && e.target.closest('[data-card-play]')) e.preventDefault();
                  }}
                  title={`${t.title}${rank ? ` — ${rank} play${rank === 1 ? '' : 's'}` : ''}`}
                >
                  <span className="top-art">
                    {art ? <img src={art} alt="" loading="lazy" /> : <span className="top-art-fallback" aria-hidden="true">{t.title.slice(0, 1)}</span>}
                    <span className="top-rank" aria-hidden="true">#{i + 1}</span>
                    <button
                      type="button"
                      className="top-play"
                      data-card-play
                      aria-label={`Play ${t.title}`}
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        playQueue(
                          [{ id: Number(t.id), title: t.title, duration: 0, artwork_url: t.artwork_url }],
                          0,
                          { type: 'single', id: Number(t.id), title: t.title },
                        );
                      }}
                    >
                      <svg viewBox="0 0 24 24" width="18" height="18" fill="#fff" aria-hidden="true"><path d="M9 6.4v11.2a.85.85 0 0 0 1.3.72l8.9-5.6a.85.85 0 0 0 0-1.44l-8.9-5.6A.85.85 0 0 0 9 6.4Z" /></svg>
                    </button>
                    {rank > 0 && <span className="top-plays">{fmtFullCount(rank)} play{rank === 1 ? '' : 's'}</span>}
                    <CardUnblocks track={t} />
                  </span>
                  <span className="top-title">{t.title}</span>
                  <span className="top-sub">{t.username ?? 'SoundCloud'}</span>
                </a>
              );
            })}
          </div>
        )}
      </section>

      {/* ---------------- library ---------------- */}
      {isMe ? (
        <section className="account-section" id="account-library" aria-label="Your library">
          <div className="tabs" role="tablist">
            <button role="tab" aria-selected={tab === 'songs'} className={`tab${tab === 'songs' ? ' is-active' : ''}`} onClick={() => setTab('songs')}>
              Songs <span className="tab-count">{songs.length}</span>
            </button>
            <button role="tab" aria-selected={tab === 'likes'} className={`tab${tab === 'likes' ? ' is-active' : ''}`} onClick={() => setTab('likes')}>
              Likes <span className="tab-count">{library?.likes?.length ?? profile.track_count}</span>
            </button>
            <button role="tab" aria-selected={tab === 'playlists'} className={`tab${tab === 'playlists' ? ' is-active' : ''}`} onClick={() => setTab('playlists')}>
              Playlists <span className="tab-count">{library?.playlists?.length ?? profile.playlist_count}</span>
            </button>
          </div>
          {tab === 'songs' && (
            <div id="account-songs">
              <SongsSection
                songs={songs}
                username={profile.username}
                isMe
                onDeleted={(id) => setSongs((prev) => prev.filter((x) => x.id !== id))}
              />
            </div>
          )}

          {tab === 'likes' && ((library?.likes?.length ?? 0) > 0 ? (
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
          )}
          {tab === 'playlists' && ((library?.playlists?.length ?? 0) > 0 ? (
            <ul className="lib-list">
              {library!.playlists!.map((p) => (
                <li key={p.id}>
                  <a className="lib-item" href={`/playlist/${encodeURIComponent(playlistSlug(p))}`}>
                    <span className="lib-item-art">
                      {artwork(p.tracks[0]?.artwork_url, 't200x200') ? (
                        <img src={artwork(p.tracks[0]?.artwork_url, 't200x200') ?? ''} alt="" loading="lazy" />
                      ) : (
                        <span className="lib-item-fallback" aria-hidden="true">{p.name.slice(0, 1).toUpperCase()}</span>
                      )}
                    </span>
                    <span className="lib-item-meta">
                      <span className="lib-item-title">{p.name}</span>
                      <span className="lib-item-sub">Playlist · {p.tracks.length} track{p.tracks.length === 1 ? '' : 's'}</span>
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          ) : (
            <div className="empty-panel">
              <h2>No playlists yet</h2>
              <p>Make one from any track with the ＋ button — it follows you to other devices.</p>
            </div>
          ))}
        </section>
      ) : (
        <section className="account-section" id="account-songs">
          <SongsSection songs={songs} username={profile.username} isMe={false} />
          <div className="empty-panel">
            <h2>{profile.track_count} like{profile.track_count === 1 ? '' : 's'} · {profile.playlist_count} playlist{profile.playlist_count === 1 ? '' : 's'}</h2>
            <p>{title} keeps their library private — the songs above are what they share.</p>
          </div>
        </section>
      )}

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

  function scrollToSection(id: string): void {
    window.setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 30);
  }

  async function copyLink(): Promise<void> {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/${profile?.username}`);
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
  /** the public like tally per song, kept in step with every press */
  const [likes, setLikes] = useState<Record<string, number>>(() =>
    Object.fromEntries(songs.map((s) => [s.id, typeof s.likes === 'number' ? s.likes : 0])),
  );

  const likeSong = async (song: JacosSong) => {
    if (!me) {
      toast('Sign in to like a song.');
      return;
    }
    const res = await toggleSongLike(song.username, song.slug);
    if (!res) {
      toast('Could not save that like.');
      return;
    }
    setLikes((prev) => ({ ...prev, [song.id]: res.likes }));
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
                className="jacos-song-like"
                onClick={() => void likeSong(song)}
                title={me ? 'Like this song' : 'Sign in to like it'}
                aria-label={`Like ${song.title} — ${likes[song.id] ?? 0} likes`}
              >
                ♥ {likes[song.id] ?? 0}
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
        data-card-play
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpen(true);
        }}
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
