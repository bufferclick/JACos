/**
 * SoundCloud api-v2 client.
 *
 * First stop is always the same-origin server bridge (`/api/sc`, a Cloudflare
 * Pages Function). It fetches api-v2 server-side with a browser User-Agent and
 * handles SoundCloud's client_id dance itself, so the browser needs nothing —
 * no settings, no keys, no CORS games.
 *
 * When the bridge isn't there (plain static hosting), every call falls back to
 * a browser route chain (custom proxy → remembered route → direct → public
 * CORS proxies) plus a scraped, verified client_id, remembered per-session.
 * Pages branch previews also retry the stable production bridge if their own
 * isolated preview environment cannot obtain SoundCloud's rotating client_id.
 */

import { isTauri } from '@tauri-apps/api/core';
import { isCapacitorNative } from './platform';
import { readJSON, writeJSON, readString, writeString, removeKey } from './storage';

const API = 'https://api-v2.soundcloud.com';
const PAGES_ORIGIN = 'https://jac-os.pages.dev';
const BRIDGE_ORIGIN = isTauri() || isCapacitorNative() ? PAGES_ORIGIN : '';
const bridgeURL = (path: string): string => `${BRIDGE_ORIGIN}${path}`;
const MIN = 60_000;

/* -------------------------------------------------------------------------- */
/* Types (raw api-v2-ish shapes — only what the UI reads)                     */
/* -------------------------------------------------------------------------- */

export interface SCUser {
  id: number;
  permalink: string;
  permalink_url: string;
  username: string;
  avatar_url: string | null;
  followers_count?: number;
  followings_count?: number;
  track_count?: number;
  playlist_count?: number;
  description?: string | null;
  city?: string | null;
  country?: string | null;
  verified?: boolean;
}

export interface SCTranscoding {
  url: string;
  preset?: string;
  snipped?: boolean;
  format?: { protocol?: string; mime_type?: string };
}

export interface SCTrack {
  id: number;
  title: string;
  duration: number;
  artwork_url: string | null;
  permalink_url?: string;
  permalink?: string;
  created_at?: string;
  playback_count?: number;
  likes_count?: number;
  favoritings_count?: number;
  policy?: string;
  streamable?: boolean;
  genre?: string | null;
  tag_list?: string | null;
  description?: string | null;
  track_authorization?: string;
  user?: SCUser;
  media?: { transcodings?: SCTranscoding[] };
  /** this track is a JACo's upload, not a SoundCloud stream */
  jacos?: boolean;
  jacos_slug?: string;
  jacos_username?: string;
  /** direct, public URL of the uploaded file */
  jacos_audio?: string;
}

export interface SCPlaylist {
  id: number;
  kind?: string;
  title: string;
  artwork_url: string | null;
  permalink_url?: string;
  created_at?: string;
  last_modified?: string;
  track_count: number;
  duration?: number;
  likes_count?: number;
  is_album?: boolean;
  user?: SCUser;
  tracks?: SCTrack[];
}

export interface StreamInfo {
  kind: 'progressive' | 'hls';
  url: string;
}

export type ResolveResult =
  | { kind: 'user'; user: SCUser }
  | { kind: 'playlist'; playlist: SCPlaylist }
  | { kind: 'track'; track: SCTrack };

/* -------------------------------------------------------------------------- */
/* Errors                                                                     */
/* -------------------------------------------------------------------------- */

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export class ClientIdUnavailableError extends Error {
  constructor(message = 'JACos could not obtain a SoundCloud client_id automatically.') {
    super(message);
    this.name = 'ClientIdUnavailableError';
  }
}

/* -------------------------------------------------------------------------- */
/* Small in-memory cache (10 min default, streams 20)                         */
/* -------------------------------------------------------------------------- */

type Entry = { value: unknown; expires: number };
const cache = new Map<string, Entry>();
const MAX_CACHE = 300;

function cached<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return Promise.resolve(hit.value as T);
  return load().then((value) => {
    // never pin a null result (one transient failure must not poison the track)
    if (value === null || value === undefined) return value;
    if (cache.size >= MAX_CACHE) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(key, { value, expires: Date.now() + ttlMs });
    return value;
  });
}

/* -------------------------------------------------------------------------- */
/* Artwork URL helpers                                                        */
/* -------------------------------------------------------------------------- */

function sizeSwap(url: string | null | undefined, size: string): string | null {
  if (!url) return null;
  return url.replace(/-(large|original|crop|badge|small|tiny|t\d+x\d+)\.(jpg|jpeg|png)/i, `-${size}.$2`);
}

export function artwork(url: string | null | undefined, size = 't500x500'): string | null {
  return sizeSwap(url, size);
}

export function avatar(url: string | null | undefined, size = 't120x120'): string | null {
  return sizeSwap(url, size);
}

/* -------------------------------------------------------------------------- */
/* Server bridge                                                              */
/* -------------------------------------------------------------------------- */

