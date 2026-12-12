/**
 * "Who is on JACo's right now."
 *
 * Every open tab sends a heartbeat every 20 seconds, from any URL on the site
 * (the shell runs on every page, so a playlist or a profile counts the same as
 * the home page). The server keeps one row per browser tab and reports how many
 * have been seen in the last 45 seconds.
 *
 * Leaving is explicit: hiding or closing the tab sends `jacos_leave`, so the
 * count drops straight away instead of keeping a ghost online for a minute.
 * `keepalive` lets that request outlive the page.
 *
 * Guest sessions count — no account needed. The id is random and lives in
 * sessionStorage, so it disappears when the tab closes and is never linked to a
 * person.
 */
import { visitRpc } from './supabase';

const SESSION_KEY = 'jacos:session_id';

function sessionId(): string {
  try {
    let id = sessionStorage.getItem(SESSION_KEY);
    if (!id) {
      id = (crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`)
        .replace(/[^a-zA-Z0-9-]/g, '')
        .slice(0, 48);
      sessionStorage.setItem(SESSION_KEY, id);
    }
    return id;
  } catch {
    return 'anon-session';
  }
}

export async function heartbeat(): Promise<number | null> {
  try {
    const active = await visitRpc<number>('jacos_heartbeat', { p_session: sessionId() });
    return typeof active === 'number' ? active : null;
  } catch {
    return null;
  }
}

/**
 * Tell the server this tab is gone. Fire-and-forget: on `pagehide` nothing is
 * guaranteed to finish, but a `keepalive` request is allowed to survive.
 */
export function leave(): void {
  try {
    void visitRpc<number>('jacos_leave', { p_session: sessionId(), keepalive: true }).catch(() => undefined);
  } catch {
    /* offline or blocked — the 45s window handles it */
  }
}
