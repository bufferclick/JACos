import { useEffect, useMemo, useState } from 'react';
import { parseQuery, looksLikeSoundCloudInput } from '../lib/query';
import { resolveUrl, getUserTracks, getUser, artwork, ClientIdUnavailableError, ApiError, type SCTrack } from '../lib/soundcloud';
import { getFollowedArtists, getLikedTracks, getRecentlyPlayed,
  getMostPlayed, getUpNext, onLocalLibraryChange } from '../lib/localLibrary';
import { usePlayer } from '../state/PlayerContext';
import { fmtDuration } from '../lib/format';
import { navigate, openSettings } from '../lib/router';
import { toast } from '../lib/toast';
import { readJSON } from '../lib/storage';
import Logo from '../components/Logo';
import GitHubMark from '../components/GitHubMark';
import { GITHUB_URL } from '../components/TopNav';

interface RecentUser {
  permalink: string;
  username: string;
  avatar: string | null;
}

const EXAMPLES = ['soundcloud.com/bfrend'];

export default function Home() {
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [recents, setRecents] = useState<RecentUser[]>([]);
  const [feed, setFeed] = useState<{ artist: string; permalink: string; tracks: SCTrack[] } | null>(null);
  const [feedState, setFeedState] = useState<'idle' | 'loading' | 'error'>('idle');
  const [tick, setTick] = useState(0);
  const { playQueue, current, status } = usePlayer();

  useEffect(() => {
    setRecents(readJSON<RecentUser[]>('recent', []));
    return onLocalLibraryChange(() => setTick((t) => t + 1));
  }, []);

  const followList = useMemo(() => getFollowedArtists(), [tick]);
  const liked = useMemo(() => getLikedTracks(), [tick]);
  const recentTracks = useMemo(() => getRecentlyPlayed(), [tick]);
  const mostPlayed = useMemo(() => getMostPlayed().slice(0, 3), [tick]);
  const queued = useMemo(() => getUpNext(), [tick]);

  // "New from people you follow": newest uploads, merged across artists.
  useEffect(() => {
    if (followList.length === 0) {
      setFeed(null);
      return;
    }
    let cancelled = false;
    setFeedState('loading');
    (async () => {
      try {
        const perArtist = await Promise.all(
          followList.slice(0, 5).map(async (artist) => {
            try {
              const [tracks] = await Promise.all([getUserTracks(artist.id).catch(() => [] as SCTrack[])]);
              return { artist: artist.username, permalink: artist.permalink, tracks: tracks.slice(0, 4) };
            } catch {
              return { artist: artist.username, permalink: artist.permalink, tracks: [] as SCTrack[] };
            }
          }),
        );
        if (cancelled) return;
        const merged = perArtist
          .flatMap((a) => a.tracks)
          .sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''))
          .slice(0, 12);
        setFeed({ artist: perArtist[0]?.artist ?? '', permalink: perArtist[0]?.permalink ?? '', tracks: merged });
        setFeedState('idle');
      } catch {
        if (!cancelled) setFeedState('error');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [followList]);

  const go = async (raw: string) => {
    const trimmed = raw.trim();
    if (!looksLikeSoundCloudInput(trimmed)) {
      const q = trimmed;
      if (q) navigate(`/search/${encodeURIComponent(q)}`);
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
        navigate(uploader ? `/soundcloud/${encodeURIComponent(uploader)}` : '/');
      } else toast('Could not resolve that URL.');
    } catch (err) {
      if (err instanceof ClientIdUnavailableError || (err instanceof ApiError && [0, 401, 403].includes(err.status))) {
        toast('Couldn’t load this from SoundCloud. Open Settings to fix the connection.', {
          actionLabel: 'Settings',
          onAction: openSettings,
        });
      } else {
        toast(err instanceof Error ? err.message : 'Could not resolve that URL.');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="home">
      {/* -------------------------------------------------- hero */}
      <section className="hero">
        <div className="hero-copy-col">
          <div className="hero-eyebrow">
            <Logo size={54} variant="mark" />
            <div className="hero-wordmark">
              <span className="hero-jacos">JACo&rsquo;s</span>
              <span className="hero-soundcloud">Soundcloud</span>
            </div>
          </div>
          <p className="hero-tagline">Just Another Copy of Sweden&rsquo;s Soundcloud</p>
          <p className="hero-copy">
            Search the whole SoundCloud catalog — tracks, playlists, people — or paste a URL.
            All of it streams from SoundCloud&rsquo;s own CDN.
          </p>

          <form
            className="hero-form"
            onSubmit={(e) => {
              e.preventDefault();
              void go(query);
            }}
          >
            <input
              className="hero-input"
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search tracks, playlists, people — or paste a URL"
              aria-label="Search SoundCloud or paste a URL"
              spellCheck={false}
              autoComplete="off"
              autoFocus
              enterKeyHint="go"
            />
            <button type="submit" className="btn btn-orange-solid hero-cta" disabled={busy}>
              {busy ? <span className="btn-spinner" aria-hidden="true" /> : null}
              {busy ? 'Resolving…' : 'Search'}
            </button>
          </form>

          <div className="hero-examples">
            <span>Try:</span>
            {EXAMPLES.map((ex) => (
              <button key={ex} className="chip" onClick={() => { setQuery(ex); void go(ex); }}>
                {ex}
              </button>
            ))}
          </div>

          {recents.length > 0 && (
            <div className="hero-recents">
              <span>Recently viewed:</span>
              {recents.map((r) => (
                <a key={r.permalink} className="chip chip-recent" href={`/soundcloud/${encodeURIComponent(r.permalink)}`}>
                  {r.avatar && <img src={r.avatar} alt="" width={16} height={16} />}
                  {r.username}
                </a>
              ))}
            </div>
          )}
        </div>

      </section>

      {/* -------------------------------------------------- new from follows */}
      {followList.length > 0 && (
        <section className="feed-section" aria-label="New from people you follow">
          <div className="section-head">
            <h2>New from people you follow</h2>
            <span className="section-note">{followList.length} artist{followList.length === 1 ? '' : 's'}</span>
          </div>
          {feedState === 'loading' && !feed && (
            <div className="feed-grid">
              {Array.from({ length: 4 }).map((_, i) => <div key={i} className="skel" style={{ height: 168, borderRadius: 8 }} />)}
            </div>
          )}
          {feedState === 'error' && <p className="list-note">Couldn’t load the feed right now — it will try again on the next visit.</p>}
          {feed && feed.tracks.length > 0 && (
            <div className="feed-grid">
              {feed.tracks.map((track, i) => {
                const art = artwork(track.artwork_url, 't300x300');
                const isCurrent = current?.id === track.id;
                return (
                  <button
                    key={track.id}
                    className={`feed-card${isCurrent ? ' is-active' : ''}`}
                    onClick={() => playQueue(feed.tracks, i, { type: 'tracks', title: 'New from follows' })}
                    title={`Play ${track.title}`}
                  >
                    <span className="feed-art">
                      {art ? <img src={art} alt="" loading="lazy" /> : <span className="feed-art-fallback" aria-hidden="true">{track.title.slice(0, 1).toUpperCase()}</span>}
                      <span className="feed-play" aria-hidden="true">
                        {isCurrent && status === 'playing' ? (
                          <svg viewBox="0 0 24 24" width="16" height="16" fill="#fff"><rect x="7" y="5.5" width="3.6" height="13" rx="0.9" /><rect x="13.4" y="5.5" width="3.6" height="13" rx="0.9" /></svg>
                        ) : (
                          <svg viewBox="0 0 24 24" width="16" height="16" fill="#fff"><path d="M9 6.4v11.2a.85.85 0 0 0 1.3.72l8.9-5.6a.85.85 0 0 0 0-1.44l-8.9-5.6A.85.85 0 0 0 9 6.4Z" /></svg>
                        )}
                      </span>
                    </span>
                    <span className="feed-title">{track.title}</span>
                    <span className="feed-sub">{track.user?.username ?? 'Unknown artist'} · {fmtDuration(track.duration)}</span>
                  </button>
                );
              })}
            </div>
          )}
          {feed && feed.tracks.length === 0 && feedState === 'idle' && (
            <p className="list-note">No new uploads from the artists you follow yet.</p>
          )}
        </section>
      )}

      {/* -------------------------------------------------- pick up where you left off */}
      {(queued.length > 0 || recentTracks.length > 0 || liked.length > 0) && (
        <section className="shelf-section" aria-label="Jump back in">
          <div className="section-head"><h2>Jump back in</h2></div>
          <div className="shelf-row">
            {recentTracks.length > 0 && (
              <a className="shelf-card" href="/recent">
                <span className="shelf-art">
                  {artwork(recentTracks[0].artwork_url, 't200x200') ? (
                    <img src={artwork(recentTracks[0].artwork_url, 't200x200') ?? ''} alt="" loading="lazy" />
                  ) : (
                    <span className="shelf-art-fallback" aria-hidden="true">♪</span>
                  )}
                </span>
                <span className="shelf-meta">
                  <span className="shelf-title">Recently played</span>
                  <span className="shelf-sub">{recentTracks.length} track{recentTracks.length === 1 ? '' : 's'}</span>
                </span>
              </a>
            )}
            {mostPlayed.length > 0 && (
              <a className="shelf-card" href="/most-played">
                <span className="shelf-art">
                  {artwork(mostPlayed[0].track.artwork_url, 't200x200') ? (
                    <img src={artwork(mostPlayed[0].track.artwork_url, 't200x200') ?? ''} alt="" loading="lazy" />
                  ) : (
                    <span className="shelf-art-fallback" aria-hidden="true">★</span>
                  )}
                </span>
                <span className="shelf-meta">
                  <span className="shelf-title">Most played</span>
                  <span className="shelf-sub">{mostPlayed[0].count}× {mostPlayed[0].track.title.slice(0, 22)}</span>
                </span>
              </a>
            )}
            {queued.length > 0 && (
              <button className="shelf-card" onClick={() => playQueue(queued, 0, { type: 'tracks', title: 'Up next' })}>
                <span className="shelf-art is-queue" aria-hidden="true">
                  <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"><path d="M4 7h11M4 12h11M4 17h6" /><path d="M18 11v6a2 2 0 1 1-1.4-1.9" /></svg>
                </span>
                <span className="shelf-meta">
                  <span className="shelf-title">Your queue</span>
                  <span className="shelf-sub">{queued.length} queued track{queued.length === 1 ? '' : 's'}</span>
                </span>
              </button>
            )}
            {recentTracks.length > 0 && (
              /* the card opens the full Recently played page, where a play button
                 starts the whole list — pressing the shelf used to jump straight
                 into playback and felt like it ignored the click */
              <a className="shelf-card" href="/recent">
                <span className="shelf-art">
                  {artwork(recentTracks[0].artwork_url, 't200x200') ? (
                    <img src={artwork(recentTracks[0].artwork_url, 't200x200') ?? ''} alt="" loading="lazy" />
                  ) : (
                    <span className="shelf-art-fallback" aria-hidden="true">♪</span>
                  )}
                </span>
                <span className="shelf-meta">
                  <span className="shelf-title">Recently played</span>
                  <span className="shelf-sub">{recentTracks.length} track{recentTracks.length === 1 ? '' : 's'}</span>
                </span>
              </a>
            )}
            {liked.length > 0 && (
              <a className="shelf-card" href="/likes">
                <span className="shelf-art is-likes" aria-hidden="true">
                  <svg viewBox="0 0 16 16" width="24" height="24" fill="#ff5500"><path d="M8 14.2s-5.9-3.8-7.6-8.9C-.5 2.3 1.8.7 3.9.7c1.5 0 3 .9 4.1 2.4C9.1 1.6 10.6.7 12.1.7c2.1 0 4.4 1.6 3.5 4.6-1.7 5.1-7.6 8.9-7.6 8.9Z" /></svg>
                </span>
                <span className="shelf-meta">
                  <span className="shelf-title">Your likes</span>
                  <span className="shelf-sub">{liked.length} track{liked.length === 1 ? '' : 's'}</span>
                </span>
              </a>
            )}
          </div>
        </section>
      )}

      {/* -------------------------------------------------- open source banner */}
      <section className="oss-banner" aria-label="Open source">
        <div className="oss-text">
          <GitHubMark size={26} className="oss-mark" />
          <div>
            <h2>Open source, made by Buffer</h2>
            <p>JACo&rsquo;s Soundcloud is free software under the MIT license. Read the code, file an issue, or send a pull request.</p>
          </div>
        </div>
        <a className="btn btn-orange-solid" href={GITHUB_URL} target="_blank" rel="noreferrer">
          <GitHubMark size={16} /> View on GitHub
        </a>
      </section>
    </div>
  );
}
