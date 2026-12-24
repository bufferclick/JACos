import { Capacitor } from '@capacitor/core';

/** True in the wrapped Capacitor Android app, false in an ordinary browser tab. */
export function isCapacitorNative(): boolean {
  return Capacitor.isNativePlatform();
}

/** True for Android browsers, allowing the install CTA to prefer the native APK. */
export function isAndroidDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  return nav.userAgentData?.platform === 'Android' || /Android/i.test(nav.userAgent);
}
