import { useCallback, useEffect, useRef, useState } from 'react';
import { useDocumentTitle, navigate } from '../lib/router';
import { getSession } from '../lib/supabase';
import { fmtDuration } from '../lib/format';
import { artwork } from '../lib/soundcloud';
import { toast } from '../lib/toast';
import {
  getMyUploads,
  getUnblockRequests,
  getNotifications,
  getPendingUploads,
  markNotificationsRead,
  reviewUpload,
  type JacosNotification,
  type JacosSong,
  type UnblockRequest,
} from '../lib/jacosSongs';
import { soundOf } from '../lib/jacosAudio';
import { onLiveChange } from '../lib/live';
import { isSiteOwner } from '../lib/owner';

/**
 * Notifications — everyone's inbox, plus the owner's review queue.
 *
 * The owner (@buffer) sees pending uploads first: listen to the file, accept or
 * deny it, and jump straight to that person's moderation panel. Everyone else
 * sees their own notifications: song accepted, song denied, someone hyped them.
 */
export default function NotificationsPage() {
  useDocumentTitle('Notifications');
  const session = getSession();
  const [items, setItems] = useState<JacosNotification[]>([]);
  const [pending, setPending] = useState<JacosSong[]>([]);
  const [myUploads, setMyUploads] = useState<JacosSong[]>([]);
  const [requests, setRequests] = useState<UnblockRequest[]>([]);
  const [markingRead, setMarkingRead] = useState(false);
  /** the unblock hunt is a separate list from the inbox */
  const [huntOnly, setHuntOnly] = useState(false);
  const [isOwner, setIsOwner] = useState(false);
  const [loading, setLoading] = useState(true);
  const [note, setNote] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    if (!session) return;
    const [notifs, mine, asks] = await Promise.all([getNotifications(), getMyUploads(), getUnblockRequests()]);
    setItems(notifs);
    setMyUploads(mine);
    setRequests(asks);
    // ownership is a flag on the account, not a handle: it survives a rename
    const owner = await isSiteOwner();
    setIsOwner(owner);
    if (owner) setPending(await getPendingUploads());
    setLoading(false);
    /*
     * The load used to mark everything read on arrival, which made the unread
     * dots vanish before you had seen them. Reading now happens when you press
     * something, or when you leave the page.
     */
  }, [session]);

  /** Read one entry: optimistic here, then the server. */
  const readOne = (n: JacosNotification) => {
    if (n.read) return;
    setItems((prev) => prev.map((row) => (row.id === n.id ? { ...row, read: true } : row)));
    void markNotificationsRead(n.id);
  };

  useEffect(() => {
    void load();
    // an upload lands, gets reviewed, or someone hypes you: refresh in place
    return onLiveChange(() => void load());
  }, [load]);

  // You have come to the inbox and looked at it: everything still unread is
  // read when you leave. The dots stay while you are here, which is the point.
  useEffect(
    () => () => {
      void markNotificationsRead();
    },
    [],
  );

  /**
   * A notification whose link is *this* page used to do nothing when clicked,
   * which read as "the approval will not open". Scroll to the part it means.
   */
  useEffect(() => {
    const here = window.location.pathname.replace(/\/+$/, '');
    const onClick = (e: MouseEvent) => {
      const anchor = (e.target as HTMLElement | null)?.closest('a');
      if (!anchor) return;
      const href = anchor.getAttribute('href') ?? '';
      if (!href.startsWith('/') || href.split('#')[0].replace(/\/+$/, '') !== here) return;
      e.preventDefault();
      document.getElementById('review-queue')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, []);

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
  };

  return (
    <div className="page container narrow notif-page">
      <h1 className="notif-h1">Notifications</h1>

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
                  <img src={artwork(upload.artwork_url, 't120x120') ?? ''} alt="" className="review-art" />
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
                            {/* the exact page this replaces, so the owner can
                                check it really is blocked before accepting */}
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
                  <ReviewPlayer song={upload} />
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

      {myUploads.length > 0 && (
        <section className="my-uploads" aria-label="My songs">
          <h2>My songs</h2>
          <ul className="notif-list">
            {myUploads.map((song) => (
              <li key={song.id} className="notif-row">
                <span className={`notif-status is-${song.status}`}>
                  {song.status === 'pending' ? 'In review' : song.status === 'approved' ? 'Live' : 'Denied'}
                </span>
                <span className="notif-body">
                  <strong>{song.title}</strong>
                  <small>
                    {song.status === 'approved'
                      ? `Live at /${session.user.username}/${song.slug}`
                      : song.status === 'denied'
                        ? song.review_note || 'No reason given.'
                        : 'Waiting for the site owner to review it.'}
                  </small>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {requests.length > 0 && (
        <section className="unblock-requests" aria-label="Unblock requests">
          <h2 className="notif-h2">Unblock requests</h2>
          <p className="unblocked-note">
            These songs will not play and nobody has uploaded a copy. Send one and the first accepted copy earns
            +1 hype and +10 fame.
          </p>
          <ul className="unblock-request-list">
            {requests.map((r) => (
              <li key={r.id} className={`unblock-request is-${r.status}`}>
                {/* The whole row opens the request's own page: the song, who
                    asked, and a way to submit a file. It used to link to the
                    songs list, which answered nothing. */}
                <a className="unblock-request-main" href={`/request/${encodeURIComponent(r.id)}`}>
                  <span className="unblock-request-text">
                    <strong>{r.title}</strong>
                    {r.artist ? <span className="unblock-request-artist"> · {r.artist}</span> : null}
                    <small>
                      asked by @{r.requester}
                      {r.status === 'fulfilled' && r.fulfilled_by ? ` · fulfilled by @${r.fulfilled_by}` : ''}
                      {r.status === 'claimed' && r.fulfilled_by ? ` · claimed by @${r.fulfilled_by}` : ''}
                    </small>
                  </span>
                </a>
                <span className="unblock-request-side">
                  <a className="btn btn-sm btn-outline" href={`/request/${encodeURIComponent(r.id)}`}>
                    Open
                  </a>
                  {r.status !== 'fulfilled' && (
                    <a className="btn btn-sm btn-orange-solid" href={`/request/${encodeURIComponent(r.id)}`}>
                      Upload it
                    </a>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-label="Inbox">
        <div className="notif-h2-row">
          {/*
           * Two lists, not one.
           *
           * Unblock traffic buried everything else: "deja vu was unblocked"
           * arrives a dozen times a week and pushed real notifications off the
           * end of the page. The hits are on their own tab.
           */}
          <div className="notif-tabs" role="tablist" aria-label="Notification lists">
            <button
              role="tab"
              aria-selected={!huntOnly}
              className={`notif-tab${huntOnly ? '' : ' is-active'}`}
              onClick={() => setHuntOnly(false)}
            >
              Inbox <span className="tab-count">{items.filter((n) => !HUNT_KINDS.has(n.kind)).length}</span>
            </button>
            <button
              role="tab"
              aria-selected={huntOnly}
              className={`notif-tab${huntOnly ? ' is-active' : ''}`}
              onClick={() => setHuntOnly(true)}
            >
              Unblock hunt <span className="tab-count">{items.filter((n) => HUNT_KINDS.has(n.kind)).length}</span>
            </button>
          </div>
          {items.some((n) => !n.read) && (
            <button
              className="btn btn-sm btn-outline"
              disabled={markingRead}
              onClick={() => {
                setMarkingRead(true);
                setItems((prev) => prev.map((n) => ({ ...n, read: true })));
                void markNotificationsRead().finally(() => setMarkingRead(false));
              }}
            >
              {markingRead ? 'Marking…' : 'Mark all as read'}
            </button>
          )}
        </div>
        {loading ? (
          <p className="unblocked-note">Loading…</p>
        ) : items.filter((n) => HUNT_KINDS.has(n.kind) === huntOnly).length === 0 ? (
          <p className="unblocked-note">
            {huntOnly
              ? 'No unblock news. When a song you asked for is unblocked, it lands here.'
              : 'Nothing yet. Accept a song, get hyped, or have an upload reviewed — it shows up here.'}
          </p>
        ) : (
          <ul className="notif-list">
            {(huntOnly ? items.filter((n) => HUNT_KINDS.has(n.kind)) : items.filter((n) => !HUNT_KINDS.has(n.kind))).map((n) => (
              <li
                key={n.id}
                className={`notif-row${n.read ? '' : ' is-unread'}`}
                onClick={() => {
                  // pressing anywhere on an unread entry reads it
                  if (!n.read) readOne(n);
                }}
              >
                {n.icon_url ? <img src={artwork(n.icon_url, 't120x120') ?? ''} alt="" className="notif-icon" /> : <span className="notif-dot" aria-hidden="true" />}
                <span className="notif-body">
                  <strong>{n.title}</strong>
                  {n.body && <small>{n.body}</small>}
                  {n.actor && <small className="notif-actor">by {n.actor}</small>}
                </span>
                <span className="notif-row-actions">
                  {n.kind === 'unblock_cleared' ? (
                    // nothing left to open: the request is done, so the entry
                    // is a statement and not a doorway
                    <span className="notif-row-done">Unblocked</span>
                  ) : (
                    n.link && (
                      <a className="btn btn-sm btn-ghost" href={n.link} onClick={(e) => { e.stopPropagation(); readOne(n); }}>
                        {n.kind === 'release'
                          ? 'View changelog'
                          : n.kind === 'unblock_request'
                            ? 'Open request'
                            : n.kind === 'unblock_fulfilled'
                              ? 'See request'
                              : n.kind === 'hype'
                                ? /* a hype points at the person, not at you */
                                  'Open their profile'
                                : 'Open'}
                      </a>
                    )
                  )}
                  {!n.read && (
                    /*
                     * A single entry can be dismissed without wiping the whole
                     * inbox, and leaving the page reads whatever is left — see
                     * the effect below.
                     */
                    <button className="notif-row-read" onClick={(e) => { e.stopPropagation(); readOne(n); }} title="Mark this one as read">
                      Mark as read
                    </button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/** Notifications that belong to the unblock hunt rather than the inbox. */
const HUNT_KINDS = new Set(['unblock_fulfilled', 'unblock_taken', 'unblock_request', 'unblock_cleared']);

/** Listen to a pending upload before deciding. */
function ReviewPlayer({ song }: { song: JacosSong }) {
  const [playing, setPlaying] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const toggle = () => {
    if (!audioRef.current) audioRef.current = new Audio(soundOf(song));
    const el = audioRef.current;
    if (playing) {
      el.pause();
      setPlaying(false);
      return;
    }
    el.play().then(() => setPlaying(true)).catch(() => toast('That file would not play.'));
    el.onended = () => setPlaying(false);
  };

  return (
    <button className="btn btn-sm btn-ghost review-play" onClick={toggle}>
      {playing ? 'Stop' : 'Listen'}
    </button>
  );
}