/**
 * The bridge can be in three states, and they need different reactions:
 *
 *  - `deployed`  — it answered JSON. Whatever it says (200, 404, a SoundCloud
 *                  error) is the truth; do not fall back to CORS proxies.
 *  - `missing`   — the `/api/sc` route isn't there at all (static hosting):
 *                  the SPA falls back to the browser route chain.
 *  - `flaky`     — deployed but unreachable *right now* (network blip, edge
 *                  5xx, timeout). Retry it shortly; don't burn 5 minutes.
 *
 * The old code treated every failure as `missing` for five minutes, which is
 * why one hiccup turned every page except a cached search into an error until
 * a reload.
 */
type BridgeState = 'unknown' | 'deployed' | 'missing' | 'flaky';

let bridgeState: BridgeState = 'unknown';
let bridgeRetryAt = 0;
let bridgeFailures = 0;
let bridgeOk = false;

/** A bridge answer that already carries a status — passed through untouched. */
export class BridgeResponseError extends ApiError {
  constructor(status: number, message: string, public body: string) {
    super(status, message);
    this.name = 'BridgeResponseError';
  }
}

function isClientIdBridgeFailure(error: unknown): error is BridgeResponseError {
  return error instanceof BridgeResponseError
    && error.status === 502
    && /bridge could not get a client_id/i.test(error.message);
}

function isPagesBranchPreview(): boolean {
  if (typeof window === 'undefined') return false;
  const hostname = window.location.hostname.toLowerCase();
  return hostname.endsWith('.jac-os.pages.dev') && hostname !== 'jac-os.pages.dev';
}

/**
 * Is this answer "the bridge isn't here" or "the bridge hiccuped"?
 *
 * Only a real *route* 404 counts as missing. A 404 that is JSON is the bridge
 * itself reporting a missing SoundCloud track — exactly what happens when a
 * playlist being opened has a deleted track in it. Treating that as "no bridge
 * deployed" is what made a playlist/profile error out once and work after a
 * reload (the second attempt came from a different, non-poisoned call path).
 *
 * HTML is also ambiguous: Cloudflare Pages' SPA fallback is HTML, but so is an
 * edge error page during a cold function start. Probe before believing it.
 */
function looksLikeMissingRoute(res: Response, contentType: string): boolean {
  if (res.status === 405 || res.status === 501) return true;
  if (res.status === 404 && !contentType.includes('json')) return true;
  return false;
}

/** Ask the bridge once, cheaply, whether it exists at all. */
async function bridgeExists(): Promise<boolean> {
  try {
    const res = await fetch(bridgeURL('/api/sc?probe=1'), { headers: { accept: 'application/json' }, cache: 'no-store' });
    const ct = res.headers.get('content-type') ?? '';
    return res.ok && ct.includes('application/json');
  } catch {
    return false;
  }
}

async function bridgeJson<T>(
  pathOrUrl: string,
  params: Record<string, string | number | undefined>,
  origin = BRIDGE_ORIGIN,
): Promise<T> {
  if (bridgeState === 'missing') throw new BridgeUnavailableError('The server bridge is not deployed here.');
  if (bridgeState === 'flaky' && Date.now() < bridgeRetryAt) throw new Error('The server bridge is unreachable right now.');

  const q = new URLSearchParams();
  q.set('path', pathOrUrl);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined) q.set(k, String(v));
  }
  const customClientId = getCustomClientId();
  if (customClientId) q.set('client_id', customClientId);

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15_000);
  let res: Response;
  try {
    res = await fetch(`${origin}/api/sc?${q.toString()}`, {
      headers: { accept: 'application/json' },
      signal: ctrl.signal,
      // never serve a stale bridge answer from the HTTP cache
      cache: 'no-store',
    });
  } catch (err) {
    // Network-level failure: could be missing OR flaky. Probe once, cheaply.
    clearTimeout(timer);
    bridgeFailures += 1;
    bridgeState = 'flaky';
    bridgeRetryAt = Date.now() + Math.min(60_000, 3_000 * 2 ** bridgeFailures);
    throw new BridgeUnavailableError(err instanceof Error ? err.message : String(err));
  } finally {
    clearTimeout(timer);
  }

  const contentType = res.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    // HTML or empty: either no bridge deployed, or an edge hiccup. One probe
    // decides, so a single bad response never poisons the whole session.
    const exists = await bridgeExists();
    if (!exists) {
      bridgeState = 'missing';
      throw new BridgeUnavailableError(`The server bridge is not deployed here (HTTP ${res.status}).`);
    }
    bridgeState = 'flaky';
    bridgeRetryAt = Date.now() + 8_000;
    throw new BridgeUnavailableError(`The server bridge hiccuped (HTTP ${res.status}).`);
  }
  if (looksLikeMissingRoute(res, contentType)) {
    bridgeState = 'missing';
    throw new BridgeUnavailableError(`The server bridge is not deployed here (HTTP ${res.status}).`);
  }

  bridgeOk = true;
  bridgeState = 'deployed';
  bridgeFailures = 0;
  bridgeRetryAt = 0;

  let text: string;
  try {
    text = await res.text();
  } catch (err) {
    throw new BridgeUnavailableError(err instanceof Error ? err.message : String(err));
  }

  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    throw new ApiError(res.status, 'SoundCloud answered with an unreadable response.');
  }

  if (!res.ok) {
    const message =
      (data && typeof data === 'object' && typeof (data as { message?: unknown }).message === 'string'
        ? (data as { message: string }).message
        : `SoundCloud answered HTTP ${res.status}`);
    throw new BridgeResponseError(res.status, message, text);
  }

  return data as T;
}

