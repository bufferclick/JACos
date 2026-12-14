/**
 * Third-party audio fallback for tracks SoundCloud itself refuses to serve.
 *
 * Why this exists, honestly:
 *   A *blocked* track has no `stream_url` and no usable transcoding. No client
 *   can invent one — but the audio usually exists elsewhere (the same upload on
 *   YouTube, an artist's Bandcamp, a mirror). That is what the sites that
 *   "somehow" download blocked songs are doing: they resolve the track through
 *   a *second provider* and hand you that file. `youtube.com` itself is not
 *   blocked, so audiovisual providers work.
 *
 * So this is that second provider, with the parts that matter made explicit:
 *   - Nothing is bundled, nothing is scraped from a random site.
 *   - It is **off by default** and needs a provider URL the user chooses to run
 *     (or a public instance they trust). No hidden third-party calls.
 *   - When it succeeds the audio is cached locally and plays offline like any
 *     other track; when it fails the user gets the truth, not a spinner.
 *   - Licensing is on whoever runs it: JACos stays a client.
 *
 * The contract is deliberately tiny — any resolver works:
 *   GET {endpoint}?id=<soundcloud id>&url=<permalink>&q=<artist - title>
 *   → { "url": "https://…/audio.m4a" }  |  { "status": false, "reason": "…" }
 */

import { readString, writeString } from './storage';

const PROVIDER_KEY = 'yt_provider';

/**
 * Optional built-in default. Deliberately empty: nothing third-party is called
 * unless the user pastes a provider in Settings → Blocked tracks.
 */
const BUILTIN_PROVIDER = '';

export function getFallbackProvider(): string {
  const custom = readString(PROVIDER_KEY);
  if (custom && /^https?:\/\//i.test(custom)) return custom.trim();
  return BUILTIN_PROVIDER;
}

export function setFallbackProvider(value: string): void {
  const trimmed = value.trim();
  if (!trimmed) {
    writeString(PROVIDER_KEY, '');
    return;
  }
  writeString(PROVIDER_KEY, trimmed);
}

export function hasFallbackProvider(): boolean {
  return getFallbackProvider().length > 0;
}

export interface FallbackTrack {
  id: number;
  title: string;
  /** uploader name, used to build a good search query */
  username?: string;
  permalink_url?: string;
}

export interface FallbackResult {
  url: string;
}

/** Ask the configured provider for a playable audio URL. Throws with a usable reason. */
export async function resolveFallbackAudio(
  track: FallbackTrack,
  signal?: AbortSignal,
): Promise<FallbackResult> {
  const endpoint = getFallbackProvider();
  if (!endpoint) throw new Error('No fallback provider configured.');

  const url = new URL(endpoint, window.location.origin);
  url.searchParams.set('id', String(track.id));
  if (track.permalink_url) url.searchParams.set('url', track.permalink_url);
  url.searchParams.set('q', [track.username, track.title].filter(Boolean).join(' - '));

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 20_000);
  signal?.addEventListener('abort', () => controller.abort(), { once: true });

  let res: Response;
  try {
    res = await fetch(url.toString(), { signal: controller.signal, headers: { accept: 'application/json' } });
  } catch {
    throw new Error('The fallback provider did not answer.');
  } finally {
    window.clearTimeout(timer);
  }

  if (!res.ok) throw new Error(`The fallback provider answered HTTP ${res.status}.`);

  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new Error('The fallback provider did not answer with JSON.');
  }

  const obj = (body ?? {}) as Record<string, unknown>;
  if (obj.status === false) {
    const reason = typeof obj.reason === 'string' ? obj.reason : '';
    throw new Error(reason || 'The fallback provider could not find that track.');
  }

  const audio =
    (typeof obj.url === 'string' && obj.url) ||
    (typeof obj.audio === 'string' && obj.audio) ||
    (typeof obj.stream_url === 'string' && obj.stream_url) ||
    '';
  if (!/^https?:\/\//i.test(audio)) throw new Error('The fallback provider returned no audio URL.');

  return { url: audio };
}

/** Fetch the audio bytes, for saving to Offline Play. */
export async function downloadFallbackAudio(track: FallbackTrack): Promise<Blob> {
  const { url } = await resolveFallbackAudio(track);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`The audio URL answered HTTP ${res.status}.`);
  const blob = await res.blob();
  if (blob.size === 0) throw new Error('The audio file was empty.');
  return blob;
}
