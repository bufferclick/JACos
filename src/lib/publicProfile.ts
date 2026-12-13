import { useEffect, useState } from 'react';
import { getPublicProfile, type RemoteProfile } from './supabase';
import { isSignedIn } from './account';

/**
 * The *public* view of a profile — the row the server sends anyone.
 *
 * This exists because the top-right account menu needs two things about the
 * signed-in person (their display name and their picture) and used to have
 * neither. Reading the row is the honest way to get them, and the server already
 * decides what a visitor may see.
 */
export function usePublicProfile(username: string | null): RemoteProfile | null {
  const [row, setRow] = useState<RemoteProfile | null>(null);

  useEffect(() => {
    if (!username || !isSignedIn()) {
      setRow(null);
      return;
    }
    let alive = true;
    void getPublicProfile(username).then((next) => {
      if (alive) setRow(next);
    });
    return () => {
      alive = false;
    };
  }, [username]);

  return row;
}

/** The picture a profile chose, at the size a list needs. */
export function avatarOf(profile: RemoteProfile | null): string | null {
  return profile?.pfp_track?.artwork_url ?? null;
}

/** `Display Name`, or the handle when there is no display name. */
export function nameOf(profile: RemoteProfile | null, fallback: string): string {
  return profile?.display_name?.trim() || fallback;
}
