/**
 * The visitor counter.
 *
 * One call at boot records a visit (deduped per visitor per 6 hours in SQL) and
 * returns the running total; a slow poll keeps the number live for people who
 * leave a tab open. Signing up passes `force` so a brand-new account counts as a
 * visit even from a browser that already counted today.
 *
 * Everything here is best-effort: if the RPC is missing or the network fails,
 * the counter simply does not render. It must never break the app.
 */
import { visitRpc } from './supabase';

const CACHE_KEY = 'jacos:last_visit_count';
const LAST_CALL_KEY = 'jacos:last_visit_call';

export function cachedVisitCount(): number | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    const n = raw ? Number(raw) : NaN;
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

/** Record a visit (or just read the total when called again in the window). */
export async function registerVisit(force = false): Promise<number | null> {
  try {
    // Don't hammer the RPC on every re-render.
    const last = Number(localStorage.getItem(LAST_CALL_KEY) ?? 0);
    if (!force && Date.now() - last < 60_000) return cachedVisitCount();
    localStorage.setItem(LAST_CALL_KEY, String(Date.now()));
    const total = await visitRpc<number>('jacos_visit', { p_force: force });
    if (typeof total === 'number') {
      localStorage.setItem(CACHE_KEY, String(total));
      return total;
    }
    return cachedVisitCount();
  } catch {
    return cachedVisitCount();
  }
}

/** Read-only poll used by the counter animation. */
export async function fetchVisitCount(): Promise<number | null> {
  try {
    const total = await visitRpc<number>('jacos_visit', { p_force: false });
    if (typeof total === 'number') {
      localStorage.setItem(CACHE_KEY, String(total));
      return total;
    }
    return null;
  } catch {
    return null;
  }
}
