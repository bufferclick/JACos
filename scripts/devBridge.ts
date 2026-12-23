import type { Plugin, Connect } from 'vite';

/** Structural view of Vite's bundled Connect request (no @types/node here). */
interface NodeishRequest {
  url?: string;
  headers: Record<string, string | string[] | undefined>;
}

/**
 * Dev-only stand-in for the Cloudflare Pages Function in `functions/api/sc`.
 *
 * `npm run dev` has no edge runtime, so without this the app boots with no
 * bridge and falls back to public CORS proxies — slow, rate-limited and the
 * usual reason "it works deployed but not locally". This plugin implements the
 * same contract: `/api/sc?path=/tracks/1` → api-v2 JSON.
 */

const API = 'https://api-v2.soundcloud.com';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

interface CacheEntry {
  status: number;
  body: string;
  expires: number;
}

const cache = new Map<string, CacheEntry>();
let clientId: { id: string; expires: number } | null = null;
let scraping: Promise<string> | null = null;

const HEADERS = {
  'user-agent': UA,
  accept: 'application/json, text/plain, */*',
  'accept-language': 'en-US,en;q=0.9',
  referer: 'https://soundcloud.com/',
  origin: 'https://soundcloud.com',
};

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

async function scrapeClientId(): Promise<string> {
  const html = await fetch('https://soundcloud.com/', { headers: { ...HEADERS, accept: 'text/html' } }).then((r) => r.text());
  const inline = findClientId(html);
  if (inline) return inline;

  const scripts = new Set<string>();
  for (const m of html.matchAll(/<script[^>]+src="(https:\/\/a-v2\.sndcdn\.com\/[^"]+\.js[^"]*)"[^>]*>/g)) scripts.add(m[1]);
  for (const m of html.matchAll(/https:\/\/a-v2\.sndcdn\.com\/[^"'\s]+\.js[^"'\s]*/g)) scripts.add(m[0]);

  for (const src of [...scripts].reverse().slice(0, 20)) {
    try {
      const js = await fetch(src, { headers: { ...HEADERS, accept: '*/*' } }).then((r) => r.text());
      const id = findClientId(js);
      if (id) return id;
    } catch {
      /* next bundle */
    }
  }
  throw new Error('Could not obtain a SoundCloud client_id');
}

async function getClientId(force: boolean): Promise<string> {
  if (!force && clientId && clientId.expires > Date.now()) return clientId.id;
  if (!force && scraping) return scraping;
  scraping = scrapeClientId()
    .then((id) => {
      clientId = { id, expires: Date.now() + 6 * 60_000 };
      scraping = null;
      return id;
    })
    .catch((err: Error) => {
      scraping = null;
      throw err;
    });
  return scraping;
}

async function bridge(url: URL): Promise<CacheEntry> {
  const path = url.searchParams.get('path') ?? '';

  if (url.searchParams.get('probe') === '1' && !path) {
    try {
      const id = await getClientId(url.searchParams.get('fresh') === '1');
      return {
        status: 200,
        body: JSON.stringify({ bridge: 'jacos-dev', ok: true, clientIdSource: 'scrape', clientIdHint: `${id.slice(0, 4)}…` }),
        expires: 0,
      };
    } catch (err) {
      return { status: 200, body: JSON.stringify({ bridge: 'jacos-dev', ok: false, message: (err as Error).message }), expires: 0 };
    }
  }

  const noCache = url.searchParams.get('nocache') === '1';
  const overrideClientId = url.searchParams.get('client_id');
  url.searchParams.delete('path');
  url.searchParams.delete('nocache');
  url.searchParams.delete('client_id');

  let target: string;
  if (/^https:\/\/api-v2\.soundcloud\.com\//i.test(path)) target = path;
  else if (/^\/?[A-Za-z0-9/_-][A-Za-z0-9/_.-]*$/.test(path) && path.replace(/^\/+/, '').length > 0) {
    target = `${API}/${path.replace(/^\/+/, '')}`;
  } else {
    return { status: 400, body: '{"message":"Invalid path"}', expires: 0 };
  }

  const params = new URLSearchParams(url.searchParams);
  const key = `${target}?${params.toString()}${overrideClientId ? `#${overrideClientId}` : ''}`;
  const hit = cache.get(key);
  if (!noCache && hit && hit.expires > Date.now()) return hit;

  for (let attempt = 0; attempt < 3; attempt++) {
    const id = overrideClientId ?? await getClientId(attempt > 0);
    const to = new URL(target);
    for (const [k, v] of params) to.searchParams.set(k, v);
    to.searchParams.set('client_id', id);

    let res: Response;
    try {
      res = await fetch(to.toString(), { headers: HEADERS });
    } catch (err) {
      return { status: 502, body: JSON.stringify({ message: `fetch failed: ${(err as Error).message}` }), expires: 0 };
    }
    const body = await res.text();
    if (res.ok) {
      const entry: CacheEntry = { status: res.status, body, expires: Date.now() + 10 * 60_000 };
      if (!noCache) cache.set(key, entry);
      return entry;
    }
    if (!overrideClientId && [401, 403, 429].includes(res.status) && attempt < 2) {
      clientId = null;
      continue;
    }
    return { status: res.status, body: body || JSON.stringify({ message: `SoundCloud answered HTTP ${res.status}` }), expires: 0 };
  }
  return { status: 502, body: '{"message":"SoundCloud kept rejecting the request"}', expires: 0 };
}

export function soundcloudDevBridge(): Plugin {
  const handler: Connect.NextHandleFunction = (req, res, next) => {
    const nodeReq = req as unknown as NodeishRequest;
    const host = (nodeReq.headers.host as string | undefined) ?? 'localhost';
    const url = new URL(nodeReq.url ?? '/', `http://${host}`);
    if (url.pathname !== '/api/sc') {
      next();
      return;
    }
    void bridge(url)
      .then((entry) => {
        res.statusCode = entry.status;
        res.setHeader('content-type', 'application/json; charset=utf-8');
        res.setHeader('cache-control', 'no-store');
        res.end(entry.body);
      })
      .catch((err: Error) => {
        res.statusCode = 502;
        res.setHeader('content-type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ message: `Dev bridge failed: ${err.message}` }));
      });
  };

  return {
    name: 'jacos-soundcloud-dev-bridge',
    configureServer(server) {
      server.middlewares.use(handler);
    },
    configurePreviewServer(server) {
      server.middlewares.use(handler);
    },
  };
}
