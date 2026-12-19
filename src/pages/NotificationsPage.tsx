import { useCallback, useEffect, useMemo, useState } from 'react';
import { useDocumentTitle, navigate } from '../lib/router';
import { getSession } from '../lib/supabase';
import { fmtDuration } from '../lib/format';
import { artwork } from '../lib/soundcloud';
import { toast } from '../lib/toast';
import {
  getSong,
  getUnblockRequests,
  getNotifications,
  getPendingUploads,
  removeUnblockRequest,
  markNotificationsRead,
  reviewUpload,
  songToTrack,
  type JacosNotification,
  type JacosSong,
  type UnblockRequest,
} from '../lib/jacosSongs';
import { soundOf } from '../lib/jacosAudio';
import { onLiveChange } from '../lib/live';
import { isSiteOwner } from '../lib/owner';
import { usePlayer } from '../state/PlayerContext';

/**
 * Notifications — everyone's inbox, plus the owner's review queue.
 *
 * Two lists, at two addresses:
 *
 *   /notifications/inbox    everything that happened to you: an upload was
 *                           accepted or denied, someone hyped you, a song
 *                           landed from somebody you hype;
 *   /notifications/unblock  the hunt: somebody asked for a blocked song, and
 *                           whether anyone answered it.
 *
 * They used to be tabs in component state under one URL, so neither could be
 * linked to and "open the unblock hunt" always opened the inbox. A notification
 * about a request now carries the request's id
 * (`/notifications/unblock?id=…`) and the hunt scrolls to and highlights it.
 *
 * Pressing a notification reads it. The page used to read everything on the
 * way out, which meant a dot vanished because you had opened the page, not
 * because you had read anything.
 */
