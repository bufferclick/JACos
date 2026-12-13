import { useEffect, useState } from 'react';
import { getNotifications, getPendingUploads, markNotificationsRead, type JacosNotification } from '../lib/jacosSongs';
import { currentUsername, onAccountChange } from '../lib/account';
import { onLiveChange } from '../lib/live';
import { onSocialChange } from '../lib/jacosSongs';

/**
 * The notification box, next to the account menu.
 *
 * A bell with a count; opening it lists the latest notifications and — for the
 * owner — how many uploads are waiting. The full page is `/<you>/notifications`.
 */
export default function NotificationsBell() {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<JacosNotification[]>([]);
  const [pending, setPending] = useState(0);
  const me = currentUsername();

  useEffect(() => {
    let alive = true;
    if (!me) return;
    const load = () => {
      void getNotifications().then((rows) => alive && setItems(rows.slice(0, 6)));
      if (me === 'buffer') void getPendingUploads().then((rows) => alive && setPending(rows.length));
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

  const unread = items.filter((n) => !n.read).length + pending;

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
            // Opening it is the acknowledgement. Mark read first, *then* refetch,
            // so the rows that just arrived come back already acknowledged and
            // the badge cannot come back after being cleared.
            void (async () => {
              await markNotificationsRead();
              const rows = await getNotifications();
              setItems(rows.map((n) => ({ ...n, read: true })).slice(0, 6));
            })();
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
              <a href={`/${encodeURIComponent(me ?? '')}/notifications`} onClick={() => setOpen(false)}>
                Open all
              </a>
            </div>
            {pending > 0 && (
              <a
                className="notif-bell-row is-queue"
                href={`/${encodeURIComponent(me ?? '')}/notifications#review-queue`}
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
                  className={`notif-bell-row${n.read ? '' : ' is-unread'}`}
                  href={n.link ?? `/${encodeURIComponent(me ?? '')}/notifications`}
                  onClick={() => setOpen(false)}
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
