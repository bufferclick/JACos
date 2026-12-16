/**
 * JACos mirror worker — audio for tracks SoundCloud won't hand to a browser.
 *
 * WHAT IT IS
 *   A ~200-line Cloudflare Worker. It takes a soundcloud.com track URL, asks
 *   SoundCloud for whatever stream it will give *a server* (which is a wider set
 *   than it gives a website), downloads the bytes once, and replies with:
 *
 *     GET /?url=<track url>            → { "url": "<cdn url>", ... }  (JSON)
 *     GET /?url=<track url>&file=1     → the audio itself, Range-friendly
 *     GET /?health=1                   → { ok: true, version }
 *
 *   JACos points at it from Settings → Mirror audio and then treats it as just
 *   another playback source: blocked track → mirror → plays → cached in the
 *   browser, so the second play never asks the worker again.
 *
 * WHY THIS AND NOT A \"FREE DOWNLOADER API\"
 *   There is no free, keyless, long-lived SoundCloud download API. What exists
 *   is either (a) a mirror of api-v2, which hands back the same 403s the browser
 *   already got, or (b) paid scrapers. So the honest free option is to run the
 *   20-line resolver yourself — that's this file. Deploy is free; no account
 *   beyond Cloudflare; no key to rotate.
 *
 * DEPLOY (2 minutes)
 *   1. npm i -g wrangler && wrangler login           (free Cloudflare account)
 *   2. cd infra/mirror-worker && wrangler deploy
 *   3. copy the printed https://jacos-mirror.<you>.workers.dev/?url=
 *      into JACos → Settings → Mirror audio
 *
 * LIMITS / HONESTY
 *   - Hosting someone else's audio is a copyright question, not a technical
 *     one. Keep this personal, keep the cache short (it is), and respect
 *     uploaders. The worker refuses nothing on its own — that's your call.
 *   - Tracks SoundCloud removed outright (no upload, no page) can't be fetched
 *     by anyone; this only rescues tracks that *exist* but aren't streamable to
 *     the web player (Go+, region, disabled off-platform playback).
 */

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const API = 'https://api-v2.soundcloud.com';
const VERSION = '1.0.0';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'range, content-type',
  'access-control-allow-methods': 'GET, OPTIONS',
  'access-control-expose-headers': 'content-length, content-range, accept-ranges, x-jacos-source',
};

const scHeaders = (extra = {}) => ({
  'user-agent': UA,
  accept: 'application/json, text/plain, */*',
  'accept-language': 'en-US,en;q=0.9',
  referer: 'https://soundcloud.com/',
  origin: 'https://soundcloud.com',
  ...extra,
});

/* ------------------------------ client_id ------------------------------ */

let clientId = null; // { id, expires }
let scraping = null;

