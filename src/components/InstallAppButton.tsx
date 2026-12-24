import { useEffect, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import {
  canPromptInstall,
  isAppInstalled,
  isIOS,
  onInstallStateChange,
  promptInstall,
} from '../lib/pwa';
import { toast } from '../lib/toast';
import { isAndroidDevice, isCapacitorNative } from '../lib/platform';

const WINDOWS_SETUP_URL = 'https://github.com/bufferclick/JACos/releases/latest/download/jacossetup.exe';
const ANDROID_APK_URL = 'https://github.com/bufferclick/JACos/releases/latest/download/JACos-android.apk';

function isWindowsDevice(): boolean {
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform = nav.userAgentData?.platform || nav.platform || '';
  return /^win/i.test(platform) || /\bWindows(?: NT)?\b/i.test(nav.userAgent);
}

function isChromeOSDevice(): boolean {
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform = nav.userAgentData?.platform || nav.platform || '';
  return /CrOS/i.test(nav.userAgent) || /Chrome\s?OS/i.test(platform);
}

function showInstallInstructions(): void {
  if (isIOS()) {
    toast('To install JACos, tap Share in Safari, then choose “Add to Home Screen”.', { ttl: 9_000 });
  } else if (isChromeOSDevice()) {
    toast('In Chrome, open ⋮ → Cast, save, and share → Install page as app. If that is missing, choose Create shortcut and enable “Open as window”.', { ttl: 11_000 });
  } else {
    toast('Open your browser menu and choose Install JACos, Install app, or Add to Home screen.', { ttl: 9_000 });
  }
}

/** Platform-specific app installation, shared by the rail, library, and phone menu. */
export default function InstallAppButton({ compact = false }: { compact?: boolean }) {
  const [installAvailable, setInstallAvailable] = useState(() => canPromptInstall());
  const [installed, setInstalled] = useState(() => isAppInstalled());

  useEffect(() => {
    const sync = () => {
      setInstallAvailable(canPromptInstall());
      setInstalled(isAppInstalled());
    };
    const off = onInstallStateChange(sync);
    sync();
    return off;
  }, []);

  const runningInNativeApp = isCapacitorNative();
  if (isTauri() || runningInNativeApp || installed) return null;
  const windows = isWindowsDevice();
  const className = `get-app-button${compact ? ' get-app-button--compact' : ''}`;

  if (windows) {
    return (
      <a
        className={className}
        href={WINDOWS_SETUP_URL}
        title="Download the JACos Windows installer"
        aria-label="Get App: download the Windows installer"
      >
        <DownloadIcon />
        <span>Get App</span>
      </a>
    );
  }

  if (isAndroidDevice()) {
    return (
      <a
        className={className}
        href={ANDROID_APK_URL}
        title="Download the JACos Android APK"
        aria-label="Install App: download the JACos Android APK"
      >
        <DownloadIcon />
        <span>Install App</span>
      </a>
    );
  }

  const install = async () => {
    if (!canPromptInstall()) {
      showInstallInstructions();
      return;
    }
    const accepted = await promptInstall();
    if (accepted) toast('JACos installed. Find it in your app launcher.', { ttl: 6_000 });
  };

  return (
    <button
      type="button"
      className={className}
      onClick={() => void install()}
      title={installAvailable ? 'Install JACos as an app' : 'Show browser install instructions'}
      aria-label="Get App: install JACos as a shortcut app"
    >
      <InstallIcon />
      <span>Install App</span>
    </button>
  );
}

function DownloadIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path d="M10 2.5v9m0 0 3.2-3.2M10 11.5 6.8 8.3" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M4 12.7v2.1c0 .9.7 1.7 1.7 1.7h8.6c.9 0 1.7-.7 1.7-1.7v-2.1" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function InstallIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <rect x="3.5" y="2.5" width="13" height="15" rx="2.2" stroke="currentColor" strokeWidth="1.5" />
      <path d="M10 6v6m0 0 2.3-2.3M10 12 7.7 9.7M7.5 15h5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