/** Raised when the bridge itself is unavailable — never a SoundCloud verdict. */
export class BridgeUnavailableError extends Error {
  constructor(message = 'The server bridge is unavailable right now.') {
    super(message);
    this.name = 'BridgeUnavailableError';
  }
}

/* -------------------------------------------------------------------------- */
/* Browser route chain (fallback when the bridge is not deployed)             */
/* -------------------------------------------------------------------------- */

const ROUTE_KEY = 'api_route';
const CLIENT_ID_KEY = 'client_id';
const CLIENT_ID_CACHE = 'client_id_cache';

interface Route {
  key: string;
  wrap: (url: string) => string;
}

const BASE_ROUTES: Route[] = [
  { key: 'corsproxy.io', wrap: (u) => `https://corsproxy.io/?url=${encodeURIComponent(u)}` },
  { key: 'api.cors.lol', wrap: (u) => `https://api.cors.lol/?url=${encodeURIComponent(u)}` },
  { key: 'api.allorigins.win', wrap: (u) => `https://api.allorigins.win/raw?url=${encodeURIComponent(u)}` },
];

function buildRoutes(): Route[] {
  const routes: Route[] = [];
  const custom = getApiProxy();
  if (custom) {
    routes.push({ key: 'custom proxy', wrap: (u) => `${custom}${encodeURIComponent(u)}` });
  }
  if (typeof window !== 'undefined') {
    routes.push({ key: 'direct', wrap: (u) => u });
  }
  const remembered = typeof window !== 'undefined' ? readString(ROUTE_KEY) : null;
  const ordered = remembered ? [...BASE_ROUTES].sort((a, b) => Number(b.key === remembered) - Number(a.key === remembered)) : BASE_ROUTES;
  routes.push(...ordered);
  return routes;
}

function withTimeout(ms: number): { signal: AbortSignal; done: () => void } {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  return { signal: ctrl.signal, done: () => clearTimeout(timer) };
}

async function routedFetch(url: string): Promise<Response> {
  const routes = buildRoutes();
  let lastError: unknown = new ApiError(0, 'No route to SoundCloud succeeded.');
  for (const route of routes) {
    const { signal, done } = withTimeout(12_000);
    try {
      const res = await fetch(route.wrap(url), { signal });
      done();
      if (res.ok || res.status === 401 || res.status === 403 || res.status === 404) {
        if (typeof window !== 'undefined') writeString(ROUTE_KEY, route.key);
        return res;
      }
      lastError = new ApiError(res.status, `Route "${route.key}" answered HTTP ${res.status}.`);
    } catch (err) {
      done();
      lastError = err;
    }
  }
  throw lastError instanceof Error ? lastError : new ApiError(0, String(lastError));
}

/* -------------------------------------------------------------------------- */
/* client_id handling (browser chain only)                                    */
/* -------------------------------------------------------------------------- */

export function getApiProxy(): string {
  return (typeof window === 'undefined' ? null : readString('api_proxy')) ?? '';
}

export function setApiProxy(value: string): void {
  const v = value.trim();
  if (v) writeString('api_proxy', v);
  else removeKey('api_proxy');
  resetBridgeState();
}

export function getCustomClientId(): string | null {
  return typeof window === 'undefined' ? null : readString(CLIENT_ID_KEY);
}

export function setCustomClientId(value: string): void {
  writeString(CLIENT_ID_KEY, value.trim());
  removeKey(CLIENT_ID_CACHE);
}

export function clearCustomClientId(): void {
  removeKey(CLIENT_ID_KEY);
  removeKey(CLIENT_ID_CACHE);
}

export function getClientIdSource(): 'server' | 'custom' | 'cache' | null {
  if (bridgeOk) return 'server';
  if (getCustomClientId()) return 'custom';
  const cachedId = typeof window === 'undefined' ? null : readJSON<{ id: string; expires: number } | null>(CLIENT_ID_CACHE, null);
  if (cachedId && cachedId.expires > Date.now()) return 'cache';
  return null;
}

export function getActiveRouteLabel(): string {
  if (bridgeOk) return 'server bridge (Pages Function)';
  if (typeof window === 'undefined') return 'automatic';
  return readString(ROUTE_KEY) ?? 'automatic (server bridge first)';
}

