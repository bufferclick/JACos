import { appVersion } from './buildInfo';
import { toast } from './toast';

/**
 * "You are running last week's app."
 *
 * A single-page bundle plus a service worker is a very good combination for
 * keeping someone on an old build: the worker answers from its shell cache, the
 * HTML names a hashed bundle the worker already has, and the page never asks
 * anything else. A release could be live for days and the person staring at it
 * would still be on the previous one — which reads as "the update never shipped".
 *
 * So the build writes `version.json` next to `index.html`, and this asks for it
 * every couple of minutes and whenever the tab is brought back to the front. If
 * the server is on a newer version:
 *
 *   - show a toast with a Reload action (never reload under someone mid-song
 *     without asking), and
 *   - drop the shell cache and re-register the worker, so the reload really
 *     fetches the new bundle rather than handing the same old one back.
 *
 * Failures are silent by design: no network, no problem.
 */

let running = false;
let shown = false;

async function serverVersion(): Promise<{ version: string; builtAt?: string } | null> {
  try {
    const res = await fetch(`/version.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return null;
    const data = (await res.json()) as { version?: string; builtAt?: string };
    return typeof data.version === 'string' ? { version: data.version, builtAt: data.builtAt } : null;
  } catch {
    return null;
  }
}

async function prepareReload(): Promise<void> {
  try {
    const regs = await navigator.serviceWorker.getRegistrations();
    await Promise.all(
      regs.map(async (reg) => {
        // the worker clears `jacos-v*-shell` on activate; this drops the current
        // one now so the reload cannot answer from the old HTML
        reg.active?.postMessage('jacos:clear-shell');
        await reg.update().catch(() => undefined);
      }),
    );
    await caches.delete(`jacos-v4-shell`);
    await caches.delete(`jacos-v3-shell`);
  } catch {
    /* private mode, no worker, no cache API — a plain reload still works */
  }
}

export async function checkForUpdate(force = false): Promise<boolean> {
  if (running) return false;
  running = true;
  try {
    const latest = await serverVersion();
    if (!latest || latest.version === appVersion) return false;
    if (shown && !force) return true;
    shown = true;
    toast(`JACos v${latest.version} is live — this tab is on v${appVersion}.`, {
      ttl: 0,
      actionLabel: 'Reload',
      onAction: () => {
        void prepareReload().finally(() => window.location.reload());
      },
    });
    return true;
  } finally {
    running = false;
  }
}

export function startUpdateWatch(): void {
  if (!import.meta.env.PROD) return;

  /*
   * The worker knows first. When a new `sw.js` installs it claims the page and
   * says so — that is the earliest honest moment to offer the reload, and it
   * means a deploy lands within seconds for someone who already had the tab
   * open, not at the next version poll.
   */
  navigator.serviceWorker?.addEventListener('message', (event) => {
    if (event.data === 'jacos:updated') void checkForUpdate(true);
  });
  // first look a little after the first paint, then keep looking
  window.setTimeout(() => void checkForUpdate(), 8_000);
  window.setInterval(() => void checkForUpdate(), 3 * 60_000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void checkForUpdate();
  });
  window.addEventListener('focus', () => void checkForUpdate());
}
