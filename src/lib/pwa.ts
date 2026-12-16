/**
 * Install-as-an-app plumbing.
 *
 * Chrome/Edge/Android fire `beforeinstallprompt` and can be triggered from a
 * button; iOS Safari has no such event, so it gets instructions instead. The
 * service worker is registered here too — it is what makes the installed app
 * open offline (track audio lives in the player's own cache and works either
 * way).
 */

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let installEvent: BeforeInstallPromptEvent | null = null;
let installedByPrompt = false;
const listeners = new Set<() => void>();

function emit(): void {
  for (const fn of listeners) fn();
}

export function onInstallStateChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function canPromptInstall(): boolean {
  return !!installEvent;
}

export function isStandalone(): boolean {
  return (
    window.matchMedia?.('(display-mode: standalone)').matches === true ||
    // iOS Safari
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

/** True after the browser confirms an install or when this page is the app. */
export function isAppInstalled(): boolean {
  return installedByPrompt || isStandalone();
}

export function isIOS(): boolean {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) && !/CriOS|FxiOS/.test(navigator.userAgent);
}

/** Returns true when the browser showed its install prompt. */
export async function promptInstall(): Promise<boolean> {
  if (!installEvent) return false;
  try {
    await installEvent.prompt();
    const choice = await installEvent.userChoice;
    installEvent = null;
    installedByPrompt = choice.outcome === 'accepted';
    emit();
    return choice.outcome === 'accepted';
  } catch {
    return false;
  }
}

let registered = false;

export function registerServiceWorker(): void {
  if (registered || !('serviceWorker' in navigator)) return;
  registered = true;

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installEvent = e as BeforeInstallPromptEvent;
    emit();
  });
  window.addEventListener('appinstalled', () => {
    installEvent = null;
    installedByPrompt = true;
    emit();
  });

  // Registering after load keeps the first paint fast.
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      /* offline support is a bonus, never a requirement */
    });
  });
}
