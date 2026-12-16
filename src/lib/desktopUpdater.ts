/**
 * Check the signed Tauri release feed once per desktop launch and apply a newer
 * Windows installer automatically. This is deliberately delayed until the
 * local shell has painted, so updater network I/O cannot hold up the first frame.
 */

import { isTauri } from '@tauri-apps/api/core';
import { toast } from './toast';

let started = false;

export function startDesktopUpdater(): void {
  if (!import.meta.env.PROD || !isTauri() || started) return;
  started = true;
  window.setTimeout(() => void checkAndInstall(), 700);
}

async function checkAndInstall(): Promise<void> {
  let closeUpdate: (() => Promise<void>) | undefined;
  try {
    const updater = await import('@tauri-apps/plugin-updater');
    const update = await updater.check({ timeout: 15_000 });
    if (!update) return;
    closeUpdate = () => update.close();

    console.info(`JACos ${update.version} is available; installing it automatically.`);
    toast(`Installing JACos update ${update.version}…`, { ttl: 7_000 });
    // On Windows this verifies the signed NSIS bundle, starts the passive
    // installer, and exits this process. The installer relaunches JACos.
    await update.downloadAndInstall();
  } catch (error) {
    // Network failures should not interrupt playback or make a normal launch
    // look broken; check again on the next launch.
    console.warn('JACos automatic update check/install failed; it will retry next launch.', error);
    await closeUpdate?.().catch(() => undefined);
  }
}
