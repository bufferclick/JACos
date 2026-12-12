/** The public URL for one of JACo's uploads. */
import { songAudioUrl, type JacosSong } from './jacosSongs';

export function soundOf(song: JacosSong): string {
  return songAudioUrl(song);
}
