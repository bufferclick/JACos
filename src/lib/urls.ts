import { isTauri } from '@tauri-apps/api/core';
import { isCapacitorNative } from './platform';

const PUBLISHED_ORIGIN = 'https://jac-os.pages.dev';

/** Public links copied from the desktop shell must open on the hosted website. */
export function publicOrigin(): string {
  return isTauri() || isCapacitorNative() ? PUBLISHED_ORIGIN : window.location.origin;
}

export function publicUrl(path: string): string {
  return new URL(path.startsWith('/') ? path : `/${path}`, `${publicOrigin()}/`).toString();
}
