import type { LocalPlaylist } from '../lib/localLibrary';
import PlaylistDialogCreate from './playlists/PlaylistDialogCreate';

/**
 * Kept as the app's "create playlist" entry point so every existing caller
 * keeps working — the form itself is the rewritten `PlaylistDialogCreate`.
 */
export default function CreatePlaylistModal(props: {
  open: boolean;
  onClose: () => void;
  onCreated?: (playlist: LocalPlaylist) => void;
  publishOf?: LocalPlaylist | null;
}) {
  return <PlaylistDialogCreate {...props} />;
}
