import { useEffect, useState } from 'react';
import { getUnblockedVersions } from '../lib/jacosSongs';
import type { SCTrack } from '../lib/soundcloud';

/**
 * How many uploaded copies stand in for this song.
 *
 * The "unblocks" button only exists when the answer is not zero, so the count is
 * fetched per row (cached for the session — an unblock list does not change
 * minute to minute) and rows show nothing at all while it is unknown.
 */
const cache = new Map<string, number>();
const inflight = new Map<string, Promise<number>>();

function keyOf(track: SCTrack): string {
  return `${track.id}|${track.title}|${track.user?.username ?? ''}`;
}

export function useUnblockCount(track: SCTrack | null | undefined): number {
  const [count, setCount] = useState(0);
  const key = track ? keyOf(track) : '';

  useEffect(() => {
    if (!track || track.id < 0) {
      setCount(0);
      return;
    }
    const cached = cache.get(key);
    if (cached !== undefined) {
      setCount(cached);
      return;
    }
    let alive = true;
    let pending = inflight.get(key);
    if (!pending) {
      pending = getUnblockedVersions(track.id, track.title, track.user?.username ?? '')
        .then((rows) => (Array.isArray(rows) ? rows.length : 0))
        .catch(() => 0);
      inflight.set(key, pending);
      void pending.then((n) => {
        cache.set(key, n);
        inflight.delete(key);
      });
    }
    void pending.then((n) => {
      if (alive) setCount(n);
    });
    return () => {
      alive = false;
    };
  }, [track, key]);

  return count;
}
