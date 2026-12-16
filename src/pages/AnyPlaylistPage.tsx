import { useEffect, useMemo, useState } from 'react';
import { getLocalPlaylist, playlistSlug, type LocalPlaylist } from '../lib/localLibrary';
import { getPublicPlaylist, type PublicPlaylist } from '../lib/publicPlaylists';
import { getTracksByIds, type SCTrack } from '../lib/soundcloud';
import LocalPlaylistPage from './LocalPlaylistPage';
import PublicPlaylistPage from './PublicPlaylistPage';
import RemotePlaylistPage from './RemotePlaylistPage';
import { Skeleton } from '../components/Skeleton';

/**
 * One URL space for playlists: `/playlist/<slug>`.
 *
 * A slug can mean "a playlist on this device" or "a playlist someone
 * published". Neither is authoritative — the link has to work for the person
 * who made it *and* for whoever they sent it to — so the page waits for both
 * answers before deciding, and shows a real page in every case:
 *
 *   local copy  → the editable playlist (it is yours)
 *   published   → the read-only published playlist
 *   neither     → "no playlist here", with the two useful ways out
 *
 * Nothing here redirects, so a refresh can never bounce into a different page
 * (which is what used to happen when `/<name>` fell back to a published one).
 */
export default function AnyPlaylistPage({ slug }: { slug: string }) {
  const local = useMemo<LocalPlaylist | null>(() => getLocalPlaylist(slug), [slug]);
  const [published, setPublished] = useState<PublicPlaylist | null | undefined>(undefined);

  // Only ask the server when the device has no answer of its own.
  useEffect(() => {
    if (local) return;
    let alive = true;
    setPublished(undefined);
    void getPublicPlaylist(slug)
      .then((row) => {
        if (alive) setPublished(row);
      })
      .catch(() => {
        if (alive) setPublished(null);
      });
    return () => {
      alive = false;
    };
  }, [slug, local]);

  if (local) return <LocalPlaylistPage key={local.id} id={local.id} />;

  if (published === undefined) {
    return (
      <div className="page container playlist-layout" aria-busy="true">
        <div className="playlist-side">
          <div className="skel" style={{ width: '100%', aspectRatio: '1', borderRadius: 4 }} />
          <Skeleton style={{ width: '70%', height: 22, marginTop: 14 }} />
        </div>
        <div className="playlist-main">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="track-row">
              <Skeleton style={{ width: '90%', height: 40 }} />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (published) return <PublicPlaylistPage key={published.slug} slug={published.slug} initial={published} />;

  // Neither a local nor a published playlist under this slug. Nothing is
  // broken, so show what it *is* (a link that belongs to no playlist) rather
  // than a crash panel or a mystery redirect.
  return <RemotePlaylistPage slug={slug} />;
}
