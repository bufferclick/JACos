import { getLocalPlaylist } from '../lib/localLibrary';
import LocalPlaylistPage from './LocalPlaylistPage';
import PublicPlaylistPage from './PublicPlaylistPage';

/**
 * One URL space for playlists: `/playlist/<slug>`.
 *
 * A slug can mean "my playlist on this device" or "a published playlist". The
 * order is local first (instant, no network), then published. Both render their
 * own page, so an old or shared link always lands somewhere real — it never
 * depends on which of the two existed when the link was made.
 */
export default function AnyPlaylistPage({ slug }: { slug: string }) {
  const local = getLocalPlaylist(slug);
  if (local) return <LocalPlaylistPage key={local.id} id={local.id} />;
  return <PublicPlaylistPage key={slug} slug={slug} />;
}
