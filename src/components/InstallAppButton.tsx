import { useEffect, useState } from 'react';
import { canPromptInstall, isIOS, isStandalone, onInstallStateChange, promptInstall } from '../lib/pwa';
import { toast } from '../lib/toast';

/**
 * "Download JACos as an app" — the main-menu entry for installing the PWA.
 *
 * Chromium gets the real install prompt. iOS Safari can't be triggered, so it
 * says exactly where the button is ("Share → Add to Home Screen"). Installed
 * already → the row explains that offline playback lives in Settings.
 */
export default function InstallAppButton({ compact = false }: { compact?: boolean }) {
  const [canPrompt, setCanPrompt] = useState(() => canPromptInstall());
  const [installed, setInstalled] = useState(() => isStandalone());

  useEffect(() => onInstallStateChange(() => {
    setCanPrompt(canPromptInstall());
    setInstalled(isStandalone());
  }), []);

  if (installed) return null;

  const onClick = async () => {
    if (canPrompt) {
      const ok = await promptInstall();
      if (ok) toast('JACos is installing — open it from your home screen and your offline tracks are there.');
      else toast('Install cancelled. You can try again from this menu.');
      return;
    }
    if (isIOS()) {
      toast('On iPhone: tap Share (the square with an arrow), then “Add to Home Screen”.', { ttl: 9000 });
      return;
    }
    toast(
      'Your browser does not expose an install prompt. Use its menu → “Install app” / “Add to Home screen”. Chrome and Edge support it.',
      { ttl: 9000 },
    );
  };

  return (
    <button className={compact ? 'rail-new' : 'btn btn-outline btn-sm'} onClick={() => void onClick()}>
      <span aria-hidden="true">⬇</span> {compact ? 'Install app' : 'Download JACos as an app'}
    </button>
  );
}