export default function NotificationsPage({
  tab,
  requestId,
}: {
  tab?: 'inbox' | 'unblock';
  requestId?: string;
}) {
  const session = getSession();
  const list: 'inbox' | 'unblock' = tab === 'unblock' ? 'unblock' : 'inbox';
  useDocumentTitle(list === 'unblock' ? 'Unblock hunt' : 'Notifications');

  const [items, setItems] = useState<JacosNotification[]>([]);
  const [pending, setPending] = useState<JacosSong[]>([]);
  const [requests, setRequests] = useState<UnblockRequest[]>([]);
  const [removingRequest, setRemovingRequest] = useState<string | null>(null);
  const [songCache, setSongCache] = useState<Record<string, JacosSong | null>>({});
  const [markingRead, setMarkingRead] = useState(false);
  const [isOwner, setIsOwner] = useState(false);
  const [loading, setLoading] = useState(true);
  const [note, setNote] = useState<Record<string, string>>({});
  const { playQueue } = usePlayer();

  const load = useCallback(async () => {
    if (!session) return;
    const [notifs, asks] = await Promise.all([getNotifications(), getUnblockRequests()]);
    setItems(notifs);
    setRequests(asks);
    // ownership is a flag on the account, not a handle: it survives a rename
    const owner = await isSiteOwner();
    setIsOwner(owner);
    if (owner) setPending(await getPendingUploads());
    setLoading(false);
  }, [session]);

  /** Read one entry: optimistic here, then the server. */
  const readOne = useCallback((n: JacosNotification) => {
    if (n.read) return;
    setItems((prev) => prev.map((row) => (row.id === n.id ? { ...row, read: true } : row)));
    void markNotificationsRead(n.id);
  }, []);

  useEffect(() => {
    void load();
    // an upload lands, gets reviewed, or someone hypes you: refresh in place
    return onLiveChange(() => void load());
  }, [load]);

  /**
   * Leave the page having read what you looked at.
   *
   * This used to mark *everything* read on unmount, so the dots cleared whether
   * or not you had touched them. Now the inbox is read as you press entries, and
   * leaving only settles the list you were actually on.
   */
  useEffect(
    () => () => {
      void markNotificationsRead(list);
    },
    [list],
  );

  // the requested song's own row is on this page: fetch it so it can be played
  const requestSongIds = useMemo(
    () =>
      items
        .filter((n) => n.kind === 'unblock_fulfilled' && n.icon_url)
        .map((n) => n.icon_url as string)
        .filter((url, i, all) => all.indexOf(url) === i),
    [items],
  );
  useEffect(() => {
    let alive = true;
    const missing = requestSongIds.filter((url) => !(url in songCache));
    if (missing.length === 0) return;
    void Promise.all(
      missing.map(async (url) => {
        // a fulfilled unblock points at /<user>/<slug> — that is the song
        const m = /^\/([^/]+)\/([^/?#]+)$/.exec(url);
        if (!m) return [url, null] as const;
        const song = await getSong(decodeURIComponent(m[1]), decodeURIComponent(m[2])).catch(() => null);
        return [url, song] as const;
      }),
    ).then((pairs) => {
      if (!alive) return;
      setSongCache((prev) => {
        const next = { ...prev };
        pairs.forEach(([url, song]) => {
          next[url] = song;
        });
        return next;
      });
    });
    return () => {
      alive = false;
    };
  }, [requestSongIds, songCache]);

  /**
   * The hunt highlights the request a notification pointed at.
   *
   * Arriving from "someone asked to unblock X" used to land you on the inbox,
   * with no sign of which of a dozen asks it was.
   */
  useEffect(() => {
    if (!requestId || list !== 'unblock' || loading) return;
    const el = document.getElementById(`request-${requestId}`);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.add('is-flash');
    const t = window.setTimeout(() => el.classList.remove('is-flash'), 2400);
    return () => window.clearTimeout(t);
  }, [requestId, list, loading]);

  if (!session) {
    return (
      <div className="page container">
        <div className="empty-state">
          <h2>Sign in to see notifications</h2>
          <button className="btn btn-orange-solid" onClick={() => navigate('/signin')}>Sign in</button>
        </div>
      </div>
    );
  }

  const decide = async (upload: JacosSong, accept: boolean) => {
    setPending((prev) => prev.filter((u) => u.id !== upload.id));
    const ok = await reviewUpload(upload.id, accept, note[upload.id]);
    if (!ok) {
      toast('Could not record that — try again.');
      void load();
      return;
    }
    toast(accept ? `Accepted “${upload.title}” — fame paid.` : `Denied “${upload.title}”.`);
    void load();
  };

  const removeRequest = async (request: UnblockRequest) => {
    if (!isOwner || removingRequest) return;
    if (!window.confirm(`Remove “${request.title}” from the unblock hunt? This cannot be undone.`)) return;
    setRemovingRequest(request.id);
    const result = await removeUnblockRequest(request.id);
    setRemovingRequest(null);
    if (!result.ok) {
      toast(result.error ?? 'Could not remove that request.', { ttl: 7000 });
      void load();
      return;
    }
    setRequests((prev) => prev.filter((item) => item.id !== request.id));
    toast(`Removed “${request.title}” from the unblock hunt.`);
  };

  const inboxItems = items.filter((n) => !HUNT_KINDS.has(n.kind));
  const huntItems = items.filter((n) => HUNT_KINDS.has(n.kind));
  const unreadHere = (list === 'inbox' ? inboxItems : huntItems).some((n) => !n.read);

  /** Play a song in the bar at the bottom, from a notification. */
  const playSong = async (song: JacosSong) => {
    playQueue([songToTrack(song)], 0, { type: 'tracks', id: 2_000_000_042, title: 'Notifications' });
  };

  return (
    <div className="page container narrow notif-page">
      <h1 className="notif-h1">Notifications</h1>

      <div className="notif-h2-row">
        <div className="notif-tabs" role="tablist" aria-label="Notification lists">
          <a
            role="tab"
            aria-selected={list === 'inbox'}
            className={`notif-tab${list === 'inbox' ? ' is-active' : ''}`}
            href="/notifications/inbox"
            onClick={(e) => {
              e.preventDefault();
              navigate('/notifications/inbox');
            }}
          >
            Inbox <span className="tab-count">{inboxItems.length}</span>
          </a>
          <a
            role="tab"
            aria-selected={list === 'unblock'}
            className={`notif-tab${list === 'unblock' ? ' is-active' : ''}`}
            href="/notifications/unblock"
            onClick={(e) => {
              e.preventDefault();
              navigate('/notifications/unblock');
            }}
          >
            Unblock hunt <span className="tab-count">{requests.length}</span>
          </a>
        </div>
        {unreadHere && (
          <button
            className="btn btn-sm btn-outline"
            disabled={markingRead}
            onClick={() => {
              setMarkingRead(true);
              const ids = new Set((list === 'inbox' ? inboxItems : huntItems).map((n) => n.id));
              setItems((prev) => prev.map((n) => (ids.has(n.id) ? { ...n, read: true } : n)));
              void markNotificationsRead(list).finally(() => setMarkingRead(false));
            }}
          >
            {markingRead ? 'Marking…' : 'Mark all as read'}
          </button>
        )}
      </div>

      {list === 'inbox' ? (
        <>
          {/* ---------------- the review queue, owner only ---------------- */}
          {isOwner && (
            <section className="review-queue" id="review-queue" aria-label="Songs waiting for review">
              <h2>
                Waiting for review <span className="tab-count">{pending.length}</span>
              </h2>
              {pending.length === 0 ? (
                <p className="unblocked-note">Nothing waiting. Every upload has been decided.</p>
              ) : (
                pending.map((upload) => (
                  <article key={upload.id} className="review-card">
                    <div className="review-head">
                      <SongArt song={upload} className="review-art" />
                      <div className="review-text">
                        <strong>{upload.title}</strong>
                        <small>
                          by{' '}
                          <a className="review-author" href={`/${encodeURIComponent(upload.username)}`}>
                            {upload.username}
                          </a>{' '}
                          — <a href={`/${encodeURIComponent(upload.username)}`}>view profile</a>
                          {upload.duration_ms ? ` · ${fmtDuration(upload.duration_ms)}` : ''}
                        </small>
                        {upload.description && <p>{upload.description}</p>}
                        {(upload.unblocks?.length ?? 0) > 0 && (
                          <ul className="review-unblocks">
                            {upload.unblocks!.map((u, i) => (
                              <li key={`${u.sc_track_id ?? u.title}-${i}`}>
                                <span>Stands in for:</span>{' '}
                                <strong>{u.title}</strong>
                                {u.artist ? ` · ${u.artist}` : ''}{' '}
                                {u.link && (
                                  <a className="review-unblock-link" href={u.link} target="_blank" rel="noreferrer">
                                    {u.link}
                                  </a>
                                )}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </div>
                    <div className="review-actions">
                      <button className="btn btn-sm btn-ghost review-play" onClick={() => void playSong(upload)}>
                        Listen
                      </button>
                      <input
                        className="nlp-input review-note"
                        placeholder="Reason (shown to them if denied)"
                        value={note[upload.id] ?? ''}
                        onChange={(e) => setNote((prev) => ({ ...prev, [upload.id]: e.target.value }))}
                      />
                      <button className="btn btn-sm btn-orange-solid" onClick={() => void decide(upload, true)}>Accept</button>
                      <a className="btn btn-sm btn-outline" href={`/${encodeURIComponent(upload.username)}/${encodeURIComponent(upload.slug)}`} target="_blank" rel="noreferrer">Preview page</a>
                      <button className="btn btn-sm btn-outline" onClick={() => void decide(upload, false)}>Deny</button>
                      <a className="btn btn-sm btn-ghost" href={`/${encodeURIComponent(upload.username)}/mod`}>Mod panel</a>
                    </div>
                  </article>
                ))
              )}
            </section>
          )}

          <section aria-label="Inbox">
            {loading ? (
              <p className="unblocked-note">Loading…</p>
            ) : inboxItems.length === 0 ? (
              <p className="unblocked-note">
                Nothing yet. Accept a song, get hyped, or have an upload reviewed — it shows up here.
              </p>
            ) : (
              <ul className="notif-list">
                {inboxItems.map((n) => (
                  <NotificationRow
                    key={n.id}
                    n={n}
                    onRead={() => readOne(n)}
                    song={n.icon_url ? songCache[n.icon_url] ?? null : null}
                    onPlay={playSong}
                  />
                ))}
              </ul>
            )}
          </section>
        </>
      ) : (
        <>
          {/* ---------------- the hunt: requests first ---------------- */}
          <section aria-label="Unblock hunt">
            <p className="unblocked-note">
              Songs SoundCloud will not play, with nobody standing in for them yet. Send a file and the first
              accepted copy earns <strong>+10 fame</strong> and a hype from everyone waiting on it.
            </p>
            {requests.length === 0 ? (
              <p className="unblocked-note">Nothing is waiting. Every blocked song has a copy.</p>
            ) : (
              <ul className="unblock-request-list">
                {requests.map((r) => (
                  <li
                    key={r.id}
                    id={`request-${r.id}`}
                    className={`unblock-request is-${r.status}${requestId === r.id ? ' is-highlit' : ''}`}
                  >
                    <a className="unblock-request-main" href={`/request/${encodeURIComponent(r.id)}`}>
                      <span className="unblock-request-text">
                        <strong>{r.title}</strong>
                        {r.artist ? <span className="unblock-request-artist"> · {r.artist}</span> : null}
                        <small>
                          asked by @{r.requester}
                          {r.status === 'claimed' && r.fulfilled_by ? ` · claimed by @${r.fulfilled_by}` : ''}
                        </small>
                      </span>
                    </a>
                    <span className="unblock-request-side">
                      <a className="btn btn-sm btn-outline" href={`/request/${encodeURIComponent(r.id)}`}>
                        Open
                      </a>
                      <a className="btn btn-sm btn-orange-solid" href={`/request/${encodeURIComponent(r.id)}`}>
                        {r.status === 'claimed' ? 'See it' : 'Upload it'}
                      </a>
                      {isOwner && (
                        <button
                          className="btn btn-sm btn-danger"
                          onClick={() => void removeRequest(r)}
                          disabled={removingRequest !== null}
                          aria-label={`Remove ${r.title} from the unblock hunt`}
                          title="Remove this request from the hunt"
                        >
                          {removingRequest === r.id ? 'Removing…' : 'Remove'}
                        </button>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-label="Unblock news">
            <h2 className="notif-h2">Unblock news</h2>
            {loading ? (
              <p className="unblocked-note">Loading…</p>
            ) : huntItems.length === 0 ? (
              <p className="unblocked-note">
                No news. When a song you asked for is unblocked, it lands here — with a Listen button.
              </p>
            ) : (
              <ul className="notif-list">
                {huntItems.map((n) => (
                  <NotificationRow
                    key={n.id}
                    n={n}
                    onRead={() => readOne(n)}
                    song={n.icon_url ? songCache[n.icon_url] ?? null : null}
                    onPlay={playSong}
                  />
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}

/** Notifications that belong to the unblock hunt rather than the inbox. */
const HUNT_KINDS = new Set(['unblock_fulfilled', 'unblock_taken', 'unblock_request', 'unblock_cleared', 'unblock_claimed']);

/**
 * One notification.
 *
 * The whole row is the target: pressing it reads the entry *and* follows its
 * link. The link was a separate small button, so pressing the row (which looked
 * pressable) did nothing but clear the dot.
 */
function NotificationRow({
  n,
  onRead,
  song,
  onPlay,
}: {
  n: JacosNotification;
  onRead: () => void;
  song: JacosSong | null;
  onPlay: (song: JacosSong) => void;
}) {
  const href = hrefFor(n);
  const open = () => {
    onRead();
    if (href) navigate(href);
  };
  const actionable = !!href;

  return (
    <li
      className={`notif-row${n.read ? '' : ' is-unread'}${actionable ? ' is-actionable' : ''}`}
      onClick={open}
      onKeyDown={(e) => {
        if (!actionable) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          open();
        }
      }}
      role={actionable ? 'link' : undefined}
      tabIndex={actionable ? 0 : undefined}
    >
      {n.icon_url ? (
        <img src={artwork(n.icon_url, 't120x120') ?? ''} alt="" className="notif-icon" />
      ) : (
        <span className="notif-dot" aria-hidden="true" />
      )}
      <span className="notif-body">
        <strong>{n.title}</strong>
        {n.body && <small>{n.body}</small>}
        {n.actor && <small className="notif-actor">by {n.actor}</small>}
      </span>
      <span className="notif-row-actions">
        {/* a fulfilled unblock can be played right here, in the bar below */}
        {song && (
          <button
            className="btn btn-sm btn-outline notif-listen"
            onClick={(e) => {
              e.stopPropagation();
              onRead();
              onPlay(song);
            }}
            title={`Play “${song.title}”`}
          >
            <svg viewBox="0 0 16 16" width="12" height="12" fill="currentColor" aria-hidden="true">
              <path d="M4 3v10l8.5-5z" />
            </svg>
            Listen
          </button>
        )}
        {actionable && <span className="notif-row-open" aria-hidden="true">Open</span>}
      </span>
    </li>
  );
}

/**
 * Where a notification goes.
 *
 * A hype is about a person, so it opens that person. Unblock news opens the hunt
 * with its request highlighted instead of the inbox, which is where these all
 * used to land.
 */
function hrefFor(n: JacosNotification): string | null {
  if (n.kind === 'hype' && n.actor) return `/${encodeURIComponent(n.actor)}`;
  const requestId = n.link ? /^\/?request\/([0-9a-f-]{36})/i.exec(n.link)?.[1] : null;
  if (requestId) return `/notifications/unblock?id=${requestId}`;
  if (HUNT_KINDS.has(n.kind)) return n.link && n.link.startsWith('/') ? n.link : '/notifications/unblock';
  return n.link && n.link.startsWith('/') ? n.link : null;
}

/** A song's artwork, with the site's grid mark when it has none. */
function SongArt({ song, className }: { song: JacosSong; className?: string }) {
  const src = artwork(song.artwork_url, 't120x120');
  if (src) return <img src={src} alt="" className={className} />;
  return (
    <span className={`${className ?? ''} song-art-blank`} aria-hidden="true">
      ▚
    </span>
  );
}

/** Listen to a pending upload before deciding. */
export function ReviewPlayer({ song }: { song: JacosSong }) {
  const [playing, setPlaying] = useState(false);
  const audio = useMemo(() => (typeof Audio === 'undefined' ? null : new Audio(soundOf(song))), [song]);
  useEffect(() => {
    if (!audio) return;
    const done = () => setPlaying(false);
    audio.addEventListener('ended', done);
    return () => {
      audio.pause();
      audio.removeEventListener('ended', done);
    };
  }, [audio]);

  const toggle = () => {
    if (!audio) return;
    if (playing) {
      audio.pause();
      setPlaying(false);
      return;
    }
    audio.play().then(() => setPlaying(true)).catch(() => toast('That file would not play.'));
  };

  return (
    <button className="btn btn-sm btn-ghost review-play" onClick={toggle}>
      {playing ? 'Stop' : 'Listen'}
    </button>
  );
}