export function clearActiveRoute(): void {
  removeKey(ROUTE_KEY);
  resetBridgeState();
}

/** Forget everything we believe about the bridge (Settings → Reset connection). */
export function resetBridgeState(): void {
  bridgeState = 'unknown';
  bridgeRetryAt = 0;
  bridgeFailures = 0;
  bridgeOk = false;
  cache.clear();
  fullTrackCache.clear();
  transcodingCache.clear();
}

/** Health probe for Settings: is the bridge deployed, and can it reach SoundCloud? */
export async function probeBridge(fresh = false): Promise<{ deployed: boolean; ok: boolean; message: string }> {
  try {
    const res = await fetch(bridgeURL(`/api/sc?probe=1${fresh ? '&fresh=1' : ''}`), {
      headers: { accept: 'application/json' },
      cache: 'no-store',
    });
    const ct = res.headers.get('content-type') ?? '';
    if (!res.ok || !ct.includes('application/json')) {
      bridgeState = looksLikeMissingRoute(res, ct) ? 'missing' : 'flaky';
      return {
        deployed: bridgeState !== 'missing',
        ok: false,
        message: bridgeState === 'missing' ? 'No bridge on this host — the browser route chain is used.' : `Bridge answered HTTP ${res.status}.`,
      };
    }
    bridgeState = 'deployed';
    const data = (await res.json()) as { ok?: boolean; message?: string; clientIdSource?: string };
    bridgeOk = data?.ok !== false;
    return {
      deployed: true,
      ok: data?.ok !== false,
      message: data?.ok === false
        ? `Bridge is live but SoundCloud is not reachable: ${data?.message ?? 'unknown error'}`
        : `Bridge is live (client_id from ${data?.clientIdSource ?? 'scrape'}).`,
    };
  } catch (err) {
    bridgeState = 'flaky';
    return { deployed: true, ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

/** Run the bridge's own diagnostics (three real upstream calls). */
export async function runBridgeDiagnostics(): Promise<{ ok: boolean; lines: string[] }> {
  try {
    const res = await fetch(bridgeURL('/api/sc?diag=1'), { headers: { accept: 'application/json' }, cache: 'no-store' });
    if (!(res.headers.get('content-type') ?? '').includes('json')) {
      return { ok: false, lines: ['The bridge did not answer diagnostics — it may not be deployed on this host.'] };
    }
    const data = (await res.json()) as {
      ok?: boolean;
      message?: string;
      checks?: { name: string; ok: boolean; status: number; detail: string }[];
    };
    const lines = (data.checks ?? []).map((c) => `${c.ok ? '✓' : '✗'} ${c.name} — HTTP ${c.status}${c.detail ? ` (${c.detail})` : ''}`);
    if (data.message) lines.unshift(data.message);
    return { ok: data.ok === true, lines };
  } catch (err) {
    return { ok: false, lines: [err instanceof Error ? err.message : String(err)] };
  }
}

export function getBridgeState(): BridgeState {
  return bridgeState;
}

async function verifyClientId(id: string): Promise<boolean> {
  const url = `${API}/resolve?url=${encodeURIComponent('https://soundcloud.com/soundcloud')}&client_id=${encodeURIComponent(id)}`;
  try {
    const res = await routedFetch(url);
    return res.status !== 401 && res.status !== 403;
  } catch {
    return false;
  }
}

async function scrapeClientId(): Promise<string> {
  const home = await routedFetch('https://soundcloud.com/');
  const html = await home.text();

  const inline =
    html.match(/[?&,{ ]client_id[:=]"?([a-zA-Z0-9]{32})"?/) ||
    html.match(/client_id["']?\s*[:=]\s*["']([0-9a-zA-Z]{32})["']/);
  if (inline) return inline[1];

  const found = new Set<string>();
  for (const m of html.matchAll(/<script[^>]+src="(https:\/\/a-v2\.sndcdn\.com\/[^"]+\.js[^"]*)"/g)) {
    found.add(m[1]);
  }
  for (const m of html.matchAll(/https:\/\/a-v2\.sndcdn\.com\/[^"'\s]+\.js[^"'\s]*/g)) {
    found.add(m[0]);
  }

  for (const src of [...found].reverse().slice(0, 20)) {
    try {
      const res = await routedFetch(src);
      const js = await res.text();
      const m =
        js.match(/[?&,{ ]client_id[:=]"?([a-zA-Z0-9]{32})"?/) ||
        js.match(/client_id["']?\s*[:=]\s*["']([0-9a-zA-Z]{32})["']/) ||
        js.match(/clientId["']?\s*[:=]\s*["']([0-9a-zA-Z]{32})["']/);
      if (m) return m[1];
    } catch {
      /* try the next bundle */
    }
  }
  throw new ClientIdUnavailableError('Could not detect a SoundCloud client_id.');
}

async function getClientId(force = false): Promise<string> {
  const custom = getCustomClientId();
  if (custom) return custom;
  if (!force) {
    const hit = readJSON<{ id: string; expires: number } | null>(CLIENT_ID_CACHE, null);
    if (hit && hit.expires > Date.now()) return hit.id;
  }
  const id = await scrapeClientId();
  if (!(await verifyClientId(id))) {
    removeKey(CLIENT_ID_CACHE);
    throw new ClientIdUnavailableError('The detected SoundCloud client_id was rejected. Open Settings and paste a fresh one.');
  }
  writeJSON(CLIENT_ID_CACHE, { id, expires: Date.now() + 6 * 60 * MIN });
  return id;
}

export async function detectClientId(_opts: { forceRefresh?: boolean } = {}): Promise<string> {
  try {
    await bridgeJson<unknown>('/resolve', { url: 'https://soundcloud.com/soundcloud' });
    return 'server';
  } catch {
    /* bridge not deployed/reachable — detect for the browser chain */
  }
  return getClientId(_opts.forceRefresh);
}

/* -------------------------------------------------------------------------- */
/* Low-level apiFetch: bridge first, then browser chain                       */
/* -------------------------------------------------------------------------- */

async function toApiError(res: Response): Promise<ApiError> {
  let message = `SoundCloud answered HTTP ${res.status}`;
  try {
    const body = (await res.json()) as { message?: unknown; error_description?: unknown };
    if (typeof body?.message === 'string' && body.message) message = body.message;
    else if (typeof body?.error_description === 'string' && body.error_description) message = body.error_description;
  } catch {
    /* not JSON — keep the generic message */
  }
  return new ApiError(res.status, message);
}

type Params = Record<string, string | number | undefined>;

/** Batch-fetch full tracks by id (used to migrate legacy liked-id storage). */
export async function getTracksByIds(ids: number[]): Promise<SCTrack[]> {
  const out: SCTrack[] = [];
  for (let i = 0; i < ids.length; i += 30) {
    try {
      const res = await apiFetch<any>('/tracks', { ids: ids.slice(i, i + 30).join(',') });
      out.push(...collectionOf(res).map(mapTrack as (t: any) => SCTrack));
    } catch {
      /* skip the batch */
    }
  }
  return out;
}

async function apiFetch<T = unknown>(pathOrUrl: string, params: Params = {}): Promise<T> {
  try {
    return await bridgeJson<T>(pathOrUrl, params);
  } catch (err) {
    let bridgeError = err;
    // Branch previews have separate Pages environments. If that environment
    // cannot scrape SoundCloud's rotating ID, try the stable production bridge
    // before falling back to the browser's route chain.
    if ((isClientIdBridgeFailure(err) || err instanceof BridgeUnavailableError) && isPagesBranchPreview()) {
      try {
        return await bridgeJson<T>(pathOrUrl, params, PAGES_ORIGIN);
      } catch (productionError) {
        bridgeError = productionError;
      }
    }

    // A real API answer (404 track, region block, etc.) is still authoritative.
    // Only ID acquisition failures can recover through another route.
    if (bridgeError instanceof BridgeResponseError) {
      if (!isClientIdBridgeFailure(bridgeError)) throw bridgeError;
    } else if (!(bridgeError instanceof BridgeUnavailableError)) {
      throw bridgeError;
    }
  }

  const id = await getClientId();
  const base = /^https?:\/\//i.test(pathOrUrl) ? pathOrUrl : `${API}${pathOrUrl.startsWith('/') ? '' : '/'}${pathOrUrl}`;
  const url = new URL(base);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined) url.searchParams.set(k, String(v));
  }
  url.searchParams.set('client_id', id);

  let res = await routedFetch(url.toString());
  if (res.status === 401 || res.status === 403) {
    removeKey(CLIENT_ID_CACHE);
    const fresh = await getClientId(true);
    url.searchParams.set('client_id', fresh);
    res = await routedFetch(url.toString());
  }
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) removeKey(ROUTE_KEY); // stop remembering a dead route
    throw await toApiError(res);
  }
  try {
    return (await res.json()) as T;
  } catch {
    throw new ApiError(res.status, 'SoundCloud answered with an unreadable response.');
  }
}

/* -------------------------------------------------------------------------- */
/* Track hydration — list/search results arrive without stream formats       */
/* -------------------------------------------------------------------------- */

const fullTrackCache = new Map<number, { track: SCTrack; expires: number }>();

/** Does this object actually carry stream formats? */
export function hasStreamFormats(track: SCTrack | null | undefined): boolean {
  return !!track && (track.media?.transcodings?.length ?? 0) > 0;
}

/**
 * Is the `track_authorization` JWT (which signs every CDN URL) still valid?
 * Tracks remembered in likes, playlists or history carry the JWT they were
 * fetched with, and those expire — which is exactly why a song that played
 * fine last week answers 403 today. Unknown/absent tokens count as valid:
 * plenty of tracks stream without one.
 */
function authorizationExpired(auth: string | undefined | null): boolean {
  if (!auth || typeof auth !== 'string') return false;
  const payload = auth.split('.')[1];
  if (!payload) return false;
  try {
    const b64 = payload.replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const claims = JSON.parse(atob(padded)) as { exp?: number };
    const exp = Number(claims?.exp);
    if (!Number.isFinite(exp) || exp <= 0) return false;
    return exp * 1000 <= Date.now() + 60_000;
  } catch {
    return false;
  }
}

/** Formats we can actually use right now (present *and* not expired). */
export function hasUsableStreamFormats(track: SCTrack | null | undefined): boolean {
  return hasStreamFormats(track) && !authorizationExpired(track?.track_authorization);
}

/**
 * `/tracks/{id}` — the complete track object. Search rows and some playlist
 * stubs omit `media.transcodings` (and `track_authorization`), which is what
 * used to make perfectly playable tracks report "no playable stream".
 */
export async function getTrackById(id: number, opts: { fresh?: boolean } = {}): Promise<SCTrack> {
  if (!Number.isFinite(id)) throw new ApiError(0, 'Invalid track id.');
  const hit = fullTrackCache.get(id);
  if (!opts.fresh && hit && hit.expires > Date.now()) return hit.track;

  const raw = await apiFetch<any>(`/tracks/${id}`);
  if (!raw || typeof raw.id !== 'number') throw new ApiError(0, 'SoundCloud returned no track data.');
  const track = mapTrack(raw) as SCTrack;
  if (fullTrackCache.size > 200) fullTrackCache.clear();
  fullTrackCache.set(id, { track, expires: Date.now() + 5 * MIN });
  return track;
}

/** Display fields from the list row, stream fields from the full object. */
function mergeTrack(shallow: SCTrack, full: SCTrack): SCTrack {
  return {
    ...full,
    ...shallow,
    media: full.media,
    track_authorization: full.track_authorization ?? shallow.track_authorization,
    policy: full.policy ?? shallow.policy,
    streamable: full.streamable ?? shallow.streamable,
    duration: shallow.duration || full.duration,
    artwork_url: shallow.artwork_url ?? full.artwork_url,
    user: shallow.user ?? full.user,
  };
}

/**
 * Fill in a track's missing stream data before playback gives up on it:
 * full track by id first, then `/resolve` on its permalink as a second opinion.
 * Returns the original object unchanged when there is genuinely nothing to play.
 */
export async function hydrateTrack(track: SCTrack, opts: { force?: boolean } = {}): Promise<SCTrack> {
  if (!track || typeof track.id !== 'number') return track;
  const force = opts.force === true;
  // The short-circuit used to trust stored transcodings blindly. They are signed
  // URLs that expire, so "has formats" is not the same as "can be played": an
  // expired token now counts as missing data and the track is re-fetched.
  if (!force && (hasUsableStreamFormats(track) || track.streamable === false || track.policy === 'BLOCK')) return track;

  try {
    const full = await getTrackById(track.id, { fresh: force });
    if (hasStreamFormats(full) || full.streamable === false || full.policy === 'BLOCK') {
      return mergeTrack(track, full);
    }
  } catch {
    /* fall through to the permalink route */
  }

  if (track.permalink_url) {
    try {
      const resolved = await resolveUrl(track.permalink_url);
      if (resolved.kind === 'track' && (hasStreamFormats(resolved.track) || resolved.track.streamable === false)) {
        return mergeTrack(track, resolved.track);
      }
    } catch {
      /* nothing else to try */
    }
  }
  return track;
}

/* -------------------------------------------------------------------------- */
/* Mapping (raw api-v2 passes through — the UI reads api-v2 field names)      */
/* -------------------------------------------------------------------------- */

const mapUser = (u: unknown): SCUser => u as SCUser;
const mapTrack = (t: unknown): SCTrack => t as SCTrack;
const mapPlaylist = (p: SCPlaylist): SCPlaylist => p;

export async function resolveUrl(url: string): Promise<ResolveResult> {
  const raw = await cached<any>(`resolve:${url.toLowerCase()}`, 10 * MIN, () => apiFetch<any>('/resolve', { url }));
  if (raw?.kind === 'user') return { kind: 'user', user: mapUser(raw) };
  if (raw?.kind === 'playlist') return { kind: 'playlist', playlist: mapPlaylist(raw) };
  if (raw?.kind === 'track') return { kind: 'track', track: mapTrack(raw) };
  throw new Error('Could not resolve that URL.');
}

export async function getUser(permalink: string): Promise<SCUser> {
  const raw = await cached<any>(`user:${permalink.toLowerCase()}`, 10 * MIN, () =>
    apiFetch<any>('/resolve', { url: `https://soundcloud.com/${encodeURIComponent(permalink)}` }),
  );
  if (raw?.kind !== 'user') throw new Error('Profile not found.');
  return mapUser(raw);
}

function collectionOf(raw: any): any[] {
  if (Array.isArray(raw)) return raw;
  if (Array.isArray(raw?.collection)) return raw.collection;
  return [];
}

/** Follow `next_href` pages (linked_partitioning) so small page sizes don't truncate results. */
async function apiFetchAll(path: string, params: Params, maxPages = 3): Promise<any[]> {
  const items: any[] = [];
  let url: string | null = path;
  let query: Params = params;
  for (let page = 0; page < maxPages && url; page++) {
    const raw: any = await apiFetch<any>(url, query);
    items.push(...collectionOf(raw));
    url = typeof raw?.next_href === 'string' && raw.next_href ? raw.next_href : null;
    query = {}; // next_href carries its own cursor params
  }
  return items;
}

export async function getUserPlaylists(userId: number): Promise<SCPlaylist[]> {
  const items = await cached<any[]>(`user-playlists:${userId}`, 10 * MIN, () =>
    apiFetchAll(`/users/${userId}/playlists`, { limit: 100, linked_partitioning: 1 }),
  );
  return items.map(mapPlaylist as (p: any) => SCPlaylist);
}

export async function getUserTracks(userId: number): Promise<SCTrack[]> {
  const items = await cached<any[]>(`user-tracks:${userId}`, 10 * MIN, () =>
    apiFetchAll(`/users/${userId}/tracks`, { limit: 100, linked_partitioning: 1 }),
  );
  return items.map(mapTrack as (t: any) => SCTrack);
}

/* -------------------------------------------------------------------------- */
/* Search — mirrors soundcloud.com's Tracks / Playlists / People sections     */
/* -------------------------------------------------------------------------- */

export type SearchType = 'tracks' | 'playlists' | 'users';
export interface SearchResult<T> {
  items: T[];
  /** true when SoundCloud reports more results (next_href present) */
  hasMore: boolean;
}

async function apiSearch(type: SearchType, q: string, offset: number): Promise<any> {
  try {
    return await apiFetch<any>(`/search/${type}`, { q, limit: 30, offset, linked_partitioning: 1 });
  } catch (err) {
    if (err instanceof ApiError && (err.status === 404 || err.status === 400)) {
      // older route shape
      return apiFetch<any>('/search', { q, type, limit: 30, offset, linked_partitioning: 1 });
    }
    throw err;
  }
}

export async function searchTracks(q: string, offset = 0): Promise<SearchResult<SCTrack>> {
  const raw = await apiSearch('tracks', q, offset);
  return { items: collectionOf(raw).map(mapTrack as (t: any) => SCTrack), hasMore: typeof raw?.next_href === 'string' };
}

export async function searchPlaylists(q: string, offset = 0): Promise<SearchResult<SCPlaylist>> {
  const raw = await apiSearch('playlists', q, offset);
  return { items: collectionOf(raw).map(mapPlaylist as (p: any) => SCPlaylist), hasMore: typeof raw?.next_href === 'string' };
}

export async function searchUsers(q: string, offset = 0): Promise<SearchResult<SCUser>> {
  const raw = await apiSearch('users', q, offset);
  return { items: collectionOf(raw).map(mapUser as (u: any) => SCUser), hasMore: typeof raw?.next_href === 'string' };
}

export async function getPlaylist(id: number): Promise<SCPlaylist> {
  return cached(`playlist:${id}`, 10 * MIN, async () => {
    const raw = await apiFetch<any>(`/playlists/${id}`);
    if (!raw || raw.kind !== 'playlist') throw new Error('Playlist not found.');
    const rawTracks: unknown[] = Array.isArray(raw.tracks) ? raw.tracks : [];
    // SoundCloud playlists list tracks as either bare ids OR stub objects
    // ({id, permalink, ...} with no duration/media). Anything missing the
    // fields we need gets batch-hydrated via /tracks?ids= (chunks of 30).
    const byId = new Map<number, any>();
    const needIds: number[] = [];
    for (const t of rawTracks) {
      if (typeof t === 'number' && Number.isFinite(t)) {
        needIds.push(t);
        continue;
      }
      if (t && typeof t === 'object' && typeof (t as any).id === 'number') {
        const trk = t as any;
        byId.set(trk.id, trk);
        if (typeof trk.duration !== 'number' || !trk.media) needIds.push(trk.id);
      }
    }
    const uniqueIds = [...new Set(needIds)];
    for (let i = 0; i < uniqueIds.length; i += 30) {
      const batch = uniqueIds.slice(i, i + 30);
      try {
        const res = await apiFetch<any>('/tracks', { ids: batch.join(',') });
        for (const t of collectionOf(res)) {
          if (t && typeof t.id === 'number') byId.set(t.id, t);
        }
      } catch {
        // A 404 from /tracks?ids= usually means ONE deleted track in the batch.
        // Retry individually so the rest of the playlist still loads.
        for (const id of batch) {
          try {
            const one = await apiFetch<any>(`/tracks/${id}`);
            if (one && typeof one.id === 'number') byId.set(one.id, one);
          } catch {
            /* genuinely gone — it will be filtered out below */
          }
        }
      }
    }
    const tracks = rawTracks
      .map((t) => {
        const id = typeof t === 'number' ? t : (t as any)?.id;
        return typeof id === 'number' ? byId.get(id) : undefined;
      })
      .filter((t): t is SCTrack => !!t && typeof (t as SCTrack).duration === 'number');
    return mapPlaylist({ ...raw, tracks } as SCPlaylist);
  });
}

/* -------------------------------------------------------------------------- */
/* Stream resolution — short-lived signed CDN URL, never proxied through us   */
/* -------------------------------------------------------------------------- */

function rankTranscoding(t: SCTranscoding): number {
  const proto = t.format?.protocol;
  const mime: string = t.format?.mime_type ?? '';
  const preset: string = t.preset ?? '';
  if (t.snipped) return 99;
  if (proto === 'progressive' && mime.includes('mpeg')) return 0;
  if (proto === 'hls' && preset === 'aac_160k') return 1;
  if (proto === 'hls' && preset.startsWith('mp3')) return 2;
  if (proto === 'hls' && preset === 'aac_96k') return 3;
  if (proto === 'hls' && mime.includes('mpegurl')) return 4;
  if (proto === 'progressive') return 5;
  return 50; // opus and friends — not universally playable
}

/**
 * One playable route to a track's audio. A track usually offers several
 * (`progressive` MP3 + a handful of HLS presets), and any of them can be
 * region-locked or broken at any given moment — so the player walks this
 * list in order instead of betting everything on one URL.
 */
export interface StreamCandidate {
  /** stable id used to remember "this one worked" — e.g. `hls:aac_160k` */
  key: string;
  label: string;
  kind: 'hls' | 'progressive';
  preset: string;
  /** Resolve the short-lived signed URL for exactly this transcoding. */
  resolve: () => Promise<StreamInfo>;
}

const transcodingCache = new Map<string, { url: string; expires: number }>();

async function resolveTranscoding(t: SCTranscoding, track: SCTrack): Promise<StreamInfo> {
  const kind: 'hls' | 'progressive' = t.format?.protocol === 'hls' ? 'hls' : 'progressive';
  const hit = transcodingCache.get(t.url);
  if (hit && hit.expires > Date.now()) return { kind, url: hit.url };

  const res = await apiFetch<{ url?: string }>(
    t.url,
    track.track_authorization ? { track_authorization: track.track_authorization } : {},
  );
  if (!res?.url) throw new ApiError(0, 'SoundCloud returned no stream URL for that format.');
  if (transcodingCache.size > 200) transcodingCache.clear();
  transcodingCache.set(t.url, { url: res.url, expires: Date.now() + 20 * MIN });
  return { kind, url: res.url };
}

const PROTOCOL_LABEL: Record<string, string> = { hls: 'HLS', progressive: 'progressive' };

/**
 * Every usable transcoding for a track, best first. Resolution is lazy: each
 * candidate only hits api-v2 when the player actually tries it.
 */
export function getStreamCandidates(track: SCTrack): StreamCandidate[] {
  if (!track || typeof track.id !== 'number') return [];
  const transcodings = track.media?.transcodings ?? [];
  const playable = track.streamable !== false && track.policy !== 'BLOCK' && transcodings.length > 0;
  if (!playable) return [];

  const ranked = transcodings
    .map((t, i) => ({ t, i, r: rankTranscoding(t) }))
    .filter(({ r }) => r < 50)
    .sort((a, b) => a.r - b.r);

  const repeats = new Map<string, number>();
  return ranked.map(({ t, i }) => {
    const kind: 'hls' | 'progressive' = t.format?.protocol === 'hls' ? 'hls' : 'progressive';
    const preset = t.preset ?? (kind === 'progressive' ? 'mp3' : `alt${i}`);
    let key = `${kind}:${preset}`;
    const seen = (repeats.get(key) ?? 0) + 1;
    repeats.set(key, seen);
    if (seen > 1) key = `${key}#${seen}`;
    return {
      key,
      label: `SoundCloud ${PROTOCOL_LABEL[kind] ?? kind} (${preset})`,
      kind,
      preset,
      resolve: () => resolveTranscoding(t, track),
    };
  });
}

/** Best single stream URL — kept for callers that don't need the fallback chain. */
export async function getStreamUrl(track: SCTrack): Promise<StreamInfo | null> {
  const candidates = getStreamCandidates(track);
  if (candidates.length === 0) return null;

  return cached(`stream:${track.id}`, 20 * MIN, async () => {
    for (const candidate of candidates) {
      try {
        return await candidate.resolve();
      } catch {
        /* try the next transcoding */
      }
    }
    return null;
  });
}
