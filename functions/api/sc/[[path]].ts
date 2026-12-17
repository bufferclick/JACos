/**
 * Cloudflare Pages Function — server-side bridge to SoundCloud's api-v2.
 *
 * Browsers can't call SoundCloud directly (CORS) and can't scrape the web
 * player's client_id. Pages Functions run on Cloudflare's edge, so there's
 * no CORS and we can present a browser User-Agent like soundcloud.com's own
 * web client does. The SPA calls `/api/sc?path=/resolve&url=…` and gets the
 * upstream JSON back. Zero configuration; no client_id settings needed.
 *
 * Optional env var: SOUNDCLOUD_CLIENT_ID — skip scraping entirely.
 * (In-memory cache lives per isolate, exactly like the Next.js version did.)
 *
 * Reliability rules learned the hard way:
 *  - a 401/403 is *never* cached: SoundCloud rotates the client_id and a
 *    cached rejection used to poison every request for ten minutes, which is
 *    what made "search works, everything else errors" until a refresh.
 *  - every request carries a `Referer`/`Origin` of soundcloud.com; api-v2
 *    rejects plenty of otherwise-valid calls without them.
 *  - client_id is re-scraped on 401/403 *and* 429/5xx and the request is
 *    retried, because the edge isolate often holds a stale id.
 *  - `?probe=1` answers immediately with bridge health, so the SPA can tell
 *    "the bridge is not deployed here" from "SoundCloud is having a moment".
 */

interface Env {
  SOUNDCLOUD_CLIENT_ID?: string;
}

interface PagesEventContext<E> {
  request: Request;
  env: E;
}

const API = 'https://api-v2.soundcloud.com';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const MAX_ENTRIES = 400;
const MIN = 60_000;
type Entry = { status: number; body: string; expires: number; contentType?: string };

interface ScState {
  cache: Map<string, Entry>;
  inflight: Map<string, Promise<Entry>>;
  clientId?: { id: string; expires: number } | undefined;
}

const store = globalThis as unknown as { __jacosSc?: ScState };
const state: ScState = (store.__jacosSc ??= { cache: new Map(), inflight: new Map() });
let clientIdInflight: Promise<string> | null = null;

function cacheGet(key: string): Entry | null {
  const e = state.cache.get(key);
  return e && e.expires > Date.now() ? e : null;
}
function cacheSet(key: string, entry: Entry): void {
  if (state.cache.size >= MAX_ENTRIES) {
    const oldest = state.cache.keys().next().value;
    if (oldest !== undefined) state.cache.delete(oldest);
  }
  state.cache.set(key, entry);
}
const jsonHeaders = (extra: Record<string, string> = {}) => ({
  'content-type': 'application/json; charset=utf-8',
  // The desktop app bundles the UI on tauri://localhost, but this public bridge
  // remains hosted on Pages. It has no cookies or user secrets, so wildcard CORS
  // safely lets the Tauri WebView call the same read-only API as the website.
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, OPTIONS',
  'access-control-allow-headers': 'accept, content-type',
  // Never let a CDN or the browser cache an api-v2 answer: signed stream URLs
  // and client_id rejections both go stale, and a cached 403 is a dead player.
  'cache-control': 'no-store',
  ...extra,
});

/** Headers SoundCloud's own web client sends. */
const scHeaders = (extra: Record<string, string> = {}) => ({
  'user-agent': UA,
  accept: 'application/json, text/plain, */*',
  'accept-language': 'en-US,en;q=0.9',
  referer: 'https://soundcloud.com/',
  origin: 'https://soundcloud.com',
  ...extra,
});

