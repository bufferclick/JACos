/**
 * Playlist icons. Playlists are primarily identified by their artwork (first
 * track); an icon is the fallback that makes empty or text-only playlists
 * distinguishable — and it's editable from the playlist page.
 */

export type PlaylistIconId =
  | 'music' | 'heart' | 'fire' | 'moon' | 'sun' | 'star' | 'bolt'
  | 'headphones' | 'vinyl' | 'guitar' | 'tape' | 'night' | 'beach' | 'workout';

export const PLAYLIST_ICONS: Record<PlaylistIconId, { glyph: string; label: string }> = {
  music: { glyph: '♪', label: 'Music' },
  heart: { glyph: '♥', label: 'Favourites' },
  fire: { glyph: '🔥', label: 'Fire' },
  moon: { glyph: '☾', label: 'Night' },
  sun: { glyph: '☀', label: 'Morning' },
  star: { glyph: '★', label: 'Starred' },
  bolt: { glyph: '⚡', label: 'Energy' },
  headphones: { glyph: '🎧', label: 'Headphones' },
  vinyl: { glyph: '◎', label: 'Vinyl' },
  guitar: { glyph: '🎸', label: 'Guitar' },
  tape: { glyph: '▤', label: 'Mixtape' },
  night: { glyph: '✶', label: 'Late night' },
  beach: { glyph: '≈', label: 'Beach' },
  workout: { glyph: '▲', label: 'Workout' },
};

export const PLAYLIST_ICON_IDS = Object.keys(PLAYLIST_ICONS) as PlaylistIconId[];

export function isPlaylistIcon(value: unknown): value is PlaylistIconId {
  return typeof value === 'string' && value in PLAYLIST_ICONS;
}
