import { useEffect, useState } from 'react';
import { jacosProfilePath, useDocumentTitle } from '../lib/router';
import { isSignedIn } from '../lib/account';
import { getMyHypedPeople, type HypedProfile } from '../lib/jacosSongs';

/**
 * `/hyped` — everyone you have hyped.
 *
 * Hype is a promise: "tell me when you upload next". It gave a number and no
 * way to see who was on the list, so there was no way to take it back, either.
 * This is the list, newest first, with the profile and the day.
 */
export default function HypedPage() {
  useDocumentTitle('Hyped');
  const [rows, setRows] = useState<HypedProfile[] | null>(null);
  const signedIn = isSignedIn();

  useEffect(() => {
    if (!signedIn) return;
    let alive = true;
    void getMyHypedPeople().then((list) => {
      if (alive) setRows(list);
    });
    return () => {
      alive = false;
    };
  }, [signedIn]);

  if (!signedIn) {
    return (
      <div className="page container narrow">
        <div className="empty-panel">
          <h2>Sign in to see who you hype</h2>
          <p>Hype tells someone you want to hear their next upload. It is tied to your account.</p>
          <a className="btn btn-orange-solid btn-sm" href="/signin">Sign in</a>
        </div>
      </div>
    );
  }

  return (
    <div className="page container narrow">
      <header className="page-head">
        <div>
          <p className="page-eyebrow">Your promises</p>
          <h1 className="page-title">Hyped</h1>
          <p className="page-sub">
            {rows === null
              ? 'Looking…'
              : rows.length === 0
                ? 'Nobody yet. Hype someone from their profile and you hear about their next upload.'
                : `${rows.length} ${rows.length === 1 ? 'person' : 'people'} — you hear about each of their next uploads.`}
          </p>
        </div>
      </header>

      {rows && rows.length > 0 && (
        <ul className="hype-people hype-people-page">
          {rows.map((h) => (
            <li key={`${h.username}-${h.at}`}>
              <a href={jacosProfilePath(h.username)}>
                {h.avatar_url ? (
                  <img src={h.avatar_url} alt="" width={44} height={44} loading="lazy" />
                ) : (
                  <span className="hype-person-mark" aria-hidden="true">{h.username.slice(0, 1).toUpperCase()}</span>
                )}
                <span>
                  <strong>{h.name?.trim() || h.username}</strong>
                  <small>@{h.username}</small>
                </span>
              </a>
              <span className="hype-since">
                since {new Date(h.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
