import { isSignedIn } from './account';
import { fetchMe } from './supabase';

/**
 * Is the signed-in account the site owner?
 *
 * The server has always enforced this with a flag on the profile row; the client
 * used to guess from the handle (`username === 'buffer'`), which meant the
 * moment the owner renamed the account the panel disappeared — and, worse, a
 * stranger who took the freed name inherited the client-side door. The flag is
 * asked for here, once, and cached for the session.
 */
let cached: { value: boolean; at: number } | null = null;
const TTL = 5 * 60_000;

export async function isSiteOwner(force = false): Promise<boolean> {
  if (!isSignedIn()) return false;
  if (!force && cached && Date.now() - cached.at < TTL) return cached.value;
  const me = await fetchMe();
  const value = !!me?.is_site_owner;
  cached = { value, at: Date.now() };
  return value;
}

/** A rename or a sign-in invalidates the answer. */
export function forgetOwnerCache(): void {
  cached = null;
}