function findClientId(text) {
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

async function scrapeClientId() {
  const pages = ['https://soundcloud.com/', 'https://soundcloud.com/discover'];
  for (const page of pages) {
    let html;
    try {
      html = await (await fetch(page, { headers: scHeaders({ accept: 'text/html' }) })).text();
    } catch {
      continue;
    }
    const inline = findClientId(html);
    if (inline) return inline;
    const scripts = new Set();
    for (const m of html.matchAll(/https:\/\/a-v2\.sndcdn\.com\/[^"'\s]+\.js[^"'\s]*/g)) scripts.add(m[0]);
    for (const src of [...scripts].reverse().slice(0, 20)) {
      try {
        const id = findClientId(await (await fetch(src, { headers: scHeaders({ accept: '*/*' }) })).text());
        if (id) return id;
      } catch {
        /* next */
      }
    }
  }
  throw new Error('could not scrape a client_id');
}

async function getClientId(force = false) {
  if (!force && clientId && clientId.expires > Date.now()) return clientId.id;
  if (!force && scraping) return scraping;
  scraping = scrapeClientId()
    .then((id) => {
      clientId = { id, expires: Date.now() + 6 * 3600_000 };
      scraping = null;
      return id;
    })
    .catch((err) => {
      scraping = null;
      throw err;
    });
  return scraping;
}

async function apiJson(path, params = {}, retry = true) {
  const id = await getClientId(!retry);
  const url = new URL(path.startsWith('http') ? path : `${API}${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  url.searchParams.set('client_id', id);
  const res = await fetch(url.toString(), { headers: scHeaders() });
  if ((res.status === 401 || res.status === 403) && retry) {
    clientId = null;
    return apiJson(path, params, false);
  }
  if (!res.ok) throw new Error(`api-v2 ${path} answered ${res.status}`);
  return res.json();
}

/* --------------------------- audio resolution --------------------------- */

/** Rank a track's transcodings: progressive first, then HLS presets. */
function transcodings(track) {
  const list = track?.media?.transcodings ?? [];
  const rank = (t) => {
    if (t.snipped) return 99;
    const proto = t.format?.protocol;
    const preset = t.preset ?? '';
    if (proto === 'progressive') return 0;
    if (preset === 'aac_160k') return 1;
    if (preset.startsWith('mp3')) return 2;
    if (proto === 'hls') return 3;
    return 50;
  };
  return list
    .map((t) => ({ t, r: rank(t) }))
    .filter(({ r }) => r < 50)
    .sort((a, b) => a.r - b.r)
    .map(({ t }) => t);
}

async function resolveAudioUrl(trackUrl) {
  // 1. the normal api-v2 route (works for anything the web player can stream)
  try {
    const track = await apiJson('/resolve', { url: trackUrl });
    if (track && track.kind === 'track') {
      for (const t of transcodings(track)) {
        try {
          const out = await apiJson(t.url, { track_authorization: track.track_authorization ?? '' });
          if (out?.url) {
            return { url: out.url, kind: t.format?.protocol === 'hls' ? 'hls' : 'progressive', track };
          }
        } catch {
          /* next transcoding */
        }
      }
    }
  } catch {
    /* fall through to the public embed route */
  }

  // 2. the public widget/embed API: sees some tracks api-v2 refuses to a client
  //    (region quirks, Go+ pages) because it is what third-party players use.
  try {
    const embed = await fetch(
      `https://w.soundcloud.com/player/api/v1/track?url=${encodeURIComponent(trackUrl)}`,
      { headers: scHeaders({ referer: 'https://w.soundcloud.com/' }) },
    );
    if (embed.ok) {
      const data = await embed.json();
      const stream = data?.stream_url || data?.streamUrl;
      if (typeof stream === 'string' && /^https?:/.test(stream)) {
        return { url: stream, kind: 'progressive', track: data };
      }
    }
  } catch {
    /* nothing */
  }

  throw new Error('SoundCloud offered no stream for this track (disabled, region-locked or removed)');
}

/** Expand an HLS playlist into the ordered list of segment URLs (+ init). */
async function hlsSegments(playlistUrl) {
  const res = await fetch(playlistUrl, { headers: scHeaders({ accept: '*/*' }) });
  if (!res.ok) throw new Error(`playlist answered ${res.status}`);
  const text = await res.text();
  const out = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXT-X-KEY') && !/METHOD=NONE/i.test(line)) throw new Error('HLS stream is encrypted');
    if (line.startsWith('#EXT-X-MAP')) {
      const m = line.match(/URI="([^"]+)"/);
      if (m) out.push(new URL(m[1], playlistUrl).toString());
      continue;
    }
    if (line.startsWith('#')) continue;
    out.push(new URL(line, playlistUrl).toString());
  }
  return { segments: out, type: /#EXT-X-MAP/i.test(text) ? 'audio/mp4' : 'audio/mpeg' };
}

/** Stream an HLS track as one response by concatenating segments. */
async function hlsBody(playlistUrl) {
  const { segments, type } = await hlsSegments(playlistUrl);
  const stream = new ReadableStream({
    async start(controller) {
      for (const seg of segments) {
        try {
          const res = await fetch(seg, { headers: scHeaders({ accept: '*/*' }) });
          if (!res.ok) continue;
          const buf = await res.arrayBuffer();
          controller.enqueue(new Uint8Array(buf));
        } catch {
          /* skip a dead segment rather than killing the whole track */
        }
      }
      controller.close();
    },
  });
  return { stream, type };
}

/* ------------------------------ the worker ------------------------------ */

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

    if (url.searchParams.get('health') === '1') {
      return json({ ok: true, version: VERSION, name: 'jacos-mirror' });
    }

    const target = url.searchParams.get('url');
    if (!target) {
      return json(
        {
          ok: false,
          error: 'Pass ?url=<soundcloud track url>. Add &file=1 for the audio bytes.',
          version: VERSION,
        },
        400,
      );
    }
    if (!/^https?:\/\/(www\.|m\.)?soundcloud\.com\//i.test(target)) {
      return json({ ok: false, error: 'Only soundcloud.com URLs are mirrored.' }, 400);
    }

    let resolved;
    try {
      resolved = await resolveAudioUrl(target);
    } catch (err) {
      return json({ ok: false, error: String(err.message ?? err) }, 404);
    }

    // JSON mode: hand the caller a CDN URL (JACos streams it directly)
    if (url.searchParams.get('file') !== '1') {
      const track = resolved.track ?? {};
      return json(
        {
          ok: true,
          url: resolved.url,
          downloadUrl: resolved.url,
          kind: resolved.kind,
          title: track.title ?? null,
          artist: track.user?.username ?? null,
          duration: track.duration ?? null,
          mirror: VERSION,
        },
        200,
        // CDN URLs are signed and short-lived: cache the answer only briefly.
        { 'cache-control': 'public, max-age=300' },
      );
    }

    // file mode: proxy the audio (needed when the CDN refuses the browser's
    // Origin, and the only way an HLS-only track becomes a single file)
    if (resolved.kind === 'hls') {
      try {
        const { stream, type } = await hlsBody(resolved.url);
        return new Response(stream, {
          headers: {
            ...CORS,
            'content-type': type,
            'cache-control': 'public, max-age=3600',
            'x-jacos-source': 'mirror-hls',
          },
        });
      } catch (err) {
        return json({ ok: false, error: String(err.message ?? err) }, 502);
      }
    }

    const range = request.headers.get('range');
    const upstream = await fetch(resolved.url, {
      headers: scHeaders(range ? { range } : { accept: '*/*' }),
    });
    if (!upstream.ok && upstream.status !== 206) {
      return json({ ok: false, error: `CDN answered ${upstream.status}` }, 502);
    }
    const headers = new Headers(CORS);
    for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
      const v = upstream.headers.get(h);
      if (v) headers.set(h, v);
    }
    headers.set('cache-control', 'public, max-age=3600');
    headers.set('x-jacos-source', 'mirror');
    return new Response(upstream.body, { status: upstream.status, headers });
  },
};

function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'content-type': 'application/json; charset=utf-8', ...extra },
  });
}
