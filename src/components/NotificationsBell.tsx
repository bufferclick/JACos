import { useEffect, useState } from 'react';
import { getNotifications, getPendingUploads, markNotificationsRead, type JacosNotification } from '../lib/jacosSongs';
import { jacosProfilePath } from '../lib/router';
import { currentUsername, onAccountChange } from '../lib/account';
import { onLiveChange } from '../lib/live';
import { isSiteOwner } from '../lib/owner';
import { onSocialChange } from '../lib/jacosSongs';

/**
 * The notification box, next to the account menu.
 *
 * A bell with a count; opening it lists the latest notifications and — for the
 * owner — how many uploads are waiting. The full page is `/u/<you>/notifications`.
 */
export default function NotificationsBell() {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<JacosNotification[]>([]);
  const [pending, setPending] = useState(0);
  const [markingAll, setMarkingAll] = useState(false);
  const me = currentUsername();

  useEffect(() => {
    let alive = true;
    if (!me) return;
    const load = () => {
      void getNotifications().then((rows) => alive && setItems(rows.slice(0, 6)));
      void isSiteOwner().then((owner) => {
        if (!owner) return;
        void getPendingUploads().then((rows) => alive && setPending(rows.length));
      });
    };
    load();
    // Someone hyped you / an upload was accepted / a song is waiting: refresh
    // the moment it happens instead of on the next minute or a reload.
    const offLive = onLiveChange(load);
    const offLocal = onSocialChange(load);
    const timer = window.setInterval(load, 90_000);
    const off = onAccountChange(load);
    return () => {
      alive = false;
      offLive();
      offLocal();
      window.clearInterval(timer);
      off();
    };
  }, [me]);

  /** one row read: optimistic locally, then the server */
  const onRead = (id: number) => {
    setItems((prev) => prev.map((n) => (n.id === id ? { ...n, read: true } : n)));
    void markNotificationsRead(id);
  };

  const unreadItems = items.filter((n) => !n.read).length;
  const unread = unreadItems + pending;

  return (
    <div className="notif-bell">
      <button
        className={`icon-btn notif-bell-btn${unread > 0 ? ' has-unread' : ''}`}
        aria-label={unread > 0 ? `Notifications, ${unread} new` : 'Notifications'}
        title="Notifications"
        onClick={() => {
          const wasClosed = !open;
          setOpen((v) => !v);
          if (wasClosed) {
            // Opening is *not* reading them any more. The panel used to mark
            // everything read the instant it opened, so the unread dots were
            // gone before you could see them and there was nothing to clear
            // deliberately. There is a "Mark all as read" button for that.
            void getNotifications().then((rows) => setItems(rows.slice(0, 6)));
          }
        }}
      >
        <svg width="19" height="19" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path d="M5.2 8.4a4.8 4.8 0 0 1 9.6 0c0 3.2 1.2 4.6 1.2 4.6H4s1.2-1.4 1.2-4.6Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
          <path d="M8.2 15.4a1.9 1.9 0 0 0 3.6 0" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
        {unread > 0 && <span className="notif-bell-count">{unread > 9 ? '9+' : unread}</span>}
      </button>

      {open && (
        <>
          <button className="notif-bell-scrim" aria-label="Close notifications" onClick={() => setOpen(false)} />
          <div className="notif-bell-panel" role="dialog" aria-label="Notifications">
            <div className="notif-bell-head">
              <strong>Notifications</strong>
              <span className="notif-bell-head-actions">
                {unreadItems > 0 && (
                  <button
                    className="notif-bell-readall"
                    disabled={markingAll}
                    onClick={async () => {
                      setMarkingAll(true);
                      // optimistic: the dots go immediately, the server catches up
                      setItems((prev) => prev.map((n) => ({ ...n, read: true })));
                      await markNotificationsRead();
                      setMarkingAll(false);
                    }}
                  >
                    {markingAll ? 'Marking…' : 'Mark all as read'}
                  </button>
                )}
                <a href="/notifications/inbox" onClick={() => setOpen(false)}>
                  Open all
                </a>
              </span>
            </div>
            {pending > 0 && (
              <a
                className="notif-bell-row is-queue"
                href="/notifications/inbox#review-queue"
                onClick={() => setOpen(false)}
              >
                <span className="notif-bell-dot" aria-hidden="true" />
                <span>
                  <strong>{pending} song{pending === 1 ? '' : 's'} waiting for review</strong>
                  <small>Listen, accept or deny</small>
                </span>
              </a>
            )}
            {items.length === 0 && pending === 0 ? (
              <p className="notif-bell-empty">Nothing yet.</p>
            ) : (
              items.map((n) => (
                <a
                  key={n.id}
                  // a fulfilled unblock has no page left to open
                  href={
                    n.kind === 'hype' && n.actor
                      ? /* "someone hyped you" opens *them* */
                        jacosProfilePath(n.actor)
                      : /* a request link opens the hunt with that request lit up */
                        /^\/?request\//.test(n.link ?? '') && /[0-9a-f-]{36}/i.test(n.link ?? '')
                        ? `/notifications/unblock?id=${/[0-9a-f-]{36}/i.exec(n.link as string)![0]}`
                        : n.kind === 'unblock_cleared'
                          ? '/notifications/unblock'
                          : n.kind.startsWith('unblock_') || n.kind === 'release'
                            ? n.link ?? '/notifications/unblock'
                            : n.link ?? '/notifications/inbox'
                  }
                  className={`notif-bell-row${n.read ? '' : ' is-unread'}`}
                  onClick={() => {
                    setOpen(false);
                    /*
                     * Pressing a notification reads it. It used to need the
                     * "mark all as read" button even after you had opened the
                     * thing it pointed at, so the dot came back with the same
                     * entry on the next load.
                     */
                    if (!n.read) onRead(n.id);
                  }}
                >
                  <span className="notif-bell-dot" aria-hidden="true" />
                  <span>
                    <strong>{n.title}</strong>
                    {n.body && <small>{n.body}</small>}
                  </span>
                </a>
              ))
            )}
          </div>
        </>
      )}
    </div>
  );
}
