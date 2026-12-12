import Artwork from '../Artwork';

/**
 * Playlist artwork without a separate image asset: the first track's cover, and
 * when there is none, the playlist's own initials on the app's panel colour.
 * (No playlist icons — the app's rule.)
 */
export default function PlaylistArt({
  cover,
  name,
  className = '',
}: {
  cover: string | null | undefined;
  name: string;
  className?: string;
}) {
  return (
    <span className={`pla ${className}`}>
      <Artwork src={cover} title={name} fluid />
    </span>
  );
}
