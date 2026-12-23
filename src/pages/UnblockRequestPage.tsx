import { useEffect, useState } from 'react';
import { jacosProfilePath, useDocumentTitle } from '../lib/router';
import { artwork } from '../lib/soundcloud';
import { fmtFullCount } from '../lib/format';
import {
  getUnblockRequest,
  getUnblockedVersions,
  type UnblockRequestDetail,
  type JacosSong,
} from '../lib/jacosSongs';
import { toast } from '../lib/toast';

/**
 * `/request/<id>` — one unblock request, on its own page.
 *
 * It used to be a notification that linked to `/songs`, which answered nothing:
 * "someone asked for this song to be unblocked" landed you on a list of every
 * song on the site. This page is the single place that answers the three
 * questions the ask raises:
 *
 *   1. what song is it, and can anybody already play it here (an existing
 *      upload of the same song is the answer, not another copy);
 *   2. who asked, and when;
 *   3. can I give them a file, and what do I get for it (+1 hype, +10 fame).
 */
export default function UnblockRequestPage({ id }: { id: string }) {
  const [request, setRequest] = useState<UnblockRequestDetail | null>(null);
  const [copies, setCopies] = useState<JacosSong[] | null>(null);
  const [loading, setLoading] = useState(true);

  useDocumentTitle(request ? `${request.title} — unblock request` : 'Unblock request');

  useEffect(() => {
    let alive = true;
    setLoading(true);
    void getUnblockRequest(id).then(async (row) => {
      if (!alive) return;
      setRequest(row);
      setLoading(false);
      if (!row) return;
      const found = await getUnblockedVersions(row.sc_track_id ?? null, row.title, row.artist ?? '').catch(() => []);
      if (alive) setCopies(Array.isArray(found) ? found : []);
    });
    return () => {
      alive = false;
    };
  }, [id]);

  if (loading) {
    return (
      <div className="page container narrow">
        <div className="skeleton-row" aria-hidden="true" />
        <div className="skeleton-row" aria-hidden="true" />
      </div>
    );
  }

  if (!request) {
    return (
      <div className="page container narrow">
        <div className="empty-panel">
          <h2>No such request</h2>
          <p>This unblock request was removed, or the link is wrong.</p>
          <div className="empty-actions">
            <a className="btn btn-outline btn-sm" href="/songs">Every song on JACo&rsquo;s</a>
            <a className="btn btn-orange-solid btn-sm" href="/upload?unblock=1">Upload an unblock</a>
          </div>
        </div>
      </div>
    );
  }

  const done = request.status === 'fulfilled';
  const soundcloudUrl = request.link ?? request.sc_link ?? null;

  /**
   * What the "submit a file" button hands the upload form.
   *
   * Both channels on purpose: the id in the URL survives a reload and is what
   * the upload writes into its row (so a denied copy reopens this request), and
   * the sessionStorage copy carries the song's title and picture into the form
   * so it arrives filled in.
   */
  const startUpload = () => {
    try {
      sessionStorage.setItem(
        'jacos:unblock-target',
        JSON.stringify({
          id: request.sc_track_id ?? 0,
          title: request.title,
          artist: request.artist ?? '',
          link: soundcloudUrl ?? undefined,
          requestId: request.id,
          artwork: (request as { artwork_url?: string | null }).artwork_url ?? null,
        }),
      );
    } catch {
      /* private mode — the form still opens, just without the song prefilled */
    }
    window.location.assign(`/upload?unblock=1&request=${encodeURIComponent(request.id)}`);
  };

  return (
    <div className="page container narrow request-page">
      <nav className="crumb" aria-label="Breadcrumb">
        <a href="/songs">JACo&rsquo;s songs</a>
        <span aria-hidden="true">/</span>
        <span>Unblock request</span>
      </nav>

      <header className="request-head">
        <span className={`request-state is-${request.status}`}>
          {done ? 'Unblocked' : request.status === 'claimed' ? 'Someone is on it' : 'Wanted'}
        </span>
        {/*
          * A request wears the blocked song's cover when there is one: the page
          * named a song in text only, which is hard to check against the thing
          * you have on disk.
          */}
        {request.artwork_url && (
          <img className="request-art" src={artwork(request.artwork_url, 't200x200') ?? ''} alt="" loading="lazy" />
        )}
        <h1 className="page-title">{request.title}</h1>
        {request.artist && <p className="page-sub">by {request.artist}</p>}
      </header>

      <div className="request-grid">
        <section className="request-card" aria-label="The request">
          <h2>Why this page exists</h2>
          <p>
            This song will not play on JACo&rsquo;s: SoundCloud refuses to stream it. Somebody asked for it
            {request.artist ? <> — <strong>{request.artist}</strong></> : null}, and a file of it uploaded here
            stands in for the original.
          </p>
          <dl className="request-facts">
            <div>
              <dt>Asked by</dt>
              <dd>
                <a href={jacosProfilePath(request.requester)}>@{request.requester}</a>
              </dd>
            </div>
            <div>
              <dt>Asked</dt>
              <dd>{new Date(request.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}</dd>
            </div>
            <div>
              <dt>Status</dt>
              <dd>{done ? `Unblocked by @${request.fulfilled_by ?? 'someone'}` : request.status === 'claimed' ? `Claimed by @${request.fulfilled_by ?? 'someone'}` : 'Nobody has uploaded it yet'}</dd>
            </div>
          </dl>
          <p className="request-link-row">
            {/*
             * Once it is unblocked the useful link is the copy here, not the
             * page that refuses to play. Before that, SoundCloud is where the
             * copy has to come from, so it stays as the fallback.
             */}
            {done && copies && copies[0] ? (
              <a
                className="btn btn-orange-solid btn-sm"
                href={`/${encodeURIComponent(copies[0].username)}/${encodeURIComponent(copies[0].slug)}`}
              >
                See blocked song on JACo&rsquo;s
              </a>
            ) : soundcloudUrl ? (
              <a className="btn btn-outline btn-sm" href={soundcloudUrl} target="_blank" rel="noreferrer">
                See the blocked song on SoundCloud
              </a>
            ) : null}
          </p>
        </section>

        <section className="request-card" aria-label="What happens if you upload it">
          <h2>Upload it</h2>
          <p>
            One file, the song itself. An accepted copy pays <strong>+10 fame</strong> and earns you a
            <strong> hype</strong> from everyone waiting on it.
          </p>
          <ul className="request-steps">
            <li>Pick the audio file.</li>
            <li>It is checked before it goes live — usually the same day.</li>
            <li>Once accepted, this page becomes the song, and everyone who asked hears about it.</li>
          </ul>
          {done ? (
            <p className="request-note">
              This one is already unblocked by @{request.fulfilled_by ?? 'someone'} — you can play it from{' '}
              {request.fulfilled_by ? (
                <a href={jacosProfilePath(request.fulfilled_by)}>their profile</a>
              ) : (
                'the songs page'
              )}
              .
            </p>
          ) : request.status === 'claimed' ? (
            /*
             * One copy at a time.
             *
             * Two people sending the same unblock raced each other into the
             * review queue, and the loser's file was denied for no reason of
             * their own. While a copy is waiting for the owner, the door is
             * shut — and it reopens by itself if that copy is turned down.
             */
            <p className="request-note">
              @{request.fulfilled_by ?? 'someone'} has already sent a copy, and it is waiting for review.
              If it is turned down, this page opens again for anyone with the file.
            </p>
          ) : (
            <button className="btn btn-orange-solid" onClick={startUpload}>
              Submit a file
            </button>
          )}
        </section>
      </div>

      <section className="request-copies" aria-label="Copies already on JACo's">
        <h2>
          Already on JACo&rsquo;s{copies && copies.length > 0 ? <span className="tab-count">{fmtFullCount(copies.length)}</span> : null}
        </h2>
        {copies === null ? (
          <p className="unblocked-note">Looking for an existing copy…</p>
        ) : copies.length === 0 ? (
          <p className="unblocked-note">
            Nobody has uploaded this one yet. If you have the file, you are the answer.
          </p>
        ) : (
          <ul className="request-copy-list">
            {copies.map((song) => (
              <li key={song.id}>
                <a href={`/${encodeURIComponent(song.username)}/${encodeURIComponent(song.slug)}`}>
                  <img src={artwork(song.artwork_url, 't120x120') ?? ''} alt="" loading="lazy" />
                  <span>
                    <strong>{song.title}</strong>
                    <small>@{song.username}</small>
                  </span>
                </a>
              </li>
            ))}
          </ul>
        )}
        {copies && copies.length > 0 && !done && (
          <button
            className="btn btn-outline btn-sm request-nudge"
            onClick={() => toast('If one of these already plays, open it — that is the unblock. Otherwise upload your copy.')}
          >
            Not what you are looking for?
          </button>
        )}
      </section>
    </div>
  );
}
