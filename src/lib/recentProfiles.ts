/** Recently viewed SoundCloud profiles for the current page session only. */
export interface RecentProfile {
  permalink: string;
  username: string;
  avatar: string | null;
}

const recentProfiles: RecentProfile[] = [];

export function getRecentProfiles(): RecentProfile[] {
  return recentProfiles.slice();
}

export function rememberRecentProfile(profile: RecentProfile): void {
  if (!profile || typeof profile.permalink !== 'string' || typeof profile.username !== 'string') return;
  const next = [profile, ...recentProfiles.filter((item) => item.permalink !== profile.permalink)].slice(0, 6);
  recentProfiles.splice(0, recentProfiles.length, ...next);
}