/** Pull a 32-char client_id out of a JS/HTML blob. */
function findClientId(text: string): string | null {
  const patterns = [
    /[?&,{ ]client_id[:=]"?([a-zA-Z0-9]{32})"?,?/,
    /client_id["']?\s*[:=]\s*["']([0-9a-zA-Z]{32})["']/,
    /clientId["']?\s*[:=]\s*["']([0-9a-zA-Z]{32})["']/,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (m) return m[1];
  }
  return null;
}

/** Collapse whitespace so the regexes above also match minified JSON. */
function compact(text: string): string {
  return text.length > 4_000_000 ? text.slice(0, 4_000_000) : text;
}

async function scrapeClientId(): Promise<string> {
  const pages = ['https://soundcloud.com/', 'https://soundcloud.com/discover', 'https://soundcloud.com/charts/top'];
  let lastError: Error = new Error('Could not obtain a SoundCloud client_id');

  for (const page of pages) {
    let html: string;
    try {
      const home = await fetch(page, { headers: scHeaders({ accept: 'text/html,application/xhtml+xml' }) });
      if (!home.ok) {
        lastError = new Error(`soundcloud.com responded HTTP ${home.status}`);
        continue;
      }
      html = compact(await home.text());
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      continue;
    }

    // 1. inline in the HTML (hydration payload, inline bootstrap script)
    const inline = findClientId(html);
    if (inline) return inline;

    // 2. inside one of the a-v2.sndcdn.com bundles (tail-first: it tends to
    //    hide in the last ones the page loads)
    const found = new Set<string>();
    for (const m of html.matchAll(/<script[^>]+src="(https:\/\/a-v2\.sndcdn\.com\/[^"]+\.js[^"]*)"[^>]*>/g)) found.add(m[1]);
    for (const m of html.matchAll(/https:\/\/a-v2\.sndcdn\.com\/[^"'\s]+\.js[^"'\s]*/g)) found.add(m[0]);
    for (const m of html.matchAll(/https:\/\/[a-z0-9-]+\.sndcdn\.com\/assets\/[^"'\s]+\.js/g)) found.add(m[0]);

    for (const src of [...found].reverse().slice(0, 24)) {
      try {
        const res = await fetch(src, { headers: scHeaders({ accept: '*/*' }) });
        if (!res.ok) continue;
        const id = findClientId(compact(await res.text()));
        if (id) return id;
      } catch {
        /* try the next bundle */
      }
    }
  }
  throw lastError;
}

async function getClientId(force: boolean, env?: Env): Promise<string> {
  if (env?.SOUNDCLOUD_CLIENT_ID) return env.SOUNDCLOUD_CLIENT_ID;
  if (!force && state.clientId && state.clientId.expires > Date.now()) return state.clientId.id;
  if (!force && clientIdInflight) return clientIdInflight;

  clientIdInflight = scrapeClientId()
    .then((id) => {
      state.clientId = { id, expires: Date.now() + 6 * MIN };
      clientIdInflight = null;
      return id;
    })
    .catch((err: Error) => {
      clientIdInflight = null;
      throw err;
    });
  return clientIdInflight;
}

/** Forget the current client_id (it was rejected) so the next call re-scrapes. */
function invalidateClientId(): void {
  state.clientId = undefined;
  for (const [key, entry] of state.cache) {
    if (entry.status === 401 || entry.status === 403) state.cache.delete(key);
  }
}

/** Status codes that mean "the client_id is stale, try a fresh one". */
const STALE_ID_STATUS = new Set([401, 403, 429]);
/** Status codes that mean "upstream hiccup, try again with the same id". */
const TRANSIENT_STATUS = new Set([429, 500, 502, 503, 504, 520, 521, 522, 524]);

async function scFetch(
  target: string,
  params: URLSearchParams,
  env?: Env,
): Promise<{ status: number; body: string }> {
  // Three attempts: stale client_id → fresh client_id → one polite retry.
  for (let attempt = 0; attempt < 3; attempt++) {
    let clientId: string;
    try {
      clientId = await getClientId(attempt > 0, env);
    } catch (err) {
      return {
        status: 502,
        body: JSON.stringify({ message: `JACos bridge could not get a client_id: ${(err as Error).message ?? err}` }),
      };
    }

    const url = new URL(target);
    for (const [k, v] of params) url.searchParams.set(k, v);
    url.searchParams.set('client_id', clientId);

    let res: Response;
    try {
      res = await fetch(url.toString(), { headers: scHeaders() });
    } catch (err) {
      return { status: 502, body: JSON.stringify({ message: `SoundCloud fetch failed: ${(err as Error).message ?? err}` }) };
    }

    const body = await res.text();
    if (res.ok) return { status: res.status, body };

    if (res.status === 404) {
      return { status: 404, body: body || '{"message":"Not found"}' };
    }
    if (STALE_ID_STATUS.has(res.status) && attempt < 2) {
      invalidateClientId();
      continue; // re-scrape and retry
    }
    if (TRANSIENT_STATUS.has(res.status) && attempt === 0) {
      await new Promise((r) => setTimeout(r, 250));
      continue;
    }
    return { status: res.status, body: body || JSON.stringify({ message: `SoundCloud answered HTTP ${res.status}` }) };
  }
  return { status: 502, body: '{"message":"SoundCloud kept rejecting the request"}' };
}

export async function onRequestGet(context: PagesEventContext<Env>): Promise<Response> {
  const { request, env } = context;
  const url = new URL(request.url);
  const path = url.searchParams.get('path') ?? '';

  // ---- health probe: the SPA uses this to tell "no bridge" from "bad bridge"
  // ---- diagnostics: run three real upstream calls and report each one.
  //      Turns "it errors sometimes" into a one-tap answer from Settings.
  if (url.searchParams.get('diag') === '1' && !path) {
    const checks: { name: string; ok: boolean; status: number; detail: string }[] = [];
    const run = async (name: string, target: string, params: URLSearchParams) => {
      const r = await scFetch(target, params, env);
      let detail = '';
      if (r.status < 200 || r.status >= 300) {
        try {
          detail = (JSON.parse(r.body) as { message?: string }).message ?? '';
        } catch {
          detail = r.body.slice(0, 160);
        }
      }
      checks.push({ name, ok: r.status >= 200 && r.status < 300, status: r.status, detail });
    };
    try {
      await getClientId(true, env);
      await run('search', `${API}/search/tracks`, new URLSearchParams({ q: 'harvey', limit: '1' }));
      await run('resolve user', `${API}/resolve`, new URLSearchParams({ url: 'https://soundcloud.com/soundcloud' }));
      await run('track', `${API}/tracks/1`, new URLSearchParams());
    } catch (err) {
      return new Response(
        JSON.stringify({ bridge: 'jacos', ok: false, message: `client_id failed: ${(err as Error).message ?? err}`, checks }),
        { status: 200, headers: jsonHeaders() },
      );
    }
    return new Response(JSON.stringify({ bridge: 'jacos', ok: checks.every((c) => c.ok), checks }), {
      status: 200,
      headers: jsonHeaders(),
    });
  }

  if (url.searchParams.get('probe') === '1' && !path) {
    try {
      const clientId = await getClientId(url.searchParams.get('fresh') === '1', env);
      return new Response(
        JSON.stringify({
          bridge: 'jacos',
          ok: true,
          clientIdSource: env?.SOUNDCLOUD_CLIENT_ID ? 'env' : 'scraped',
          clientIdHint: clientId.slice(0, 4) + '…',
        }),
        { headers: jsonHeaders() },
      );
    } catch (err) {
      return new Response(
        JSON.stringify({ bridge: 'jacos', ok: false, message: (err as Error).message ?? String(err) }),
        { status: 200, headers: jsonHeaders() },
      );
    }
  }

  url.searchParams.delete('path');
  const noCache = url.searchParams.get('nocache') === '1';
  url.searchParams.delete('nocache');

  // A caller-supplied client_id (Settings → custom client_id) wins over ours.
  const overrideClientId = url.searchParams.get('client_id');
  url.searchParams.delete('client_id');

  let target: string;
  if (/^https:\/\/api-v2\.soundcloud\.com\//i.test(path)) {
    target = path; // absolute api-v2 URL, e.g. stream resolution endpoints
  } else if (/^\/?[A-Za-z0-9/_-][A-Za-z0-9/_.-]*$/.test(path) && path.replace(/^\/+/, '').length > 0) {
    target = `${API}/${path.replace(/^\/+/, '')}`;
  } else {
    return new Response(JSON.stringify({ message: 'Invalid path' }), { status: 400, headers: jsonHeaders() });
  }

  if (noCache || overrideClientId) {
    // Stream URLs must never be replayed from cache; a custom id bypasses ours.
  }
  const ttl = /\/stream\b/.test(target) ? 8 * MIN : 10 * MIN;
  const key = `${target}?${url.searchParams.toString()}${overrideClientId ? `#${overrideClientId}` : ''}`;

  if (!noCache) {
    const hit = cacheGet(key);
    // Only successful answers are replayed — never a rejection.
    if (hit && hit.status >= 200 && hit.status < 300) {
      return new Response(hit.body, { status: hit.status, headers: jsonHeaders() });
    }
  }

  let work = state.inflight.get(key);
  if (!work) {
    work = (async () => {
      try {
        const params = new URLSearchParams(url.searchParams);
        if (overrideClientId) params.set('client_id', overrideClientId);
        const r = overrideClientId
          ? await fetchWithClientId(target, params, overrideClientId)
          : await scFetch(target, params, env);
        // Negative results are not cached: a 403 from a rotated client_id or a
        // track that just became available must not stick around.
        const expires = r.status >= 200 && r.status < 300 ? Date.now() + ttl : Date.now() + 5_000;
        return { ...r, expires };
      } catch (err) {
        return {
          status: 502,
          body: JSON.stringify({ message: `SoundCloud bridge failed: ${(err as Error).message ?? err}` }),
          expires: Date.now() + 5_000,
        };
      }
    })();
    state.inflight.set(key, work);
  }

  try {
    const entry = await work;
    if (entry.status >= 200 && entry.status < 300) cacheSet(key, entry);
    return new Response(entry.body, { status: entry.status, headers: jsonHeaders() });
  } finally {
    state.inflight.delete(key);
  }
}

/** One-shot fetch with a caller-supplied client_id (Settings escape hatch). */
async function fetchWithClientId(
  target: string,
  params: URLSearchParams,
  clientId: string,
): Promise<{ status: number; body: string }> {
  const url = new URL(target);
  for (const [k, v] of params) url.searchParams.set(k, v);
  url.searchParams.set('client_id', clientId);
  try {
    const res = await fetch(url.toString(), { headers: scHeaders() });
    const body = await res.text();
    return { status: res.status, body };
  } catch (err) {
    return { status: 502, body: JSON.stringify({ message: `SoundCloud fetch failed: ${(err as Error).message ?? err}` }) };
  }
}

/** The SPA occasionally preflights (it shouldn't, same-origin) — answer politely. */
export async function onRequestOptions(): Promise<Response> {
  return new Response(null, {
    status: 204,
    headers: {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET, OPTIONS',
      'access-control-allow-headers': 'content-type, accept',
      'access-control-max-age': '86400',
    },
  });
}
