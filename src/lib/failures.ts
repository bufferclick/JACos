/**
 * One place that turns whatever went wrong into words a listener understands,
 * plus the one button that actually helps. Every page used to invent its own
 * message, which is how "HTTP 403" ended up in the UI.
 */

import { ApiError, BridgeUnavailableError, ClientIdUnavailableError } from './soundcloud';
import { getMirrorUrl } from './mirrors';

export interface FriendlyFailure {
  title: string;
  message: string;
  /** what the primary button should say and do */
  retryLabel: string;
  /** show a Settings shortcut (connection problems only) */
  showSettings: boolean;
  /** soundcloud.com link to open by hand */
  externalLabel: string;
}

export function describeFailure(err: unknown, context: { what: string; permalink?: string; url?: string }): FriendlyFailure {
  const what = context.what;
  const external = context.url ?? (context.permalink ? `https://soundcloud.com/${context.permalink}` : undefined);

  if (err instanceof ClientIdUnavailableError) {
    return {
      title: `Couldn't reach SoundCloud`,
      message: `JACos couldn't get a SoundCloud connection on this device. Settings → Test connection fixes it in one tap, or open this ${what} on soundcloud.com.`,
      retryLabel: 'Try again',
      showSettings: true,
      externalLabel: 'Open on soundcloud.com',
    };
  }

  if (err instanceof BridgeUnavailableError) {
    return {
      title: `Connection hiccup`,
      message: `The SoundCloud connection dropped while loading this ${what}. Nothing is broken — try again; JACos will re-route automatically.`,
      retryLabel: 'Try again',
      showSettings: false,
      externalLabel: 'Open on soundcloud.com',
    };
  }

  if (err instanceof ApiError) {
    if (err.status === 404) {
      return {
        title: `Not found`,
        message: `SoundCloud says this ${what} doesn't exist (or was deleted). Double-check the link — it may have been renamed.`,
        retryLabel: 'Try again',
        showSettings: false,
        externalLabel: 'Search soundcloud.com',
      };
    }
    if (err.status === 401 || err.status === 403) {
      const mirror = getMirrorUrl();
      return {
        title: `Blocked by SoundCloud`,
        message: mirror
          ? `SoundCloud refused this ${what} — even the configured mirror couldn't get it. It may be private or taken down.`
          : `SoundCloud refused this ${what} (private, region-locked, or an expired session). Settings → Reset connection fixes the session case; Settings → Mirror audio can fetch blocked tracks.`,
        retryLabel: 'Try again',
        showSettings: true,
        externalLabel: 'Open on soundcloud.com',
      };
    }
    if (err.status === 429) {
      return {
        title: `Slow down a moment`,
        message: `SoundCloud is rate-limiting JACos right now. Give it a few seconds and try again — nothing is lost.`,
        retryLabel: 'Try again',
        showSettings: false,
        externalLabel: 'Open on soundcloud.com',
      };
    }
    if (err.status === 0) {
      return {
        title: `Couldn't load this ${what}`,
        message: err.message || `SoundCloud returned nothing usable. Try again — it's usually a one-off.`,
        retryLabel: 'Try again',
        showSettings: false,
        externalLabel: 'Open on soundcloud.com',
      };
    }
    if (err.status >= 500) {
      return {
        title: `SoundCloud is having a moment`,
        message: `SoundCloud answered HTTP ${err.status}. That's on their side — try again in a few seconds.`,
        retryLabel: 'Try again',
        showSettings: false,
        externalLabel: 'Open on soundcloud.com',
      };
    }
  }

  const message = err instanceof Error && err.message ? err.message : `Something went wrong while loading this ${what}.`;
  return {
    title: `Couldn't load this ${what}`,
    message: message.replace(/\s*HTTP\s+\d{3}\.?/g, '').trim() || message,
    retryLabel: 'Try again',
    showSettings: false,
    externalLabel: 'Open on soundcloud.com',
  };
}
