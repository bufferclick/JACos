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
  /** bumped by `announceProfileChange()` — a save, a rename, a new picture */
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const off = onProfileChange(() => setTick((t) => t + 1));
    return off;
  }, []);

  useEffect(() => {
    if (!username || !isSignedIn()) {
      setRow(null);
      return;
    }
    let alive = true;
    void getPublicProfile(username).then((next) => {
      if (!alive || !next) return;
      setRow((prev) => {
        /*
         * Don't trade a full row for a thinner one.
         *
         * The row can arrive in two shapes: the public profile (display name,
         * picture, badge) and, after a refresh, sometimes a leaner object. The
         * top-right menu shows both of those, so a thin answer used to blank the
         * name and the badge until the next page load.
         */
        if (prev && prev.username === next.username && !next.display_name && prev.display_name) {
          return { ...next, display_name: prev.display_name, pfp_track: next.pfp_track ?? prev.pfp_track };
        }
        return next;
      });
    });
    return () => {
      alive = false;
    };
  }, [username, tick]);

  return row;
}

/* -------------------------------------------------------------------------- */
/* "This profile just changed"                                                */
/* -------------------------------------------------------------------------- */

const profileListeners = new Set<() => void>();

/** Redraw every profile-derived surface (the name beside the app's logo included). */
export function onProfileChange(fn: () => void): () => void {
  profileListeners.add(fn);
  return () => {
    profileListeners.delete(fn);
  };
}

export function announceProfileChange(): void {
  for (const fn of [...profileListeners]) {
    try {
      fn();
    } catch {
      /* one broken listener must not stop the others */
    }
  }
}

/** The picture a profile chose, at the size a list needs. */
export function avatarOf(profile: RemoteProfile | null): string | null {
  return profile?.pfp_track?.artwork_url ?? null;
}

/** `Display Name`, or the handle when there is no display name. */
export function nameOf(profile: RemoteProfile | null, fallback: string): string {
  return profile?.display_name?.trim() || fallback;
}
